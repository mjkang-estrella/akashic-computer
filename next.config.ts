import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // `next dev` would otherwise write AGENTS.md and CLAUDE.md into the repository.
  agentRules: false,
  // Explicit host for the shared development browser; no extra origins by default.
  allowedDevOrigins: process.env.AKASHIC_DEV_ORIGIN ? [process.env.AKASHIC_DEV_ORIGIN] : [],
};

export default nextConfig;
