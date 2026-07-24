import fs from "fs/promises";
import path from "path";
import AdmZip from "adm-zip";
import { spawn } from "child_process";
import {
  createDecipheriv,
  createHash,
  createPublicKey,
  createVerify,
  verify as verifyWithKey,
} from "crypto";
import { getLicenseServerUrl } from "@/lib/license/client";
import { debugLicense } from "@/lib/license/debug";
import {
  databaseEnvUpdates,
  type DatabaseConfigInput,
} from "@/lib/install/databaseConfig";

export type PremiumPayloadStep = {
  name: string;
  status: "pending" | "ready" | "skipped";
  detail: string;
};

export type PremiumPayloadResult = {
  ready: boolean;
  mode: "wocsol-main";
  payloadId: string;
  steps: PremiumPayloadStep[];
};

export type PremiumPayloadContext = {
  installationRoot: string;
  licenseToken?: string;
  domain: string;
  serverIp: string;
  hostname: string;
  installationId: string;
  fingerprintHash: string;
  productCode: string;
  runtimeVersion: string;
  authorization?: PayloadAuthorization;
  encryptedPayloadPath?: string;
  decryptedPayloadPath?: string;
  payloadStagingPath?: string;
  installationCertificateBase64?: string;
  installationFingerprintHash?: string;
};

export const POST_INSTALL_HANDOFF_PATH = "/wocsol-install-complete.html";

export type ActivationProvider = {
  requestSignedPackageToken(context: PremiumPayloadContext): Promise<PremiumPayloadStep>;
};

export type PayloadProvider = {
  requestAuthorizedPayloadDownloadUrl(context: PremiumPayloadContext): Promise<PremiumPayloadStep>;
};

export type PackageDownloader = {
  downloadPayload(context: PremiumPayloadContext): Promise<PremiumPayloadStep>;
};

export type PayloadVerifier = {
  verifyPayload(context: PremiumPayloadContext): Promise<PremiumPayloadStep>;
};

export type PayloadExtractor = {
  extractPayload(context: PremiumPayloadContext): Promise<PremiumPayloadStep>;
};

type PremiumInstallerManifest = {
  payloadId?: string;
  packageVersion?: string;
  product?: {
    code?: string;
  };
  runtime?: {
    version?: string;
  };
  payload?: {
    file?: string;
    size?: number;
    sha256?: string;
    plaintextSha256?: string;
    plaintextSize?: number;
    signature?: string;
    signatureAlgorithm?: string;
    signatureMessage?: string;
    signaturePublicKey?: string;
    signatureKeyId?: string;
    downloadEndpoint?: string;
    encryption?: {
      algorithm?: string;
      keyId?: string;
      keyStrategy?: string;
      iv?: string;
      authTag?: string;
      requiresActivation?: boolean;
      requiresInstallationCertificate?: boolean;
    };
  };
};

type PayloadAuthorization = {
  success?: boolean;
  authorized?: boolean;
  reason?: string;
  message?: string;
  downloadUrl?: string;
  payload?: {
    payloadId?: string;
    decryptionKeyBase64?: string;
    encryptedSha256?: string;
    plaintextSha256?: string;
    encryption?: {
      algorithm?: string;
      iv?: string;
      authTag?: string;
      keyId?: string;
    };
  };
  package?: {
    productCode?: string;
  };
  installationCertificate?: {
    certificate?: Record<string, unknown>;
    certificateBase64?: string;
    fingerprintHash?: string;
    expiresAt?: string;
  };
};

async function readInstallerManifest(root: string): Promise<PremiumInstallerManifest> {
  const manifestPath = path.join(root, "wocsol-premium-installer-manifest.json");
  const text = await fs.readFile(manifestPath, "utf8");
  return JSON.parse(text) as PremiumInstallerManifest;
}

function assertManifest(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function isSha256(value: unknown) {
  return typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);
}

function verifyPayloadSignature(manifest: PremiumInstallerManifest) {
  const payload = manifest.payload || {};
  const algorithm = payload.signatureAlgorithm || "";
  const signature = payload.signature || "";
  const message = payload.signatureMessage || "";
  const publicKeyPem = payload.signaturePublicKey || "";

  assertManifest(algorithm !== "HS256", "HS256 is not accepted for premium payload authenticity.");
  assertManifest(algorithm === "Ed25519" || algorithm === "RS256", "Premium payload signature must use an asymmetric algorithm.");
  assertManifest(signature, "Premium payload signature is missing.");
  assertManifest(message, "Premium payload signature message is missing.");
  assertManifest(publicKeyPem, "Premium payload public verification key is missing.");

  const publicKey = createPublicKey(publicKeyPem);
  const signatureBytes = Buffer.from(signature, "base64");
  const messageBytes = Buffer.from(message, "utf8");

  if (algorithm === "Ed25519") {
    return verifyWithKey(null, messageBytes, publicKey, signatureBytes);
  }

  const verifier = createVerify("RSA-SHA256");
  verifier.update(messageBytes);
  verifier.end();
  return verifier.verify(publicKey, signatureBytes);
}

