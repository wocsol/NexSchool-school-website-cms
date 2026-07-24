import type { NextRequest } from "next/server";

export type RuntimeLicenseResult = {
  ok: boolean;
  reason?: string;
};

type RuntimeTokenPayload = {
  tokenType?: string;
  productCode?: string;
  domain?: string;
  installationId?: string;
  fingerprintHash?: string;
  expiresAt?: string;
  exp?: number;
  [key: string]: unknown;
};

const runtimeLicenseCookieName = "wocsol_runtime_license";
const legacyRuntimeLicenseCookieName = "wocsol_license_token";
const internalStatusHeader = "x-wocsol-internal-status-secret";
const publicFilePattern = /\.(?:avif|css|gif|ico|jpeg|jpg|js|json|map|mp4|pdf|png|svg|txt|webmanifest|webp|woff|woff2)$/i;
const embeddedLicenseTokenPublicKeyBase64 = "LS0tLS1CRUdJTiBQVUJMSUMgS0VZLS0tLS0KTUlJQklqQU5CZ2txaGtpRzl3MEJBUUVGQUFPQ0FROEFNSUlCQ2dLQ0FRRUF0Z3Vxb3VSVHhhTXNqbHdySUROTApkOWtQMWQwWHRBUGkybmpiandVVTJLNzBMS2hsVVU3N1RZeFJ0SHBZejd2SzhPQmlUek8vSFpqbUZPMmsyY0NLCmxmdFBSTk90MWw4U1FtMitiWDllL1lQVUNDSE9uK2FoK2htclMwc0FacG01b0dITkhaN0xreG5nQUx2YjJRUTcKaWVnb1M1WVU5ZlBDdkc2dGg0SUZ1N2FhTGhtbC9tVlNjbm9Bc1V3d3BBMmsrd0lPdFdpSzU2eWp0cHAxTVhlQQpIdnFpQmNOakFxQlJ0YW05MFFZb084Uzc5WWxHSTZVZWtmZ0VNeGh5WW4zeUtaam9hMTB0eG5KRlY4dFhqbEh0ClpKdGRVK2hDY251eWJMN1ZDQ1loWi9MRnNIUlhvMFBhT1ZRaEZNR3JscTJJZG4rVngyQkpSaE1hb0w1M29wSGcKWndJREFRQUIKLS0tLS1FTkQgUFVCTElDIEtFWS0tLS0tCg==";

export function isWocsolPublicPath(pathname: string) {
  return (
    pathname === "/activate" ||
    pathname.startsWith("/activate/") ||
    pathname === "/api/wocsol/activate" ||
    pathname === "/api/wocsol/verify" ||
    pathname === "/api/wocsol/status" ||
    pathname === "/api/license/activate" ||
    pathname === "/api/license/local-status" ||
    pathname.startsWith("/api/auth/") ||
    pathname.startsWith("/_next/") ||
    pathname.startsWith("/assets/") ||
    pathname.startsWith("/images/") ||
    pathname.startsWith("/public/") ||
    pathname === "/favicon.ico" ||
    publicFilePattern.test(pathname)
  );
}

function normalizeDomain(value?: string | null) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .split("/")[0]
    .split(":")[0]
    .replace(/\.$/, "");
}

function base64ToBytes(value: string) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes;
}

function decodeText(value: string) {
  return new TextDecoder().decode(base64ToBytes(value));
}

function getPublicKeyPem() {
  const raw = process.env.LICENSE_TOKEN_PUBLIC_KEY || "";
  if (raw.trim()) return raw.replace(/\\n/g, "\n");

  const embeddedBase64 = embeddedLicenseTokenPublicKeyBase64.startsWith("__WOCSOL_")
    ? ""
    : embeddedLicenseTokenPublicKeyBase64;
  const base64 = process.env.LICENSE_TOKEN_PUBLIC_KEY_BASE64 || embeddedBase64;
  if (!base64.trim()) return "";

  try {
    return decodeText(base64);
  } catch {
    return "";
  }
}

async function importPublicKey() {
  const pem = getPublicKeyPem();
  if (!pem) return null;

  const der = pem
    .replace(/-----BEGIN PUBLIC KEY-----/g, "")
    .replace(/-----END PUBLIC KEY-----/g, "")
    .replace(/\s+/g, "");

  if (!der) return null;

  return crypto.subtle.importKey(
    "spki",
    base64ToBytes(der),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
}

async function verifySignedRuntimeToken(token: string) {
  const parts = token.trim().split(".");
  if (parts.length !== 3) return null;

  try {
    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    const header = JSON.parse(decodeText(encodedHeader)) as { alg?: string; typ?: string };
    if (header.alg !== "RS256" || header.typ !== "JWT") return null;

    const key = await importPublicKey();
    if (!key) return null;

    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      base64ToBytes(encodedSignature),
      new TextEncoder().encode(encodedHeader + "." + encodedPayload),
    );

    if (!valid) return null;

    const payload = JSON.parse(decodeText(encodedPayload)) as RuntimeTokenPayload;
    if (payload.tokenType !== "wocsol-license") return null;

    return payload;
  } catch {
    return null;
  }
}

