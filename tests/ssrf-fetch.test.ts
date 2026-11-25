import { describe, expect, it, vi } from "vitest";

// Simulate DNS rebinding: validation-time lookup returns a public IP, connect-time lookup returns loopback.
vi.mock("node:dns/promises", () => ({
  default: { lookup: vi.fn(async (host: string) => (host === "metadata.test" ? [{ address: "169.254.169.254", family: 4 }] : [{ address: "93.184.216.34", family: 4 }])) },
}));
vi.mock("node:dns", async () => {
  const lookup = (_h: string, _o: unknown, cb: (e: null, a: { address: string; family: number }[]) => void) => cb(null, [{ address: "127.0.0.1", family: 4 }]);
  return { default: { lookup }, lookup };
});

describe("safeFetch SSRF protection", () => {
  it("blocks a host that rebinds to a private address at connect time", async () => {
    const { safeFetch } = await import("@/lib/security/safeFetch");
    await expect(safeFetch("http://rebind.test/", { timeoutMs: 3000 })).rejects.toThrow(/private|reserved|Blocked/i);
  });
  it("blocks hosts that resolve to the cloud metadata address", async () => {
    const { safeFetch } = await import("@/lib/security/safeFetch");
    await expect(safeFetch("http://metadata.test/latest/meta-data/", { timeoutMs: 3000 })).rejects.toThrow(/169\.254\.169\.254/);
  });
  it("rejects non-http protocols", async () => {
    const { safeFetch } = await import("@/lib/security/safeFetch");
    await expect(safeFetch("file:///etc/passwd")).rejects.toThrow(/unsupported protocol/i);
  });
});