function verifySignedPayloadFields(manifest: PremiumInstallerManifest) {
  const payload = manifest.payload || {};
  const encryption = payload.encryption || {};
  let signed: Record<string, unknown>;

  try {
    signed = JSON.parse(payload.signatureMessage || "{}") as Record<string, unknown>;
  } catch {
    throw new Error("Premium payload signature message is not valid JSON.");
  }

  assertManifest(signed.packageType === "premium-payload-artifact", "Premium payload signed package type is invalid.");
  assertManifest(signed.payloadId === manifest.payloadId, "Premium payload signed payloadId does not match the manifest.");
  assertManifest(signed.encryptedSha256 === payload.sha256, "Premium payload signed encrypted checksum does not match the manifest.");
  assertManifest(signed.encryptedSize === payload.size, "Premium payload signed encrypted size does not match the manifest.");
  assertManifest(signed.plaintextSha256 === payload.plaintextSha256, "Premium payload signed plaintext checksum does not match the manifest.");
  assertManifest(signed.plaintextSize === payload.plaintextSize, "Premium payload signed plaintext size does not match the manifest.");
  assertManifest(signed.productCode === manifest.product?.code, "Premium payload signed product code does not match the manifest.");
  assertManifest(signed.packageVersion === manifest.packageVersion, "Premium payload signed package version does not match the manifest.");
  assertManifest(signed.runtimeVersion === manifest.runtime?.version, "Premium payload signed runtime version does not match the manifest.");
  assertManifest(signed.encryptionAlgorithm === encryption.algorithm, "Premium payload signed encryption algorithm does not match the manifest.");
}

export function verifyPremiumInstallerManifest(manifest: PremiumInstallerManifest) {
  const payload = manifest.payload || {};
  const encryption = payload.encryption || {};

  assertManifest(manifest.payloadId, "Premium installer manifest is missing payloadId.");
  assertManifest(payload.file, "Premium installer manifest is missing payload file.");
  assertManifest(Number.isSafeInteger(payload.size) && Number(payload.size) > 0, "Premium payload size is invalid.");
  assertManifest(isSha256(payload.sha256), "Premium payload SHA-256 is invalid.");
  assertManifest(isSha256(payload.plaintextSha256), "Premium plaintext payload SHA-256 is invalid.");
  assertManifest(Number.isSafeInteger(payload.plaintextSize) && Number(payload.plaintextSize) > 0, "Premium plaintext payload size is invalid.");
  assertManifest(encryption.algorithm === "AES-256-GCM", "Premium payload must be encrypted with AES-256-GCM.");
  assertManifest(encryption.requiresActivation === true, "Premium payload encryption must require activation.");
  assertManifest(encryption.requiresInstallationCertificate === true, "Premium payload encryption must require an installation certificate.");
  assertManifest(encryption.keyId, "Premium payload encryption key id is missing.");
  assertManifest(encryption.iv, "Premium payload encryption IV is missing.");
  assertManifest(encryption.authTag, "Premium payload encryption authentication tag is missing.");
  verifySignedPayloadFields(manifest);
  assertManifest(verifyPayloadSignature(manifest), "Premium payload signature verification failed.");

  return true;
}

function sha256(data: Buffer) {
  return createHash("sha256").update(data).digest("hex");
}

function requireManifestPayload(manifest: PremiumInstallerManifest) {
  verifyPremiumInstallerManifest(manifest);
  return manifest.payload || {};
}

export async function readPremiumInstallerPackageIdentity(root = process.cwd()) {
  const manifest = await readInstallerManifest(root);

  verifyPremiumInstallerManifest(manifest);

  const productCode = String(manifest.product?.code || "").trim();
  assertManifest(productCode, "Premium installer manifest is missing product code.");

  return {
    productCode,
    payloadId: String(manifest.payloadId || ""),
    packageVersion: String(manifest.packageVersion || ""),
    runtimeVersion: String(manifest.runtime?.version || ""),
  };
}

function requireLicenseServerUrl() {
  const serverUrl = getLicenseServerUrl();
  if (!serverUrl) throw new Error("WOCSOL license server URL is not configured.");
  return serverUrl;
}

function requireAuthorizedPayload(context: PremiumPayloadContext) {
  if (!context.authorization?.authorized || !context.authorization.downloadUrl) {
    throw new Error(context.authorization?.reason || "payload_not_authorized");
  }
  return context.authorization;
}

function isLoopbackDownloadHost(hostname: string) {
  const normalized = hostname.trim().toLowerCase();

  return (
    normalized === "localhost" ||
    normalized === "::1" ||
    normalized === "[::1]" ||
    normalized === "0.0.0.0" ||
    normalized === "127.0.0.1" ||
    normalized.startsWith("127.")
  );
}

function resolvePayloadDownloadUrl(downloadUrl: string) {
  const original = new URL(downloadUrl, `${requireLicenseServerUrl()}/`);

  if (!isLoopbackDownloadHost(original.hostname)) {
    return original.toString();
  }

  const publicBase = new URL(`${requireLicenseServerUrl()}/`);

  return new URL(`${original.pathname}${original.search}`, publicBase).toString();
}

