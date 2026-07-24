import { createVerify } from "crypto";

const embeddedLicenseTokenPublicKeyBase64 = "LS0tLS1CRUdJTiBQVUJMSUMgS0VZLS0tLS0KTUlJQklqQU5CZ2txaGtpRzl3MEJBUUVGQUFPQ0FROEFNSUlCQ2dLQ0FRRUF0Z3Vxb3VSVHhhTXNqbHdySUROTApkOWtQMWQwWHRBUGkybmpiandVVTJLNzBMS2hsVVU3N1RZeFJ0SHBZejd2SzhPQmlUek8vSFpqbUZPMmsyY0NLCmxmdFBSTk90MWw4U1FtMitiWDllL1lQVUNDSE9uK2FoK2htclMwc0FacG01b0dITkhaN0xreG5nQUx2YjJRUTcKaWVnb1M1WVU5ZlBDdkc2dGg0SUZ1N2FhTGhtbC9tVlNjbm9Bc1V3d3BBMmsrd0lPdFdpSzU2eWp0cHAxTVhlQQpIdnFpQmNOakFxQlJ0YW05MFFZb084Uzc5WWxHSTZVZWtmZ0VNeGh5WW4zeUtaam9hMTB0eG5KRlY4dFhqbEh0ClpKdGRVK2hDY251eWJMN1ZDQ1loWi9MRnNIUlhvMFBhT1ZRaEZNR3JscTJJZG4rVngyQkpSaE1hb0w1M29wSGcKWndJREFRQUIKLS0tLS1FTkQgUFVCTElDIEtFWS0tLS0tCg==";

export type SignedLicenseTokenPayload = {
  tokenType: "wocsol-license";
  licenseId: number;
  activationId: number;
  productCode: string;
  domain: string;
  installationId: string;
  fingerprintHash: string;
  issuedAt: string;
  expiresAt: string;
  license?: Record<string, unknown>;
  entitlements?: Record<string, unknown>;
};

function base64UrlDecode(value: string) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");

  return Buffer.from(padded, "base64");
}

function getPublicKey() {
  const raw = process.env.LICENSE_TOKEN_PUBLIC_KEY || "";
  const base64 = process.env.LICENSE_TOKEN_PUBLIC_KEY_BASE64 || "";
  const embeddedBase64 = embeddedLicenseTokenPublicKeyBase64.startsWith("__WOCSOL_")
    ? ""
    : embeddedLicenseTokenPublicKeyBase64;

  if (raw.trim()) {
    return raw.replace(/\\n/g, "\n");
  }

  if (base64.trim()) {
    return Buffer.from(base64, "base64").toString("utf8");
  }

  if (embeddedBase64.trim()) {
    return Buffer.from(embeddedBase64, "base64").toString("utf8");
  }

  return "";
}

export function verifySignedLicenseToken(value?: string | null, options?: { ignoreExpiry?: boolean }) {
  const publicKey = getPublicKey();

  if (!value || !publicKey) {
    return null;
  }

  const parts = value.trim().split(".");

  if (parts.length !== 3) {
    return null;
  }

  try {
    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    const header = JSON.parse(base64UrlDecode(encodedHeader).toString("utf8"));

    if (header?.alg !== "RS256" || header?.typ !== "JWT") {
      return null;
    }

    const verifier = createVerify("RSA-SHA256");
    verifier.update(`${encodedHeader}.${encodedPayload}`);
    verifier.end();

    const valid = verifier.verify(publicKey, base64UrlDecode(encodedSignature));

    if (!valid) {
      return null;
    }

    const payload = JSON.parse(
      base64UrlDecode(encodedPayload).toString("utf8"),
    ) as SignedLicenseTokenPayload;

    if (payload.tokenType !== "wocsol-license") {
      return null;
    }

    if (!options?.ignoreExpiry && new Date(payload.expiresAt).getTime() <= Date.now()) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}

export function licenseTokenNeedsRenewal(payload: SignedLicenseTokenPayload, withinHours = 24) {
  const expiresAt = new Date(payload.expiresAt).getTime();

  if (!Number.isFinite(expiresAt)) {
    return true;
  }

  return expiresAt - Date.now() <= withinHours * 60 * 60 * 1000;
}
