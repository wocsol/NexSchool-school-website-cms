import fs from "fs/promises";
import path from "path";

function getStatusFilePath() {
  const configuredPath = process.env.LICENSE_LOCAL_STATUS_PATH?.trim();

  if (configuredPath) {
    return path.resolve(configuredPath);
  }

  return path.join(process.cwd(), ".wocsol", "license.token");
}

function isMissingFileError(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    String((error as { code?: string }).code) === "ENOENT"
  );
}

export async function readLocalLicenseToken() {
  try {
    return (await fs.readFile(getStatusFilePath(), "utf8")).trim() || null;
  } catch (error) {
    if (isMissingFileError(error)) {
      return null;
    }

    throw error;
  }
}

export async function saveLocalLicenseToken(token: string) {
  if (process.env.VERCEL) {
    return;
  }

  const statusFilePath = getStatusFilePath();

  await fs.mkdir(path.dirname(statusFilePath), { recursive: true });
  await fs.writeFile(statusFilePath, `${token.trim()}\n`, "utf8");
}

export async function clearLocalLicenseActivation() {
  try {
    await fs.unlink(getStatusFilePath());
  } catch (error) {
    if (!isMissingFileError(error)) {
      throw error;
    }
  }
}