function formatEnvValue(value: string) {
  if (!/[#\s"'\\\r\n]/.test(value)) return value;
  return JSON.stringify(value);
}

async function writeEnvSetting(root: string, updates: Record<string, string>) {
  const envPath = path.join(root, ".env.local");
  let existing = "";

  try {
    existing = await fs.readFile(envPath, "utf8");
  } catch {}

  const lines = existing.split(/\r?\n/).filter(Boolean);
  const next = new Map<string, string>();

  for (const line of lines) {
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (match) next.set(match[1], line);
  }

  for (const [key, value] of Object.entries(updates)) {
    next.set(key, `${key}=${formatEnvValue(value)}`);
  }

  const untouched = lines.filter((line) => {
    const key = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=/)?.[1];
    return !key || !Object.prototype.hasOwnProperty.call(updates, key);
  });
  const updateLines = Object.keys(updates).map((key) => next.get(key) || `${key}=`);

  await fs.writeFile(envPath, [...untouched, ...updateLines, ""].join("\n"), "utf8");
}

async function findFirstFile(root: string, fileName: string): Promise<string | null> {
  const entries = await fs.readdir(root, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(root, entry.name);

    if (entry.isDirectory()) {
      if ([".git", ".next", ".wocsol", "node_modules"].includes(entry.name)) continue;
      const found = await findFirstFile(fullPath, fileName);
      if (found) return found;
      continue;
    }

    if (entry.name.toLowerCase() === fileName.toLowerCase()) {
      return fullPath;
    }
  }

  return null;
}

const skippedPayloadEntries = new Set([".env", ".env.local", ".wocsol", "node_modules", ".next"]);
const routeFilesThatMustSurvive = [
  "src/pages/_app.tsx",
  "src/pages/_app.ts",
  "src/pages/_app.jsx",
  "src/pages/_app.js",
  "src/pages/index.tsx",
  "src/pages/index.ts",
  "src/pages/index.jsx",
  "src/pages/index.js",
  "pages/index.tsx",
  "pages/index.ts",
  "pages/index.jsx",
  "pages/index.js",
  "src/app/page.tsx",
  "src/app/page.ts",
  "src/app/page.jsx",
  "src/app/page.js",
  "app/page.tsx",
  "app/page.ts",
  "app/page.jsx",
  "app/page.js",
];
const routeGuardFiles = [
  "middleware.ts",
  "middleware.js",
  "proxy.ts",
  "proxy.js",
  path.join("src", "middleware.ts"),
  path.join("src", "middleware.js"),
  path.join("src", "proxy.ts"),
  path.join("src", "proxy.js"),
];
const sourceFileExtensions = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"];
const restartSensitiveRootFiles = new Set([
  "next.config.cjs",
  "next.config.js",
  "next.config.mjs",
  "next.config.ts",
]);
const installerOnlyTargets = [
  "next.config.ts",
  "middleware.ts",
  path.join("src", "middleware.ts"),
  path.join("src", "pages", "index.tsx"),
  path.join("src", "pages", "activate.tsx"),
  path.join("src", "pages", "activate.module.css"),
  path.join("src", "pages", "install.tsx"),
  path.join("src", "pages", "install.module.css"),
  path.join("src", "pages", "installation-complete.tsx"),
  path.join("src", "pages", "installation-complete.module.css"),
  path.join("src", "pages", "api", "install"),
  path.join("src", "pages", "api", "license"),
  path.join("src", "lib", "install"),
  path.join("src", "lib", "wocsol", "premiumPayload.ts"),
].map(normalizeRelativePath);
const deferredPayloadOverlayFiles = new Set(
  [
    "middleware.ts",
    path.join("src", "middleware.ts"),
    "proxy.ts",
    path.join("src", "proxy.ts"),
  ].map(normalizeRelativePath),
);
const postInstallHandoffPublicFile = POST_INSTALL_HANDOFF_PATH.replace(/^\//, "");
const postInstallHandoffHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow" />
    <title>Installation Complete | WOCSOL</title>
    <style>
      html, body {
        margin: 0;
        min-height: 100%;
        background: #f8fafc;
        color: #111827;
        font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      body {
        min-height: 100vh;
        display: grid;
        place-items: center;
        padding: 24px;
        box-sizing: border-box;
      }
      section {
        width: min(100%, 460px);
        border: 1px solid #e5e7eb;
        border-radius: 8px;
        background: #ffffff;
        padding: 28px;
        box-shadow: 0 18px 45px rgba(15, 23, 42, 0.08);
        box-sizing: border-box;
      }
      p {
        margin: 0;
        color: #4b5563;
        line-height: 1.6;
      }
      .label {
        margin-bottom: 8px;
        color: #2563eb;
        font-weight: 700;
      }
      h1 {
        margin: 0 0 10px;
        font-size: 24px;
        line-height: 1.2;
      }
      .spinner {
        display: inline-block;
        width: 22px;
        height: 22px;
        border: 3px solid rgba(114, 19, 63, 0.22);
        border-top-color: #72133f;
        border-radius: 50%;
        animation: spin 0.8s linear infinite;
      }
      .boot {
        display: flex;
        align-items: center;
        gap: 10px;
        margin-top: 18px;
        color: #72133f;
        font-size: 13px;
        font-weight: 700;
      }
      .progress {
        height: 8px;
        margin-top: 14px;
        overflow: hidden;
        background: #eadfe4;
        border-radius: 999px;
      }
      .progress span {
        display: block;
        height: 100%;
        background: linear-gradient(90deg, #72133f, #d2a21b);
        border-radius: inherit;
        animation: progress 1.6s ease-in-out infinite;
      }
      .support {
        position: fixed;
        top: 50%;
        right: 18px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        transform: translateY(-50%);
      }
      .support a {
        min-width: 184px;
        padding: 11px 15px;
        color: #ffffff;
        border-radius: 999px;
        box-shadow: 0 10px 25px rgba(0, 0, 0, 0.22);
        font-size: 13px;
        font-weight: 700;
        line-height: 1;
        text-align: center;
        text-decoration: none;
      }
      .whatsapp { background: #25d366; }
      .contact { background: #2563eb; }
      .ticket { background: #7c3aed; }
      @media (max-width: 760px), (max-height: 720px) {
        .support {
          right: 10px;
        }
        .support a {
          min-width: 132px;
          padding: 10px 9px;
          font-size: 11px;
        }
      }
      @keyframes spin {
        to { transform: rotate(360deg); }
      }
      @keyframes progress {
        0% { width: 16%; }
        70% { width: 82%; }
        100% { width: 94%; }
      }
    </style>
  </head>
  <body>
    <section>
      <p class="label">Installation complete</p>
      <h1>Opening your application</h1>
      <p>The final application files are installed. This page will continue automatically.</p>
      <div class="boot"><span class="spinner" aria-hidden="true"></span>Starting final application</div>
      <div class="progress" aria-hidden="true"><span></span></div>
    </section>
    <div class="support">
      <a class="whatsapp" href="https://wa.me/919870509430" target="_blank" rel="noopener noreferrer">Get License Key On WhatsApp</a>
      <a class="contact" href="https://wocsol.com/contact" target="_blank" rel="noopener noreferrer">Contact WOCSOL</a>
      <a class="ticket" href="https://wocsol.com/support" target="_blank" rel="noopener noreferrer">Create Ticket</a>
    </div>
    <script>
      (function () {
        var cancelled = false;
        var timer = null;

        function schedule() {
          if (!cancelled) {
            timer = window.setTimeout(openApplication, 2000);
          }
        }

        function openApplication() {
          window.fetch("/api/wocsol/verify?ready=" + Date.now(), {
            cache: "no-store",
            headers: { Accept: "application/json" }
          }).then(function (response) {
            if (!response.ok) throw new Error("verify_not_ready");
            return response.json();
          }).then(function (payload) {
            if (cancelled) return null;
            if (!payload || !payload.success) throw new Error("verify_not_valid");

            return window.fetch("/?wocsol_ready=" + Date.now(), {
              cache: "no-store",
              headers: { Accept: "text/html" }
            });
          }).then(function (response) {
            if (cancelled || !response) return;
            if (!response.ok) throw new Error("home_not_ready");

            var finalUrl = new URL(response.url);
            if (finalUrl.pathname !== "/") throw new Error("home_redirected");

            window.location.replace("/");
          }).catch(schedule);
        }

        window.addEventListener("beforeunload", function () {
          cancelled = true;
          if (timer) window.clearTimeout(timer);
        });

        timer = window.setTimeout(openApplication, 1500);
      })();
    </script>
  </body>
</html>
`;
type CopyDirOptions = {
  skipRestartSensitiveRootFiles?: boolean;
  skipDeferredPayloadOverlayFiles?: boolean;
};

function normalizeRelativePath(relativePath: string) {
  return relativePath.split(path.sep).join("/");
}

function isRestartSensitiveRootFile(entryName: string) {
  return restartSensitiveRootFiles.has(entryName.toLowerCase());
}

function isMissingFileError(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

async function fileExists(filePath: string) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function nodeModulePath(root: string, packageName: string) {
  return path.join(root, "node_modules", ...packageName.split("/").filter(Boolean));
}

async function pathExistsWithAnyExtension(root: string, baseRelativePath: string) {
  for (const extension of sourceFileExtensions) {
    if (await fileExists(path.join(root, `${baseRelativePath}${extension}`))) {
      return true;
    }
  }

  return false;
}

async function assertDirectDependenciesInstalled(root: string) {
  const packageJsonPath = path.join(root, "package.json");
  if (!(await fileExists(packageJsonPath))) return;

  const packageJson = JSON.parse(await fs.readFile(packageJsonPath, "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const dependencyNames = [
    ...Object.keys(packageJson.dependencies || {}),
    ...Object.keys(packageJson.devDependencies || {}),
  ];
  const missing: string[] = [];

  for (const dependencyName of dependencyNames) {
    if (!(await fileExists(nodeModulePath(root, dependencyName)))) {
      missing.push(dependencyName);
    }
  }

  if (missing.length) {
    throw new Error(
      `Final app dependency install is incomplete. Missing node_modules entries: ${missing.slice(0, 12).join(", ")}${missing.length > 12 ? "..." : ""}`,
    );
  }
}

async function assertPayloadRoutesSurvived(root: string, stagingRoot: string) {
  const missing: string[] = [];

  for (const relativePath of routeFilesThatMustSurvive) {
    if (
      (await fileExists(path.join(stagingRoot, relativePath))) &&
      !(await fileExists(path.join(root, relativePath)))
    ) {
      missing.push(relativePath);
    }
  }

  if (missing.length) {
    throw new Error(`Final app is missing payload route file(s): ${missing.join(", ")}`);
  }
}

async function assertRouteGuardImportsResolve(root: string) {
  const missing: string[] = [];
  let needsRuntimeVerifyRoute = false;

  for (const relativePath of routeGuardFiles) {
    const filePath = path.join(root, relativePath);
    if (!(await fileExists(filePath))) continue;

    const source = await fs.readFile(filePath, "utf8");

    if (
      source.includes("@/lib/license/session") &&
      !(await pathExistsWithAnyExtension(root, path.join("src", "lib", "license", "session")))
    ) {
      missing.push("src/lib/license/session");
    }

    if (
      source.includes("@/lib/wocsol/runtimeLicense") &&
      !(await pathExistsWithAnyExtension(root, path.join("src", "lib", "wocsol", "runtimeLicense")))
    ) {
      missing.push("src/lib/wocsol/runtimeLicense");
    }

    if (source.includes("verifyWocsolRuntimeLicense") || source.includes("@/lib/wocsol/runtimeLicense")) {
      needsRuntimeVerifyRoute = true;
    }
  }

  if (needsRuntimeVerifyRoute) {
    const hasVerifyRoute =
      (await pathExistsWithAnyExtension(root, path.join("src", "pages", "api", "wocsol", "verify"))) ||
      (await pathExistsWithAnyExtension(root, path.join("pages", "api", "wocsol", "verify"))) ||
      (await pathExistsWithAnyExtension(root, path.join("src", "app", "api", "wocsol", "verify", "route"))) ||
      (await pathExistsWithAnyExtension(root, path.join("app", "api", "wocsol", "verify", "route")));

    if (!hasVerifyRoute) {
      missing.push("api/wocsol/verify route");
    }
  }

  if (missing.length) {
    throw new Error(`Final app runtime guard import validation failed. Missing: ${Array.from(new Set(missing)).join(", ")}`);
  }
}

async function assertFinalApplicationReady(root: string, stagingRoot: string) {
  await assertPayloadRoutesSurvived(root, stagingRoot);
  await assertDirectDependenciesInstalled(root);
  await assertRouteGuardImportsResolve(root);
}

async function copyDirContents(
  source: string,
  destination: string,
  options: CopyDirOptions = {},
  rootLevel = true,
  relativeRoot = "",
) {
  await fs.mkdir(destination, { recursive: true });

  for (const entry of await fs.readdir(source, { withFileTypes: true })) {
    if (skippedPayloadEntries.has(entry.name)) {
      continue;
    }

    if (
      rootLevel &&
      options.skipRestartSensitiveRootFiles &&
      isRestartSensitiveRootFile(entry.name)
    ) {
      continue;
    }

    const sourcePath = path.join(source, entry.name);
    const destinationPath = path.join(destination, entry.name);
    const relativePath = normalizeRelativePath(path.join(relativeRoot, entry.name));

    if (
      options.skipDeferredPayloadOverlayFiles &&
      deferredPayloadOverlayFiles.has(relativePath)
    ) {
      continue;
    }

    if (entry.isDirectory()) {
      await copyDirContents(sourcePath, destinationPath, options, false, relativePath);
    } else {
      await fs.mkdir(path.dirname(destinationPath), { recursive: true });
      await fs.copyFile(sourcePath, destinationPath);
    }
  }
}

async function copyRestartSensitiveRootFiles(source: string, destination: string) {
  for (const fileName of restartSensitiveRootFiles) {
    const sourcePath = path.join(source, fileName);

    try {
      await fs.access(sourcePath);
    } catch {
      continue;
    }

    await fs.copyFile(sourcePath, path.join(destination, fileName));
  }
}

async function copyPayloadFileIfPresent(sourceRoot: string, destinationRoot: string, relativePath: string) {
  const sourcePath = path.join(sourceRoot, relativePath);
  const destinationPath = path.join(destinationRoot, relativePath);

  try {
    const sourceStats = await fs.stat(sourcePath);

    if (sourceStats.isDirectory()) {
      await fs.rm(destinationPath, { recursive: true, force: true });
      await copyDirContents(sourcePath, destinationPath);
      return;
    }

    await fs.mkdir(path.dirname(destinationPath), { recursive: true });
    await fs.copyFile(sourcePath, destinationPath);
  } catch (error) {
    if (!isMissingFileError(error)) {
      throw error;
    }
  }
}

async function writePostInstallHandoffFiles(root: string) {
  const files = new Map([
    [path.join("public", postInstallHandoffPublicFile), postInstallHandoffHtml],
  ]);

  for (const [relativePath, contents] of files) {
    const filePath = path.join(root, relativePath);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, contents);
  }
}

async function removeInstallerOnlyFiles(
  root: string,
  options: { deferRestartSensitiveFiles?: boolean; payloadStagingPath?: string } = {},
) {
  if (options.deferRestartSensitiveFiles) {
    return;
  }

  for (const target of installerOnlyTargets) {
    if (options.payloadStagingPath) {
      try {
        await fs.access(path.join(options.payloadStagingPath, target));
        continue;
      } catch {}
    }

    await fs.rm(path.join(root, target), { recursive: true, force: true });
  }
}

async function removeMiddlewareWhenProxyExists(root: string) {
  const routeGuards = [
    {
      proxy: path.join(root, "proxy.ts"),
      middleware: path.join(root, "middleware.ts"),
    },
    {
      proxy: path.join(root, "src", "proxy.ts"),
      middleware: path.join(root, "src", "middleware.ts"),
    },
  ];

  for (const guard of routeGuards) {
    try {
      await fs.access(guard.proxy);
    } catch {
      continue;
    }

    await fs.rm(guard.middleware, { recursive: true, force: true });
  }
}

async function removePagesRoutesWhenAppRoutesExist(root: string) {
  const routeGuards = [
    {
      appRoute: path.join(root, "src", "app", "install", "page.tsx"),
      pagesRoutes: [
        path.join(root, "src", "pages", "install.tsx"),
        path.join(root, "src", "pages", "install.module.css"),
      ],
    },
    {
      appRoute: path.join(root, "src", "app", "installation-complete", "page.tsx"),
      pagesRoutes: [
        path.join(root, "src", "pages", "installation-complete.tsx"),
        path.join(root, "src", "pages", "installation-complete.module.css"),
      ],
    },
  ];

  for (const guard of routeGuards) {
    try {
      await fs.access(guard.appRoute);
    } catch {
      continue;
    }

    await Promise.all(
      guard.pagesRoutes.map((routePath) =>
        fs.rm(routePath, { recursive: true, force: true }),
      ),
    );
  }
}

async function reconcileFinalApplicationRoutes(root: string) {
  await removeMiddlewareWhenProxyExists(root);
  await removePagesRoutesWhenAppRoutesExist(root);
}

async function runProcess(command: string, args: string[], cwd: string) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });
    const output: string[] = [];

    child.stdout?.on("data", (chunk) => output.push(String(chunk)));
    child.stderr?.on("data", (chunk) => output.push(String(chunk)));

    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} ${args.join(" ")} exited with ${code}: ${output.join("").slice(-4000)}`));
      }
    });
  });
}

