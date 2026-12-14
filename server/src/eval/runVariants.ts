/**
 * The same sentences in other places and at other times, checked against the rules every plan must keep
 * (planRules.ts; docs/experiments.md, E36). No expected answers are needed.
 *
 *   npm run eval:variants -- [--set dev] [--limit N] [--only id1,id2] [--concurrency 1-3] [--record]
 *   Saved API answers only by default; --record allows new (paid) searches.
 *
 * Each case runs once per variant below: a start, an end and a departure time of its own. The time budget is the
 * case's own plus the variant's direct walk (the case's budget was written for its own, usually shorter, route).
 * The case's own start and end are never used, so no personal location from a case reaches the saved run.
 * Saved to eval/runs/<date>_variants-<set>.json (git-ignored from the public copy like every run).
 */
import "dotenv/config";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import type { EvalCase } from "./cases.js";
import { checkPlan, type RuleId, type Violation } from "./planRules.js";
import { VARIANTS, variantBudget, type Variant } from "./variants.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SERVER_DIR = resolve(REPO_ROOT, "server");

function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] ?? null : null;
}

const set = arg("--set") ?? "dev";
if (set !== "dev") throw new Error("Only the dev set: the test set stays unseen.");
const limit = arg("--limit") ? Number(arg("--limit")) : Infinity;
const only = arg("--only")?.split(",").map((s) => s.trim());
const concurrency = Math.max(1, Math.min(3, Number(arg("--concurrency") ?? 2)));

// Saved answers only, unless --record is given: new Google searches cost money and must be asked for.
process.env.API_CACHE = process.argv.includes("--record") ? "record" : "replay";
const { loadCity } = await import("../data/cityStore.js");
const { understand } = await import("../understand/understand.js");
const { planWalk } = await import("../planning/planWalk.js");

const all: EvalCase[] = JSON.parse(await readFile(join(REPO_ROOT, "eval", `${set}.json`), "utf8"));
const cases = all.filter((c) => !only || only.includes(c.id)).slice(0, limit);
const city = await loadCity(process.env.CITY?.trim() || "cluj-napoca");

const GOOGLE_DIR = join(SERVER_DIR, "data", "api-cache", "google-text-search");
const countFiles = async (d: string) => (await readdir(d).catch(() => [])).length;
const googleBefore = await countFiles(GOOGLE_DIR);

interface RunResult {
  caseId: string;
  variant: string;
  budgetMinutes: number | null;
  violations: Violation[];
  error: string | null;
  stops: Array<{ label: string; name: string | null; arriveMinute: number; stayMinutes: number; openWholeStay: boolean | null; hoursSource: "google" | "osm" | null; rated: boolean }>;
  skipped: string[];
  notices: string[];
  totals: unknown;
}

async function runOne(c: EvalCase, v: Variant): Promise<RunResult> {
  const budgetMinutes = variantBudget(c.budgetMinutes, v);
  const r: RunResult = { caseId: c.id, variant: v.id, budgetMinutes, violations: [], error: null, stops: [], skipped: [], notices: [], totals: null };
  try {
    const u = await understand(c.request.trim(), { origin: v.origin.label, destination: v.destination.label });
    const plan = await planWalk(city, { origin: v.origin, destination: v.destination, budgetMinutes, departAt: v.departAt, items: u.items, street: u.street });
    r.violations = checkPlan(u.items, u.street, plan);
    r.stops = plan.stops.map((s) => ({ label: s.label, name: s.name, arriveMinute: s.arriveMinute, stayMinutes: s.stayMinutes, openWholeStay: s.openWholeStay, hoursSource: s.hoursSource, rated: s.rating != null }));
    r.skipped = plan.skipped.map((s) => `${s.label}: ${s.reason}`);
    r.notices = plan.notices;
    r.totals = plan.totals;
  } catch (e) {
    r.error = e instanceof Error ? e.message : String(e);
  }
  return r;
}

const jobs = cases.flatMap((c) => VARIANTS.map((v) => () => runOne(c, v)));
const results: RunResult[] = new Array(jobs.length);
const t0 = performance.now();
let next = 0, done = 0;
await Promise.all(
  Array.from({ length: concurrency }, async () => {
    while (next < jobs.length) {
      const k = next++;
      results[k] = await jobs[k]();
      if (++done % 10 === 0) console.log(`  ${done}/${jobs.length}`);
    }
  }),
);

const RULES: RuleId[] = ["open", "time", "required", "order", "streets", "detour"];
const planned = results.filter((r) => !r.error);
console.log(`\n${results.length} plans asked (${cases.length} cases × ${VARIANTS.length} variants), ${planned.length} made, ${results.length - planned.length} errors`);
for (const rule of RULES) {
  const bad = planned.filter((r) => r.violations.some((v) => v.rule === rule)).length;
  console.log(`  ${rule.padEnd(9)} kept in ${planned.length - bad}/${planned.length} plans`);
}
const allKept = planned.filter((r) => r.violations.length === 0).length;
console.log(`  all rules kept in ${allKept}/${planned.length} plans`);
for (const r of results) {
  if (r.error) console.log(`  ERROR ${r.caseId} ${r.variant}: ${r.error}`);
  for (const v of r.violations) console.log(`  ${v.rule.toUpperCase()} ${r.caseId} ${r.variant}: ${v.detail}`);
}
const googleNew = (await countFiles(GOOGLE_DIR)) - googleBefore;
console.log(`  new Google searches: ${googleNew}; ${((performance.now() - t0) / 1000).toFixed(0)} s`);

const d = new Date();
const z = (n: number) => String(n).padStart(2, "0");
const stamp = `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}_${z(d.getHours())}-${z(d.getMinutes())}-${z(d.getSeconds())}`;
const outDir = join(REPO_ROOT, "eval", "runs");
await mkdir(outDir, { recursive: true });
const outFile = join(outDir, `${stamp}_variants-${set}.json`);
await writeFile(outFile, JSON.stringify({ meta: { set, variants: VARIANTS, cases: cases.length, googleNew }, results }, null, 2) + "\n");
console.log(`Saved ${outFile}`);
