import { createHash } from "crypto";
import type { IncomingHttpHeaders } from "http";
import os from "os";
import { debugLicense } from "@/lib/license/debug";

export type LicenseServerResult = {
  success?: boolean;
  valid?: boolean;
  activated?: boolean;
  reason?: string;
  message?: string;
  license?: {
    id?: number;
    status?: string;
    licenseType?: string;
    domain?: string | null;
    productCode?: string | null;
    productName?: string | null;
    expiresAt?: string | null;
    supportUntil?: string | null;
    updatesUntil?: string | null;
  };
  activation?: {
    id?: number;
    domain?: string;
    fingerprintHash?: string;
  };
  entitlements?: {
    adminAllowed?: boolean;
    premiumAllowed?: boolean;
    updatesAllowed?: boolean;
    supportActive?: boolean;
    gracePeriodHours?: number;
  };
  licenseToken?: string;
  tokenExpiresAt?: string;
  tokenRenewAt?: string;
  serverTime?: string;
};

export type LicenseServerPayload = {
  licenseKey: string;
  domain: string;
  serverIp: string;
  hostname: string;
  installationId: string;
  fingerprintHash: string;
  productCode: string;
  appVersion: string;
  clientVersion: string;
};

export type HeaderSource = Pick<Headers, "get"> | IncomingHttpHeaders;

export type LicenseConnectionPreview = {
  domain: string;
  productCode: string;
  appVersion: string;
  licenseServerConfigured: boolean;
  licenseServerReachable: boolean;
  licenseServerStatus: "connected" | "unreachable" | "not_configured";
};

const clientVersion = "wocsol-nextjs-license-client-1";
const connectionTimeoutMs = 3500;

function readHeader(headersList: HeaderSource, name: string) {
  const webHeaders = headersList as Pick<Headers, "get">;

  if (typeof webHeaders.get === "function") {
    return webHeaders.get(name) || "";
  }

  const nodeHeaders = headersList as IncomingHttpHeaders;
  const value = nodeHeaders[name.toLowerCase()];

  if (Array.isArray(value)) {
    return value[0] || "";
  }

  return value || "";
}

export function normalizeDomain(value: string) {
  const rawValue = value.trim();

  try {
    const url = new URL(rawValue.includes("://") ? rawValue : `https://${rawValue}`);

    return url.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return rawValue.split(/[/?#]/)[0].toLowerCase().replace(/^www\./, "");
  }
}

export function getLicenseServerUrl() {
  return (
    process.env.LICENSE_SERVER_URL ||
    process.env.NEXT_PUBLIC_LICENSE_SERVER_URL ||
    ""
  )
    .trim()
    .replace(/\/+$/, "");
}

export function getProductCode() {
  return (
    process.env.LICENSE_PRODUCT_CODE ||
    process.env.NEXT_PUBLIC_LICENSE_PRODUCT_CODE ||
    "wocsol-product"
  )
    .trim();
}

export function getAppVersion() {
  return process.env.APP_VERSION || process.env.npm_package_version || "0.1.0";
}

export function getPrimaryServerIp() {
  const configuredIp = process.env.LICENSE_CLIENT_SERVER_IP?.trim();

  if (configuredIp) {
    return configuredIp.slice(0, 100);
  }

  const interfaces = os.networkInterfaces();

  for (const entries of Object.values(interfaces)) {
    for (const entry of entries || []) {
      if (entry.family === "IPv4" && !entry.internal) {
        return entry.address.slice(0, 100);
      }
    }
  }

  return "127.0.0.1";
}

export function getDomainFromHeaders(headersList: HeaderSource, fallback = "") {
  const forwardedHost = readHeader(headersList, "x-forwarded-host").split(",")[0]?.trim();
  const host = forwardedHost || readHeader(headersList, "host") || fallback;

  return normalizeDomain(host);
}

export function createInstallationFingerprint(input: {
  domain: string;
  serverIp: string;
  hostname: string;
  installationId: string;
}) {
  return createHash("sha256")
    .update(
      [input.domain, input.serverIp, input.hostname, input.installationId]
        .map((value) => value.trim().toLowerCase())
        .join("|"),
    )
    .digest("hex");
}

export function buildLicenseServerPayload(input: {
  licenseKey: string;
  domain: string;
  installationId: string;
  productCode?: string;
}) {
  const serverIp = getPrimaryServerIp();
  const hostname = os.hostname() || "unknown";

  const payload = {
    licenseKey: input.licenseKey,
    domain: input.domain,
    serverIp,
    hostname,
    installationId: input.installationId,
    fingerprintHash: createInstallationFingerprint({
      domain: input.domain,
      serverIp,
      hostname,
      installationId: input.installationId,
    }),
    productCode: input.productCode || getProductCode(),
    appVersion: getAppVersion(),
    clientVersion,
  } satisfies LicenseServerPayload;

  debugLicense("installer.license_payload", {
    currentDomain: payload.domain,
    currentProductCode: payload.productCode,
    installationId: payload.installationId,
    fingerprintHash: payload.fingerprintHash,
  });

  return payload;
}

export async function callLicenseServer(
  path: "/api/license/activate" | "/api/license/verify" | "/api/license/renew",
  payload: LicenseServerPayload | (LicenseServerPayload & { licenseToken: string }),
) {
  const licenseServerUrl = getLicenseServerUrl();

  if (!licenseServerUrl) {
    return {
      responseOk: false,
      status: 0,
      data: {
        success: false,
        valid: false,
        reason: "missing_config",
        message: "License server URL is not configured.",
      } satisfies LicenseServerResult,
    };
  }

  const response = await fetch(new URL(path, `${licenseServerUrl}/`), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": `${clientVersion}/${getAppVersion()}`,
    },
    body: JSON.stringify(payload),
    cache: "no-store",
  });
  const data = (await response.json().catch(() => ({}))) as LicenseServerResult;

  if (!response.ok && !data.reason) {
    data.reason = `http_${response.status}`;
  }

  debugLicense("installer.license_server_response", {
    path,
    responseOk: response.ok,
    status: response.status,
    reason: data.reason,
    valid: data.valid,
    activated: data.activated,
    currentDomain: payload.domain,
    currentProductCode: payload.productCode,
    installationId: payload.installationId,
    fingerprintHash: payload.fingerprintHash,
    responseProductCode: data.license?.productCode,
    responseDomain: data.license?.domain,
  });

  return {
    responseOk: response.ok,
    status: response.status,
    data,
  };
}

export async function getLicenseConnectionPreview(
  headersList: HeaderSource,
): Promise<LicenseConnectionPreview> {
  const licenseServerUrl = getLicenseServerUrl();
  const basePreview = {
    domain: getDomainFromHeaders(headersList),
    productCode: getProductCode(),
    appVersion: getAppVersion(),
  };

  if (!licenseServerUrl) {
    return {
      ...basePreview,
      licenseServerConfigured: false,
      licenseServerReachable: false,
      licenseServerStatus: "not_configured",
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), connectionTimeoutMs);

  try {
    await fetch(new URL("/", `${licenseServerUrl}/`), {
      method: "HEAD",
      cache: "no-store",
      signal: controller.signal,
    });

    return {
      ...basePreview,
      licenseServerConfigured: true,
      licenseServerReachable: true,
      licenseServerStatus: "connected",
    };
  } catch {
    return {
      ...basePreview,
      licenseServerConfigured: true,
      licenseServerReachable: false,
      licenseServerStatus: "unreachable",
    };
  } finally {
    clearTimeout(timeout);
  }
}