async function installPayloadDependencies(root: string) {
  const packageJsonPath = path.join(root, "package.json");

  try {
    await fs.access(packageJsonPath);
  } catch {
    return;
  }

  try {
    await runProcess("npm", ["install"], root);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";

    if (!/ERESOLVE|legacy-peer-deps|could not resolve/i.test(message)) {
      throw error;
    }

    await runProcess("npm", ["install", "--legacy-peer-deps"], root);
  }
}

function decryptPayload(input: {
  encrypted: Buffer;
  keyBase64: string;
  ivBase64: string;
  authTagBase64: string;
}) {
  const decipher = createDecipheriv(
    "aes-256-gcm",
    Buffer.from(input.keyBase64, "base64"),
    Buffer.from(input.ivBase64, "base64"),
  );
  decipher.setAuthTag(Buffer.from(input.authTagBase64, "base64"));
  return Buffer.concat([decipher.update(input.encrypted), decipher.final()]);
}

function assertSafeZip(zip: AdmZip, root: string) {
  const resolvedRoot = path.resolve(root);

  for (const entry of zip.getEntries()) {
    const resolved = path.resolve(root, entry.entryName);
    if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + path.sep)) {
      throw new Error(`Unsafe payload path rejected: ${entry.entryName}`);
    }
  }
}

