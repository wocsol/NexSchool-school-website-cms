export const LICENSE_SESSION_COOKIE = "wocsol_license_session";
export const INSTALLATION_ID_COOKIE = "wocsol_installation_id";
export const INSTALLATION_COMPLETE_COOKIE = "wocsol_installation_complete";

export type LicenseSessionPayload = {
  status: "active";
  installationId: string;
  productCode: string;
  issuedAt: string;
  expiresAt: string;
  lastVerifiedAt?: string;
};

export type InstallationCompletePayload = {
  status: "complete";
  productCode: string;
  installedAt: string;
};

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function base64UrlFromBytes(bytes: Uint8Array) {
  let binary = "";

  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });

  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function bytesFromBase64Url(value: string) {
  const paddedValue = value
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(paddedValue);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes;
}

function base64UrlEncode(value: string) {
  return base64UrlFromBytes(textEncoder.encode(value));
}

function base64UrlDecode(value: string) {
  return textDecoder.decode(bytesFromBase64Url(value));
}

function signaturesMatch(left: string, right: string) {
  if (left.length !== right.length) {
    return false;
  }

  let result = 0;

  for (let index = 0; index < left.length; index += 1) {
    result |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }

  return result === 0;
}

async function createSignature(value: string, secret: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, textEncoder.encode(value));

  return base64UrlFromBytes(new Uint8Array(signature));
}

export function getLicenseSessionSecret() {
  const secret =
    process.env.LICENSE_CLIENT_SECRET ||
    process.env.NEXTAUTH_SECRET ||
    process.env.AUTH_SECRET ||
    "";

  if (secret) {
    return secret;
  }

  if (process.env.NODE_ENV !== "production") {
    return "wocsol-development-license-session";
  }

  return "";
}

export async function signLicenseSession(payload: LicenseSessionPayload, secret: string) {
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signature = await createSignature(encodedPayload, secret);

  return `${encodedPayload}.${signature}`;
}

async function verifySignedPayload<TPayload>(value: string | undefined, secret: string) {
  if (!value || !secret) {
    return null;
  }

  const [encodedPayload, signature] = value.split(".");

  if (!encodedPayload || !signature) {
    return null;
  }

  const expectedSignature = await createSignature(encodedPayload, secret);

  if (!signaturesMatch(signature, expectedSignature)) {
    return null;
  }

  try {
    return JSON.parse(base64UrlDecode(encodedPayload)) as TPayload;
  } catch {
    return null;
  }
}

export async function verifyLicenseSession(value: string | undefined, secret: string) {
  const payload = await verifySignedPayload<LicenseSessionPayload>(value, secret);

  if (!payload) {
    return null;
  }

  if (payload.status !== "active" || new Date(payload.expiresAt).getTime() <= Date.now()) {
    return null;
  }

  return payload;
}

export async function signInstallationCompleteSession(
  payload: InstallationCompletePayload,
  secret: string,
) {
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signature = await createSignature(encodedPayload, secret);

  return `${encodedPayload}.${signature}`;
}

export async function verifyInstallationCompleteSession(
  value: string | undefined,
  secret: string,
) {
  const payload = await verifySignedPayload<InstallationCompletePayload>(value, secret);

  if (!payload || payload.status !== "complete" || !payload.productCode || !payload.installedAt) {
    return null;
  }

  return payload;
}
