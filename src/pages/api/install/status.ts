import type { NextApiRequest, NextApiResponse } from "next";
import { getProductCode } from "@/lib/license/client";
import { getInstallationStatus } from "@/lib/install/status";
import {
  INSTALLATION_COMPLETE_COOKIE,
  getLicenseSessionSecret,
  signInstallationCompleteSession,
} from "@/lib/license/session";

const installationCookieMaxAge = 60 * 60 * 24 * 365;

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

export default async function handler(_request: NextApiRequest, response: NextApiResponse) {
  const status = await getInstallationStatus();

  if (status.complete) {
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
  }

  response.status(200).json(status);
}