function tokenExpired(payload: RuntimeTokenPayload) {
  if (typeof payload.exp === "number" && payload.exp <= Math.floor(Date.now() / 1000)) {
    return true;
  }

  if (typeof payload.expiresAt === "string" && payload.expiresAt.trim()) {
    const expiresAt = new Date(payload.expiresAt).getTime();
    return !Number.isFinite(expiresAt) || expiresAt <= Date.now();
  }

  return true;
}

function requestHostname(request: NextRequest) {
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwardedHost || request.headers.get("host") || request.nextUrl.hostname;
  return normalizeDomain(host);
}

function domainsMatch(hostname: string, licensedDomain: string) {
  const current = normalizeDomain(hostname);
  const licensed = normalizeDomain(licensedDomain);
  if (!current || !licensed) return false;

  if (licensed.startsWith("*.")) {
    const base = licensed.slice(2);
    return current === base || current.endsWith("." + base);
  }

  return current === licensed;
}

function validateRuntimePayload(request: NextRequest, payload: RuntimeTokenPayload): RuntimeLicenseResult {
  if (tokenExpired(payload)) return { ok: false, reason: "token_expired" };

  const expectedProductCode = String(process.env.LICENSE_PRODUCT_CODE || "").trim();
  if (!expectedProductCode) return { ok: false, reason: "missing_product_code" };
  if (payload.productCode !== expectedProductCode) return { ok: false, reason: "product_mismatch" };

  if (!domainsMatch(requestHostname(request), String(payload.domain || ""))) {
    return { ok: false, reason: "domain_mismatch" };
  }

  const expectedFingerprint = String(
    process.env.LICENSE_FINGERPRINT_HASH || process.env.WOCSOL_INSTALLATION_FINGERPRINT_HASH || "",
  ).trim();
  if (expectedFingerprint && payload.fingerprintHash !== expectedFingerprint) {
    return { ok: false, reason: "fingerprint_mismatch" };
  }

  return { ok: true };
}

async function verifyCookieToken(request: NextRequest): Promise<RuntimeLicenseResult> {
  const tokens = [
    ...request.cookies.getAll(runtimeLicenseCookieName).map((cookie) => cookie.value),
    ...request.cookies.getAll(legacyRuntimeLicenseCookieName).map((cookie) => cookie.value),
  ].filter((token) => token.trim());

  if (!tokens.length) return { ok: false, reason: "license_required" };

  let failure: RuntimeLicenseResult = { ok: false, reason: "invalid_token" };

  for (const token of tokens) {
    const payload = await verifySignedRuntimeToken(token);
    if (!payload) {
      failure = { ok: false, reason: "invalid_token" };
      continue;
    }

    const result = validateRuntimePayload(request, payload);
    if (result.ok) return result;
    failure = result;
  }

  return failure;
}

async function verifyLocalStatus(
  request: NextRequest,
  statusSecret: string,
): Promise<RuntimeLicenseResult> {
  if (!statusSecret) return { ok: false, reason: "license_required" };

  try {
    const response = await fetch(new URL("/api/license/local-status", request.url), {
      headers: {
        [internalStatusHeader]: statusSecret,
      },
      cache: "no-store",
    });

    if (!response.ok) return { ok: false, reason: "license_required" };

    const data = await response.json().catch(() => ({}));
    if (data.activated) return { ok: true };

    return { ok: false, reason: String(data.reason || "license_required") };
  } catch {
    return { ok: false, reason: "license_required" };
  }
}

export async function verifyWocsolRuntimeLicense(
  request: NextRequest,
  options?: { statusSecret?: string },
): Promise<RuntimeLicenseResult> {
  const localResult = await verifyLocalStatus(request, options?.statusSecret || "");
  if (localResult.ok) return localResult;

  const cookieResult = await verifyCookieToken(request);
  if (cookieResult.ok) return cookieResult;

  if (
    localResult.reason === "license_required" ||
    localResult.reason === "missing_or_invalid_token"
  ) {
    return cookieResult;
  }

  return localResult;
}
