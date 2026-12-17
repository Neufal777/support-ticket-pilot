import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The Agent SDK spawns the Claude Code binary; keep it out of the server bundle.
  serverExternalPackages: ["@anthropic-ai/claude-agent-sdk"],
  devIndicators: false,
};

export default nextConfig;
