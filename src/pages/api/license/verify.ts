import type { NextApiRequest, NextApiResponse } from "next";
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
import { verifySignedLicenseToken } from "@/lib/license/token";

export default async function handler(request: NextApiRequest, response: NextApiResponse) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    response.status(405).json({
      success: false,
      message: "Use POST to verify a license.",
    });
    return;
  }

  const token = await readLocalLicenseToken();
  const tokenPayload = verifySignedLicenseToken(token, { ignoreExpiry: true });

  if (!token || !tokenPayload) {
    response.status(401).json({
      success: false,
      reason: "activation_required",
      message: "Activate this installation before verifying the license.",
    });
    return;
  }

  const requestDomain = getDomainFromHeaders(request.headers);
  const activatedDomain = String(tokenPayload.domain || "").trim();
  const domain = activatedDomain || requestDomain;
  const payload = buildLicenseServerPayload({
    licenseKey: "",
    domain,
    installationId: tokenPayload.installationId,
  });
  const identity = {
    currentDomain: domain,
    activatedDomain,
    requestDomain,
    tokenDomain: tokenPayload.domain,
    currentProductCode: payload.productCode,
    tokenProductCode: tokenPayload.productCode,
    installationId: payload.installationId,
    fingerprintHash: payload.fingerprintHash,
  };

  if (
    tokenPayload.domain !== domain ||
    tokenPayload.productCode !== payload.productCode ||
    tokenPayload.installationId !== payload.installationId ||
    tokenPayload.fingerprintHash !== payload.fingerprintHash
  ) {
    debugLicense("installer.verify.identity_mismatch", identity);
    response.status(403).json({
      success: false,
      reason: tokenPayload.domain !== domain ? "domain_mismatch" : "token_identity_mismatch",
      message: "This license token does not belong to the current installation.",
    });
    return;
  }
  try {
    const { responseOk, status, data } = await callLicenseServer("/api/license/renew", {
      ...payload,
      licenseToken: token,
    });

    if (!responseOk) {
      response.status(503).json({
        success: false,
        reason: data.reason || `http_${status}`,
        message:
          data.message ||
          "WOCSOL is temporarily unreachable. Existing licensed service remains active.",
      });
      return;
    }

    if (!data.valid || !data.licenseToken) {
      if (!["domain_mismatch", "reactivation_required", "token_identity_mismatch"].includes(String(data.reason || ""))) {
        await clearLocalLicenseActivation();
      }
      response.status(403).json({
        success: false,
        reason: data.reason || "license_invalid",
        message: data.message || "The license is no longer valid for this installation.",
      });
      return;
    }

    await saveLocalLicenseToken(data.licenseToken);

    response.status(200).json({
      success: true,
      valid: true,
      checkedAt: new Date().toISOString(),
      expiresAt: data.tokenExpiresAt,
    });
  } catch {
    response.status(503).json({
      success: false,
      reason: "wocsol_unreachable",
      message: "WOCSOL is temporarily unreachable. Existing licensed service remains active.",
    });
  }
}