export async function requestSignedPackageToken(context: PremiumPayloadContext): Promise<PremiumPayloadStep> {
  const manifest = await readInstallerManifest(context.installationRoot);
  requireManifestPayload(manifest);
  debugLicense("installer.package_authorize_request", {
    currentDomain: context.domain,
    currentProductCode: context.productCode,
    installationId: context.installationId,
    fingerprintHash: context.fingerprintHash,
    payloadId: manifest.payloadId,
    manifestProductCode: manifest.product?.code,
    runtimeVersion: manifest.runtime?.version,
  });
  const response = await fetch(new URL("/api/license/package-authorize", `${requireLicenseServerUrl()}/`), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      licenseToken: context.licenseToken,
      productCode: context.productCode,
      domain: context.domain,
      serverIp: context.serverIp,
      hostname: context.hostname,
      installationId: context.installationId,
      payloadId: manifest.payloadId,
      runtimeVersion: manifest.runtime?.version,
      productVersion: context.runtimeVersion,
    }),
    cache: "no-store",
  });
  const authorization = (await response.json().catch(() => ({}))) as PayloadAuthorization;
  context.authorization = authorization;

  debugLicense("installer.package_authorize_response", {
    responseOk: response.ok,
    status: response.status,
    authorized: authorization.authorized,
    reason: authorization.reason,
    currentDomain: context.domain,
    currentProductCode: context.productCode,
    installationId: context.installationId,
    fingerprintHash: context.fingerprintHash,
    payloadId: authorization.payload?.payloadId || manifest.payloadId,
    manifestProductCode: manifest.product?.code,
    responseProductCode: authorization.package?.productCode,
  });

  if (!response.ok || !authorization.authorized) {
    throw new Error(authorization.reason || authorization.message || "payload_authorization_failed");
  }

  return {
    name: "requestSignedPackageToken",
    status: "ready",
    detail: "WOCSOL Main authorized this activated installation for one payload download.",
  };
}

