import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Heavy server-only packages are loaded from node_modules at runtime instead of being bundled.
  serverExternalPackages: [
    "playwright-core", "lighthouse", "axe-core", "nspell", "dictionary-en", "dictionary-en-gb",
    "docx", "cheerio", "undici",
  ],
  poweredByHeader: false,
  async headers() {
    return [{
      source: "/(.*)",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "no-referrer" },
      ],
    }];
  },
};

export default nextConfig;
