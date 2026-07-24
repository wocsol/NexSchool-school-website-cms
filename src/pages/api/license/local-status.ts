import type { NextApiRequest, NextApiResponse } from "next";
import { getInstallationStatus } from "@/lib/install/status";
import {
  buildLicenseServerPayload,
  callLicenseServer,
  getDomainFromHeaders,
} from "@/lib/license/client";
import {
  clearLocalLicenseActivation,
  readLocalLicenseToken,
  saveLocalLicenseToken,
} from "@/lib/license/localStatus";
import { debugLicense } from "@/lib/license/debug";
import { getLicenseSessionSecret } from "@/lib/license/session";
import { licenseTokenNeedsRenewal, verifySignedLicenseToken } from "@/lib/license/token";

function getFirstHeader(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] || "" : value || "";
}

function identityMatches(input: {
  tokenPayload: NonNullable<ReturnType<typeof verifySignedLicenseToken>>;
  domain: string;
  payload: ReturnType<typeof buildLicenseServerPayload>;
  manifestProductCode: string;
}) {
  return (
    input.tokenPayload.domain === input.domain &&
    input.tokenPayload.productCode === input.manifestProductCode &&
    input.payload.productCode === input.manifestProductCode &&
    input.tokenPayload.installationId === input.payload.installationId &&
    input.tokenPayload.fingerprintHash === input.payload.fingerprintHash
  );
}

function identityDetails(input: {
  tokenPayload: NonNullable<ReturnType<typeof verifySignedLicenseToken>>;
  activatedDomain: string;
  requestDomain: string;
  domain: string;
  manifestProductCode: string;
  payloadId: string;
  payload: ReturnType<typeof buildLicenseServerPayload>;
}) {
  const identityMatch = identityMatches(input);

  return {
    identityMatch,
    currentDomain: input.domain,
    activatedDomain: input.activatedDomain,
    requestDomain: input.requestDomain,
    tokenDomain: input.tokenPayload.domain,
    manifestProductCode: input.manifestProductCode,
    tokenProductCode: input.tokenPayload.productCode,
    payloadProductCode: input.payload.productCode,
    installationId: input.payload.installationId,
    fingerprintHash: input.payload.fingerprintHash,
    payloadId: input.payloadId,
  };
}

export default async function handler(request: NextApiRequest, response: NextApiResponse) {
  const secret = getLicenseSessionSecret();
  const providedSecret = getFirstHeader(
    request.headers["x-wocsol-internal-status-secret"],
  );

  response.setHeader("Cache-Control", "no-store");

  if (!secret || providedSecret !== secret) {
    response.status(404).json({ found: false });
    return;
  }

  if (request.method !== "GET") {
    response.setHeader("Allow", "GET");
    response.status(405).json({ success: false, message: "Use GET." });
    return;
  }

  const installation = await getInstallationStatus();
  const token = await readLocalLicenseToken();
  const tokenPayload = verifySignedLicenseToken(token, { ignoreExpiry: true });

  if (!token || !tokenPayload) {
    response.status(200).json({
      activated: false,
      installed: installation.complete,
      activationExpiresAt: null,
      installationReason: installation.reason,
      reason: "missing_or_invalid_token",
      checkedAt: new Date().toISOString(),
    });
    return;
  }

  const requestDomain = getDomainFromHeaders(request.headers);
  const activatedDomain = String(tokenPayload.domain || "").trim();
  const domain = activatedDomain || requestDomain;
  const manifestProductCode = String(
    process.env.LICENSE_PRODUCT_CODE ||
      process.env.NEXT_PUBLIC_LICENSE_PRODUCT_CODE ||
      tokenPayload.productCode ||
      "",
  ).trim();
  const payloadId = String(process.env.WOCSOL_PAYLOAD_ID || "").trim();

  if (!manifestProductCode) {
    response.status(200).json({
      activated: false,
      installed: installation.complete,
      activationExpiresAt: null,
      installationReason: installation.reason,
      reason: "missing_product_code",
      checkedAt: new Date().toISOString(),
    });
    return;
  }

  const payload = buildLicenseServerPayload({
    licenseKey: "",
    domain,
    installationId: tokenPayload.installationId,
    productCode: manifestProductCode,
  });
  const identity = identityDetails({
    tokenPayload,
    activatedDomain,
    requestDomain,
    domain,
    manifestProductCode,
    payloadId,
    payload,
  });

  debugLicense("installer.local_status.identity", {
    ...identity,
    manifestProductCode,
    payloadId,
  });

  if (!identity.identityMatch) {
    response.status(200).json({
      activated: false,
      installed: installation.complete,
      activationExpiresAt: null,
      installationReason: installation.reason,
      reason: tokenPayload.domain !== domain ? "domain_mismatch" : "token_identity_mismatch",
      identityMatch: false,
      identity,
      checkedAt: new Date().toISOString(),
    });
    return;
  }

  const expired = new Date(tokenPayload.expiresAt).getTime() <= Date.now();
  const shouldRenew = expired || licenseTokenNeedsRenewal(tokenPayload, 24);

  if (shouldRenew) {
    try {
      const { responseOk, data } = await callLicenseServer("/api/license/renew", {
        ...payload,
        licenseToken: token,
      });

      if (responseOk && data.valid && data.licenseToken) {
        await saveLocalLicenseToken(data.licenseToken);
        response.status(200).json({
          activated: true,
          installed: installation.complete,
          activationExpiresAt: data.tokenExpiresAt || null,
          installationReason: installation.reason,
          renewed: true,
          identityMatch: true,
          identity,
          checkedAt: new Date().toISOString(),
        });
        return;
      }

      if (data.reason && !["rate_limited", "domain_mismatch", "reactivation_required", "token_identity_mismatch"].includes(String(data.reason))) {
        await clearLocalLicenseActivation();
        response.status(200).json({
          activated: false,
          installed: installation.complete,
          activationExpiresAt: null,
          installationReason: installation.reason,
          reason: data.reason || "renewal_denied",
          checkedAt: new Date().toISOString(),
        });
        return;
      }
    } catch {
      // WOCSOL/network downtime must not interrupt an already activated install.
    }
  }

  response.status(200).json({
    activated: true,
    installed: installation.complete,
    activationExpiresAt: tokenPayload.expiresAt,
    installationReason: installation.reason,
    renewalPending: shouldRenew,
    identityMatch: true,
    identity,
    checkedAt: new Date().toISOString(),
  });
}
