import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Playwright's base URL uses the loopback IP while Next dev starts on localhost.
  allowedDevOrigins: ["127.0.0.1"],
};

export default nextConfig;
