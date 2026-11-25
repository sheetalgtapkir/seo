// Diagnostic: run one real audit and print what each category and screen size did.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runAudit } from "../../src/lib/audit/engine";

async function main() {
  const url = process.argv[2];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qa-diag-"));
  const t0 = Date.now();
  const r = await runAudit(url, dir, (m) => console.log(`  [${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`));
  console.log(`\nstatus ${r.status} in ${((Date.now() - t0) / 1000).toFixed(0)} s — ${r.statusNote}`);
  for (const c of r.categories) console.log(`  ${c.id.padEnd(12)} ${c.status}`);
  for (const l of r.limitations.notTested.filter((x) => /^(Mobile|Tablet|Desktop) [\d ×]+:/.test(x))) console.log(`  ${l}`);
  for (const c of r.categories.find((x) => x.id === "performance")!.checks) console.log(`  ${c.name}: ${c.status} ${c.finding}`);
  console.log(`  spelling rows: ${r.spellingRows.map((s) => `${s.incorrect}(${s.kind || "error"})`).join(", ") || "none"}`);
  console.log(`  goto/Call-log text in report: ${(JSON.stringify(r).match(/page\.goto|Call log/g) || []).length}`);
}
main();