export async function requestAuthorizedPayloadDownloadUrl(context: PremiumPayloadContext): Promise<PremiumPayloadStep> {
  const authorization = requireAuthorizedPayload(context);
  return {
    name: "requestAuthorizedPayloadDownloadUrl",
    status: "ready",
    detail: `Authorized payload URL received; expires according to WOCSOL Main policy.`,
  };
}

export async function downloadPayload(context: PremiumPayloadContext): Promise<PremiumPayloadStep> {
  const manifest = await readInstallerManifest(context.installationRoot);
  const authorization = requireAuthorizedPayload(context);
  const downloadUrl = resolvePayloadDownloadUrl(authorization.downloadUrl!);
  debugLicense("installer.payload_download_url", {
    originalHost: new URL(authorization.downloadUrl!, `${requireLicenseServerUrl()}/`).hostname,
    resolvedHost: new URL(downloadUrl).hostname,
  });
  const response = await fetch(downloadUrl, {
    headers: { Accept: "application/octet-stream, application/zip" },
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error(`Payload download failed with HTTP ${response.status}.`);
  }

  const encrypted = Buffer.from(await response.arrayBuffer());
  const payload = requireManifestPayload(manifest);

  if (sha256(encrypted) !== payload.sha256) {
    throw new Error("Encrypted payload checksum mismatch.");
  }

  const workDir = path.join(context.installationRoot, ".wocsol", "payload");
  await fs.mkdir(workDir, { recursive: true });
  const encryptedPath = path.join(workDir, manifest.payload?.file || "payload.enc");
  await fs.writeFile(encryptedPath, encrypted);
  context.encryptedPayloadPath = encryptedPath;

  return {
    name: "downloadPayload",
    status: "ready",
    detail: `Encrypted payload downloaded and checksum verified (${encrypted.length} bytes).`,
  };
}

export async function verifyPayload(context: PremiumPayloadContext): Promise<PremiumPayloadStep> {
  const manifest = await readInstallerManifest(context.installationRoot);
  const payload = requireManifestPayload(manifest);
  const authorization = requireAuthorizedPayload(context);
  const encryptedPath = context.encryptedPayloadPath;

  if (!encryptedPath) throw new Error("Encrypted payload has not been downloaded.");
  if (authorization.payload?.payloadId && authorization.payload.payloadId !== manifest.payloadId) {
    throw new Error("Authorized payload ID does not match installer manifest.");
  }

  const encrypted = await fs.readFile(encryptedPath);
  const keyBase64 = authorization.payload?.decryptionKeyBase64 || "";
  const iv = authorization.payload?.encryption?.iv || payload.encryption?.iv || "";
  const authTag = authorization.payload?.encryption?.authTag || payload.encryption?.authTag || "";

  if (!keyBase64 || !iv || !authTag) {
    throw new Error("Payload decryption material is missing.");
  }

  const decrypted = decryptPayload({
    encrypted,
    keyBase64,
    ivBase64: iv,
    authTagBase64: authTag,
  });

  if (sha256(decrypted) !== payload.plaintextSha256) {
    throw new Error("Decrypted payload checksum mismatch.");
  }

  const decryptedPath = path.join(path.dirname(encryptedPath), "payload.zip");
  await fs.writeFile(decryptedPath, decrypted);
  context.decryptedPayloadPath = decryptedPath;

  return {
    name: "verifyPayload",
    status: "ready",
    detail: `Payload decrypted and verified against plaintext SHA-256 ${payload.plaintextSha256}.`,
  };
}

export async function extractPayload(context: PremiumPayloadContext): Promise<PremiumPayloadStep> {
  const payloadPath = context.decryptedPayloadPath;
  const authorization = requireAuthorizedPayload(context);

  if (!payloadPath) throw new Error("Verified payload zip is missing.");

  const zip = new AdmZip(payloadPath);
  const stagingRoot = path.join(context.installationRoot, ".wocsol", "payload", "extracted");
  await fs.rm(stagingRoot, { recursive: true, force: true });
  await fs.mkdir(stagingRoot, { recursive: true });
  assertSafeZip(zip, stagingRoot);
  zip.extractAllTo(stagingRoot, true);

  const certificateBase64 = authorization.installationCertificate?.certificateBase64 || "";
  const fingerprintHash =
    authorization.installationCertificate?.fingerprintHash || context.fingerprintHash;

  if (!certificateBase64) {
    throw new Error("Installation certificate was not returned by WOCSOL Main.");
  }

  const installerSql = await findFirstFile(stagingRoot, "installer.sql");

  if (!installerSql) {
    throw new Error("Payload did not include installer.sql. Regenerate the package after adding a database schema dump.");
  }

  await fs.copyFile(installerSql, path.join(context.installationRoot, "installer.sql"));
  context.payloadStagingPath = stagingRoot;
  context.installationCertificateBase64 = certificateBase64;
  context.installationFingerprintHash = fingerprintHash;

  return {
    name: "extractPayload",
    status: "ready",
    detail: "Payload extracted into staging and installer.sql prepared for database migration.",
  };
}

export async function finalizePremiumPayloadInstall(
  context: PremiumPayloadContext,
  options: {
    deferRestartSensitiveFiles?: boolean;
    database?: DatabaseConfigInput;
  } = {},
) {
  if (!context.payloadStagingPath) {
    throw new Error("Premium payload staging folder is missing.");
  }

  const envUpdates: Record<string, string> = {
    ...databaseEnvUpdates(options.database),
    WOCSOL_ALLOWED_DEV_ORIGIN: context.domain,
    WOCSOL_INSTALLATION_CERTIFICATE_BASE64:
      context.installationCertificateBase64 || "",
    WOCSOL_INSTALLATION_FINGERPRINT_HASH:
      context.installationFingerprintHash || context.fingerprintHash,
  };

  if (options.deferRestartSensitiveFiles) {
    await writePostInstallHandoffFiles(context.installationRoot);
  }

  await removeInstallerOnlyFiles(context.installationRoot, {
    deferRestartSensitiveFiles: options.deferRestartSensitiveFiles,
  });

  if (!options.deferRestartSensitiveFiles) {
    await copyDirContents(context.payloadStagingPath, context.installationRoot, {
      skipRestartSensitiveRootFiles: false,
      skipDeferredPayloadOverlayFiles: false,
    });
  }

  await writeEnvSetting(context.installationRoot, envUpdates);

  if (!options.deferRestartSensitiveFiles) {
    await reconcileFinalApplicationRoutes(context.installationRoot);
    await installPayloadDependencies(context.installationRoot);
    await assertFinalApplicationReady(
      context.installationRoot,
      context.payloadStagingPath,
    );
  }
}

export async function applyDeferredPremiumPayloadFiles(context: PremiumPayloadContext) {
  if (!context.payloadStagingPath) {
    throw new Error("Premium payload staging folder is missing.");
  }

  await copyDirContents(context.payloadStagingPath, context.installationRoot);
  await installPayloadDependencies(context.installationRoot);
  await removeInstallerOnlyFiles(context.installationRoot, {
    payloadStagingPath: context.payloadStagingPath,
  });
  await copyRestartSensitiveRootFiles(context.payloadStagingPath, context.installationRoot);
  await reconcileFinalApplicationRoutes(context.installationRoot);
  await assertFinalApplicationReady(
    context.installationRoot,
    context.payloadStagingPath,
  );
}

export async function startDeferredPremiumPayloadFinalization(
  context: PremiumPayloadContext,
  options: { delayMs?: number } = {},
) {
  if (!context.payloadStagingPath) {
    throw new Error("Premium payload staging folder is missing.");
  }

  const runtimeRoot = path.join(context.installationRoot, ".wocsol", "runtime");
  const jobPath = path.join(runtimeRoot, "deferred-finalization-job.json");
  const statusPath = path.join(runtimeRoot, "deferred-finalization-status.json");
  const workerPath = path.join(
    context.installationRoot,
    "scripts",
    "wocsol-finalize-install.cjs",
  );

  await fs.mkdir(runtimeRoot, { recursive: true });
  await fs.writeFile(
    jobPath,
    JSON.stringify(
      {
        installationRoot: context.installationRoot,
        payloadStagingPath: context.payloadStagingPath,
        createdAt: new Date().toISOString(),
      },
      null,
      2,
    ),
    "utf8",
  );
  await fs.writeFile(
    statusPath,
    JSON.stringify(
      {
        status: "pending",
        step: "queued",
        updatedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
    "utf8",
  );

  const child = spawn(process.execPath, [workerPath, jobPath], {
    cwd: context.installationRoot,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: {
      ...process.env,
      WOCSOL_DEFERRED_FINALIZATION_DELAY_MS: String(options.delayMs ?? 1500),
    },
  });

  child.unref();
}

export async function acquirePremiumPayload(context: PremiumPayloadContext): Promise<PremiumPayloadResult> {
  const manifest = await readInstallerManifest(context.installationRoot);
  const steps = [
    await requestSignedPackageToken(context),
    await requestAuthorizedPayloadDownloadUrl(context),
    await downloadPayload(context),
    await verifyPayload(context),
    await extractPayload(context),
  ];

  return {
    ready: steps.every((step) => step.status === "ready"),
    mode: "wocsol-main",
    payloadId: manifest.payloadId || "",
    steps,
  };
}
