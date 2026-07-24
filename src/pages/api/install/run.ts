import type { NextApiRequest, NextApiResponse } from "next";
import { getDatabaseReadiness } from "@/lib/install/status";
import { runFreshInstallation } from "@/lib/install/migrate";
import type { DatabaseConfigInput } from "@/lib/install/databaseConfig";
import {
  buildLicenseServerPayload,
  getDomainFromHeaders,
  getProductCode,
} from "@/lib/license/client";
import { readLocalLicenseToken } from "@/lib/license/localStatus";
import { INSTALLATION_ID_COOKIE } from "@/lib/license/session";
import { verifySignedLicenseToken } from "@/lib/license/token";
import {
  POST_INSTALL_HANDOFF_PATH,
  acquirePremiumPayload,
  finalizePremiumPayloadInstall,
  startDeferredPremiumPayloadFinalization,
} from "@/lib/wocsol/premiumPayload";
import {
  INSTALLATION_COMPLETE_COOKIE,
  getLicenseSessionSecret,
  signInstallationCompleteSession,
} from "@/lib/license/session";

const installationCookieMaxAge = 60 * 60 * 24 * 365;
const deferredFinalizationDelayMs = Number(
  process.env.WOCSOL_DEFERRED_FINALIZATION_DELAY_MS || 1500,
);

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

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Installation failed.";
}

export default async function handler(request: NextApiRequest, response: NextApiResponse) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    response.status(405).json({
      success: false,
      message: "Use POST to run installation.",
    });
    return;
  }

  try {
    const database = request.body?.database as DatabaseConfigInput;
    const readiness = await getDatabaseReadiness(database);

    if (!readiness.readyForFreshInstall) {
      response.status(409).json({
        success: false,
        message: readiness.message,
        readiness,
      });
      return;
    }

    const cookieLicenseToken = String(request.cookies.wocsol_runtime_license || request.cookies.wocsol_license_token || "");
    const localLicenseToken = await readLocalLicenseToken();
    const licenseToken = localLicenseToken || cookieLicenseToken;
    const tokenPayload = verifySignedLicenseToken(licenseToken, { ignoreExpiry: true });
    const installationId =
      String(tokenPayload?.installationId || "").trim() ||
      String(request.cookies[INSTALLATION_ID_COOKIE] || "");
    const domain =
      String(tokenPayload?.domain || "").trim() ||
      getDomainFromHeaders(request.headers);
    const licensePayload = buildLicenseServerPayload({
      licenseKey: "",
      domain,
      installationId,
    });
    const payloadContext = {
      installationRoot: process.cwd(),
      licenseToken,
      domain: licensePayload.domain,
      serverIp: licensePayload.serverIp,
      hostname: licensePayload.hostname,
      installationId: licensePayload.installationId,
      fingerprintHash: licensePayload.fingerprintHash,
      productCode: licensePayload.productCode,
      runtimeVersion: licensePayload.appVersion,
    };
    const payloadResult = await acquirePremiumPayload(payloadContext);

    if (!payloadResult.ready) {
      const pendingSteps = payloadResult.steps
        .filter((step) => step.status !== "ready")
        .map((step) => step.name)
        .join(", ");

      throw new Error(
        `Premium payload acquisition is not complete. Pending stage(s): ${pendingSteps || "payload delivery"}.`,
      );
    }

    const result = await runFreshInstallation({
      name: String(request.body?.name || ""),
      email: String(request.body?.email || ""),
      phone: String(request.body?.phone || ""),
      password: String(request.body?.password || ""),
      database,
    });
    await finalizePremiumPayloadInstall(payloadContext, {
      deferRestartSensitiveFiles: true,
      database,
    });
    const secret = getLicenseSessionSecret();

    if (secret) {
      const marker = await signInstallationCompleteSession(
        {
          status: "complete",
          productCode: getProductCode(),
          installedAt: new Date().toISOString(),
        },
        secret,
      );

      response.setHeader(
        "Set-Cookie",
        serializeCookie(INSTALLATION_COMPLETE_COOKIE, marker, installationCookieMaxAge),
      );
    }

    await startDeferredPremiumPayloadFinalization(payloadContext, {
      delayMs: deferredFinalizationDelayMs,
    });

    response.status(200).json({
      success: true,
      redirectTo: POST_INSTALL_HANDOFF_PATH,
      restartRequired: true,
      message:
        "Installation completed. The final application files are installed and the server will finish finalization in the background.",
      result,
    });
  } catch (error) {
    response.status(400).json({
      success: false,
      message: getErrorMessage(error),
    });
  }
}
