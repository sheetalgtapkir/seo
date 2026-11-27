import { describe, it, expect, vi, beforeEach } from "vitest";

const TOKEN = "test-secret-token-123";
const pw = vi.hoisted(() => ({
  connectOverCDP: vi.fn(),
  launch: vi.fn(),
  executablePath: vi.fn(() => ""),
}));
vi.mock("playwright-core", () => ({ chromium: pw }));

async function load(env: Record<string, string>) {
  vi.resetModules();
  for (const k of ["BROWSERLESS_TOKEN", "BROWSERLESS_URL", "BROWSERLESS_SESSION_TIMEOUT_SECONDS", "CHROMIUM_EXECUTABLE_PATH"]) delete process.env[k];
  Object.assign(process.env, env);
  return import("@/lib/audit/browser");
}

describe("Browserless connection", () => {
  beforeEach(() => { pw.connectOverCDP.mockReset(); pw.launch.mockReset(); });

  it("connects over CDP with the token as a query parameter when BROWSERLESS_TOKEN is set", async () => {
    const fake = { version: () => "131.0", on: vi.fn() };
    pw.connectOverCDP.mockResolvedValue(fake);
    const { launchBrowser } = await load({ BROWSERLESS_TOKEN: TOKEN });
    await expect(launchBrowser()).resolves.toBe(fake);
    // the session timeout must cover a whole audit (Browserless's 60 s default closed the browser mid-audit)
    expect(pw.connectOverCDP.mock.calls[0][0]).toBe(`wss://production-sfo.browserless.io/?token=${TOKEN}&timeout=300000`);
    expect(fake.on).toHaveBeenCalledWith("disconnected", expect.any(Function));
    expect(pw.launch).not.toHaveBeenCalled();
  });

  it("launches local Chromium when no token is set", async () => {
    const fake = {};
    pw.launch.mockResolvedValue(fake);
    const { launchBrowser } = await load({});
    await expect(launchBrowser()).resolves.toBe(fake);
    expect(pw.connectOverCDP).not.toHaveBeenCalled();
  });

  it("falls back to local Chromium when Browserless is unreachable", async () => {
    const fake = {};
    pw.connectOverCDP.mockRejectedValue(new Error("connect failed"));
    pw.launch.mockResolvedValue(fake);
    const { launchBrowser } = await load({ BROWSERLESS_TOKEN: TOKEN });
    await expect(launchBrowser()).resolves.toBe(fake);
  });

  it("never exposes the token in errors or logs", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    pw.connectOverCDP.mockRejectedValue(new Error(`WebSocket error: wss://production-sfo.browserless.io/?token=${TOKEN} 401 Unauthorized`));
    pw.launch.mockRejectedValue(new Error("no browser"));
    const { launchBrowser } = await load({ BROWSERLESS_TOKEN: TOKEN });
    const e = await launchBrowser().catch((x: Error) => x);
    expect((e as Error).message).toMatch(/Browserless/);
    expect((e as Error).message).toMatch(/401 Unauthorized/);
    expect((e as Error).message).not.toContain(TOKEN);
    expect(JSON.stringify(err.mock.calls)).not.toContain(TOKEN);
    err.mockRestore();
  });
});
