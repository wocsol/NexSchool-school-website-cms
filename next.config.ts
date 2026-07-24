import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  allowedDevOrigins: [
    "*.lvh.me",
    "lvh.me",
    ...(process.env.WOCSOL_ALLOWED_DEV_ORIGIN
      ? [process.env.WOCSOL_ALLOWED_DEV_ORIGIN]
      : []),
  ],
  reactStrictMode: true,
};

export default nextConfig;
