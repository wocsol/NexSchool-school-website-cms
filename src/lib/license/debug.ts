type DebugDetails = Record<string, unknown>;

function debugEnabled() {
  return process.env.WOCSOL_DEBUG_LICENSE === "1";
}

function safeValue(key: string, value: unknown): unknown {
  if (value === undefined) return undefined;

  if (/^(licenseKey|licenseToken|jwt|privateKey|secret|decryptionKeyBase64|downloadUrl)$/i.test(key)) {
    return "[redacted]";
  }

  if (typeof value === "string" && value.length > 300) {
    return `${value.slice(0, 120)}...[${value.length} chars]`;
  }

  return value;
}

export function debugLicense(label: string, details: DebugDetails) {
  if (!debugEnabled()) return;

  const safeDetails = Object.fromEntries(
    Object.entries(details)
      .map(([key, value]) => [key, safeValue(key, value)])
      .filter(([, value]) => value !== undefined),
  );

  console.info(`[wocsol:license-debug] ${label}`, safeDetails);
}
