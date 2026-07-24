import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";
import { getLicenseSessionSecret } from "@/lib/license/session";
import {
  isWocsolPublicPath,
  verifyWocsolRuntimeLicense,
} from "@/lib/wocsol/runtimeLicense";

function getRequiredRole(pathname: string) {
  if (pathname.startsWith("/api/admin/") || pathname.startsWith("/admin/")) {
    return {
      role: "admin",
      redirectTo: "/",
    };
  }

  if (pathname.startsWith("/user/")) {
    return {
      role: "user",
      redirectTo: "/",
    };
  }

  if (pathname.startsWith("/emp/")) {
    return {
      role: "employee",
      redirectTo: "/emp",
    };
  }

  return null;
}

async function enforceRoleAccess(request: NextRequest) {
  const guard = getRequiredRole(request.nextUrl.pathname);

  if (!guard) {
    return NextResponse.next();
  }

  let role = "";

  try {
    const token = await getToken({
      req: request,
      secret: process.env.NEXTAUTH_SECRET,
    });

    role = typeof token?.role === "string" ? token.role : "";
  } catch {
    role = "";
  }

  if (role === guard.role) {
    return NextResponse.next();
  }

  if (request.nextUrl.pathname.startsWith("/api/")) {
    return NextResponse.json(
      {
        success: false,
        reason: role ? "forbidden" : "unauthorized",
        message: role
          ? "This account cannot access admin APIs."
          : "Login as an administrator before using admin APIs.",
      },
      { status: role ? 403 : 401 },
    );
  }

  const url = request.nextUrl.clone();
  url.pathname = guard.redirectTo;
  url.search = "";

  return NextResponse.redirect(url);
}

export async function middleware(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  if (isWocsolPublicPath(pathname)) {
    return NextResponse.next();
  }

  const result = await verifyWocsolRuntimeLicense(request, {
    statusSecret: getLicenseSessionSecret(),
  });

  if (!result.ok) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json(
        {
          success: false,
          reason: result.reason || "license_required",
          message: "Activate this installation before using protected APIs.",
        },
        { status: 403 },
      );
    }

    const url = request.nextUrl.clone();
    url.pathname = "/activate";
    url.search = "";
    url.searchParams.set("activation", "required");
    url.searchParams.set("reason", result.reason || "license_required");

    return NextResponse.redirect(url);
  }

  return enforceRoleAccess(request);
}

export const config = {
  matcher: ["/:path*"],
};
