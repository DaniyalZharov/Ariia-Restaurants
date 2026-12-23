import type { NextConfig } from "next";

// Optional hostname for testing the guest menu on a second device.
// Better Auth checks staff origins separately.
const devHost = process.env.ARIIA_DEV_HOST?.trim();
if (devHost && !/^[a-z0-9.-]+$/i.test(devHost)) {
  throw new Error("ARIIA_DEV_HOST must be a single hostname or IPv4 address without a port.");
}

const nextConfig: NextConfig = {
  allowedDevOrigins: devHost ? [devHost] : [],
};

export default nextConfig;
