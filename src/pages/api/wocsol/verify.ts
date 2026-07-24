import type { NextApiRequest, NextApiResponse } from "next";
import { NextRequest } from "next/server";
import { getLicenseSessionSecret } from "@/lib/license/session";
import { verifyWocsolRuntimeLicense } from "@/lib/wocsol/runtimeLicense";

function getFirstHeader(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] || "" : value || "";
}

function getRequestOrigin(request: NextApiRequest) {
  const forwardedProto = getFirstHeader(request.headers["x-forwarded-proto"])
    .split(",")[0]
    ?.trim();
  const forwardedHost = getFirstHeader(request.headers["x-forwarded-host"])
    .split(",")[0]
    ?.trim();
  const host =
    forwardedHost || getFirstHeader(request.headers.host) || "localhost:3000";
  const protocol = forwardedProto || "http";

  return `${protocol}://${host}`;
}

function toNextRequest(request: NextApiRequest) {
  const headers = new Headers();

  for (const [key, value] of Object.entries(request.headers)) {
    if (Array.isArray(value)) {
      for (const entry of value) headers.append(key, entry);
    } else if (typeof value !== "undefined") {
      headers.set(key, String(value));
    }
  }

  const url = new URL(request.url || "/api/wocsol/verify", getRequestOrigin(request));
  return new NextRequest(url, {
    headers,
    method: request.method || "GET",
  });
}

export default async function handler(
  request: NextApiRequest,
  response: NextApiResponse,
) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.setHeader("Allow", "GET, HEAD");
    response.status(405).json({ success: false, message: "Use GET." });
    return;
  }

  response.setHeader("Cache-Control", "no-store");

  const result = await verifyWocsolRuntimeLicense(toNextRequest(request), {
    statusSecret: getLicenseSessionSecret(),
  });

  response.status(result.ok ? 200 : 403).json({
    success: result.ok,
    valid: result.ok,
    activated: result.ok,
    reason: result.reason || null,
  });
}
