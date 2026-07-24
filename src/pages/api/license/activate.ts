import { randomUUID } from "crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import {
  buildLicenseServerPayload,
  callLicenseServer,
  getDomainFromHeaders,
  getLicenseServerUrl,
} from "@/lib/license/client";
import {
  INSTALLATION_ID_COOKIE,
  LICENSE_SESSION_COOKIE,
  getLicenseSessionSecret,
  signLicenseSession,
} from "@/lib/license/session";
import { saveLocalLicenseToken } from "@/lib/license/localStatus";
import { debugLicense } from "@/lib/license/debug";

const activationCookieMaxAge = 60 * 60 * 24 * 30;
const installationCookieMaxAge = 60 * 60 * 24 * 365;

function getFirstHeader(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] || "" : value || "";
}

function getRequestOrigin(request: NextApiRequest) {
  const forwardedProto = getFirstHeader(request.headers["x-forwarded-proto"])
    .split(",")[0]
    ?.trim();
  const forwardedHost = getFirstHeader(request.headers["x-forwarded-host"])
    .split(",")[0]
    ?.trim();
  const host =
    forwardedHost || getFirstHeader(request.headers.host) || "localhost:3000";
  const protocol = forwardedProto || "http";

  return `${protocol}://${host}`;
}

function redirectUrl(request: NextApiRequest, pathname: string) {
  return new URL(pathname, getRequestOrigin(request));
}

function serializeCookie(name: string, value: string, maxAge: number) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
  ];

  if (process.env.NODE_ENV === "production") {
    parts.push("Secure");
  }

  return parts.join("; ");
}

function installationCookie(installationId: string) {
  return serializeCookie(
    INSTALLATION_ID_COOKIE,
    installationId,
    installationCookieMaxAge,
  );
}

function redirectWithCookies(
  request: NextApiRequest,
  response: NextApiResponse,
  pathname: string,
  cookies: string[],
  activation?: string,
) {
  const url = redirectUrl(request, pathname);

  if (activation) {
    url.searchParams.set("activation", activation);
  }

  response.setHeader("Set-Cookie", cookies);
  response.writeHead(303, { Location: url.toString() });
  response.end();
}

function redirectActivation(
  request: NextApiRequest,
  response: NextApiResponse,
  activation: string,
  installationId: string,
) {
  redirectWithCookies(
    request,
    response,
    "/activate",
    [installationCookie(installationId)],
    activation,
  );
}

function readLicenseKey(request: NextApiRequest) {
  const value = request.body?.licenseKey;

  if (Array.isArray(value)) {
    return String(value[0] || "").trim();
  }

  return String(value || "").trim();
}

export default async function handler(
  request: NextApiRequest,
  response: NextApiResponse,
) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    response.status(405).json({
      success: false,
      reason: "method_not_allowed",
      message: "Use POST to activate a license.",
    });
    return;
  }

  const licenseKey = readLicenseKey(request);
  const licenseServerUrl = getLicenseServerUrl();
  const installationId =
    request.cookies[INSTALLATION_ID_COOKIE] || randomUUID();

  if (!licenseKey) {
    redirectActivation(request, response, "missing-key", installationId);
    return;
  }

  if (!licenseServerUrl) {
    redirectActivation(request, response, "missing-config", installationId);
    return;
  }

  const domain = getDomainFromHeaders(request.headers);
  const payload = buildLicenseServerPayload({
    licenseKey,
    domain,
    installationId,
  });

  try {
    const { responseOk, data } = await callLicenseServer(
      "/api/license/activate",
      payload,
    );
    debugLicense("installer.activate_response", {
      responseOk,
      reason: data.reason,
      valid: data.valid,
      activated: data.activated,
      currentDomain: payload.domain,
      currentProductCode: payload.productCode,
      responseDomain: data.license?.domain,
      responseProductCode: data.license?.productCode,
      installationId,
      fingerprintHash: payload.fingerprintHash,
    });
    const activated = Boolean(data.valid || data.activated);

    if (!responseOk || !activated || !data.licenseToken) {
      redirectActivation(
        request,
        response,
        data.reason || "invalid",
        installationId,
      );
      return;
    }

    const secret = getLicenseSessionSecret();

    if (!secret) {
      redirectActivation(request, response, "missing-secret", installationId);
      return;
    }

    const issuedAt = new Date();
    const expiresAt = new Date(
      issuedAt.getTime() + activationCookieMaxAge * 1000,
    );
    const sessionPayload = {
      status: "active" as const,
      installationId,
      productCode: payload.productCode,
      issuedAt: issuedAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
      lastVerifiedAt: issuedAt.toISOString(),
    };
    const session = await signLicenseSession(sessionPayload, secret);

    try {
      await saveLocalLicenseToken(data.licenseToken);
    } catch {
      redirectActivation(
        request,
        response,
        "local-status-write-failed",
        installationId,
      );
      return;
    }

    redirectWithCookies(request, response, "/install", [
      serializeCookie(LICENSE_SESSION_COOKIE, session, activationCookieMaxAge),
      serializeCookie("wocsol_runtime_license", data.licenseToken, activationCookieMaxAge),
      installationCookie(installationId),
    ]);
  } catch {
    redirectActivation(request, response, "request-failed", installationId);
  }
}
