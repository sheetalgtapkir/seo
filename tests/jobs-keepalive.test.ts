import { describe, it, expect, vi } from "vitest";

// The audit is controlled by the test: it finishes only when `finish` is called.
const ctl = vi.hoisted(() => ({ finish: () => {} }));
vi.mock("@/lib/audit/engine", () => ({
  runAudit: vi.fn(() => new Promise((resolve) => { ctl.finish = () => resolve({ ok: true }); })),
}));

import { createJob } from "@/lib/jobs";

// local mode: no Supabase variables, jobs stay in memory
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SECRET_KEY;

describe("createJob keepAlive (serverless)", () => {
  it("hands over a promise that settles only after the audit has finished", async () => {
    let task: Promise<unknown> | undefined;
    const job = await createJob("https://example.com/", { keepAlive: (t) => { task = t; } });
    expect(task).toBeInstanceOf(Promise);
    let settled = false;
    void task!.then(() => { settled = true; });
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(false); // the function must stay alive while the audit (and its browser) runs
    ctl.finish();
    await task;
    expect(settled).toBe(true);
    expect(job.state).toBe("done");
  });
});
