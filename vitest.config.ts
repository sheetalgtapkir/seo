import { defineConfig } from "vitest/config";
import os from "node:os";
import path from "node:path";

export default defineConfig({
  test: {
    environment: "node", include: ["tests/**/*.test.ts"], testTimeout: 60000,
    // website job results are saved to disk; tests never write into the project folder
    env: { SITE_DATA_DIR: path.join(os.tmpdir(), "ai-website-qa-vitest", String(process.pid)) },
  },
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
});
