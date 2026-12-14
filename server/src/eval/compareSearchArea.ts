/**
 * Where to search Google: the whole area of the walk (before E37) or around the OSM places nearest the route (E37)?
 * Runs every dev case and every dev case × variant (E36) both ways, from saved answers only (no new searches), and
 * compares the places the planner gets to choose from and the plans (docs/experiments.md, E38).
 *
 *   npm run eval:search-area
 */
import "dotenv/config";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { EvalCase, LocationSpec } from "./cases.js";
import { VARIANTS, variantBudget } from "./variants.js";

process.env.API_CACHE = "replay";
const { loadCity } = await import("../data/cityStore.js");
const { understand } = await import("../understand/understand.js");
const { preparePlan, planWalk } = await import("../planning/planWalk.js");
const { PARAMS } = await import("../params.js");

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const cases: EvalCase[] = JSON.parse(await readFile(join(REPO_ROOT, "eval", "dev.json"), "utf8"));
const city = await loadCity("cluj-napoca");
const FOCUS = PARAMS.googleFocusPlaces.value;

type Loc = { text: string } | { lat: number; lng: number; label?: string };
const toLoc = (l: LocationSpec): Loc => (typeof l === "string" ? { text: l } : l);
const label = (l: LocationSpec) => (typeof l === "string" ? l : l.label ?? null);

interface Run { id: string; request: string; origin: Loc; destination: Loc; labels: { origin: string | null; destination: string | null }; budgetMinutes: number | null; departAt: string }
const runs: Run[] = [];
for (const c of cases) {
  runs.push({ id: c.id, request: c.request, origin: toLoc(c.origin), destination: toLoc(c.destination), labels: { origin: label(c.origin), destination: label(c.destination) }, budgetMinutes: c.budgetMinutes, departAt: c.departAt });
  for (const v of VARIANTS) {
    runs.push({ id: `${c.id}|${v.id}`, request: c.request, origin: v.origin, destination: v.destination, labels: { origin: v.origin.label, destination: v.destination.label }, budgetMinutes: variantBudget(c.budgetMinutes, v), departAt: v.departAt });
  }
}

type Mode = "whole" | "focused";
interface Side {
  pool: Array<{ key: string; name: string; source: string; rated: boolean; hours: boolean; lat: number; lng: number }>;
  stops: Array<{ name: string | null; lat: number; lng: number; rated: boolean; hours: boolean }>;
  walkMinutes: number;
  error: string | null;
}

async function side(r: Run, items: Awaited<ReturnType<typeof understand>>, mode: Mode): Promise<Side> {
  PARAMS.googleFocusPlaces.value = mode === "whole" ? 0 : FOCUS;
  const req = { origin: r.origin, destination: r.destination, budgetMinutes: r.budgetMinutes, departAt: r.departAt, items: items.items, street: items.street };
  try {
    const prep = await preparePlan(city, req);
    const plan = await planWalk(city, req);
    return {
      pool: prep.found.flatMap((f, i) =>
        f.candidates.map((c) => ({ key: `${i}|${c.google?.id ?? c.id}`, name: c.name, source: c.source, rated: c.rating != null, hours: c.hours != null, lat: c.lat, lng: c.lng })),
      ),
      stops: plan.stops.map((s) => ({ name: s.name, lat: s.lat, lng: s.lng, rated: s.rating != null, hours: s.openWholeStay != null })),
      walkMinutes: plan.totals.walkMinutes,
      error: null,
    };
  } catch (e) {
    return { pool: [], stops: [], walkMinutes: NaN, error: e instanceof Error ? e.message : String(e) };
  } finally {
    PARAMS.googleFocusPlaces.value = FOCUS;
  }
}

const out: Array<{ id: string; whole: Side; focused: Side; lost: string[]; lostUsed: string[]; gainedGoogle: string[] }> = [];
for (const [k, r] of runs.entries()) {
  const u = await understand(r.request.trim(), r.labels);
  const whole = await side(r, u, "whole");
  const focused = await side(r, u, "focused");
  const inFocused = new Set(focused.pool.map((p) => p.key));
  const inWhole = new Set(whole.pool.map((p) => p.key));
  // Google-only places the planner could choose with the whole-area search and cannot with the focused one.
  const lostPlaces = whole.pool.filter((p) => p.source === "google" && !inFocused.has(p.key));
  const used = (p: { lat: number; lng: number }) => whole.stops.some((s) => s.lat === p.lat && s.lng === p.lng);
  out.push({
    id: r.id,
    whole,
    focused,
    lost: lostPlaces.map((p) => p.name),
    lostUsed: lostPlaces.filter(used).map((p) => p.name),
    gainedGoogle: focused.pool.filter((p) => p.source !== "osm" && !inWhole.has(p.key)).map((p) => p.name),
  });
  if ((k + 1) % 20 === 0) console.log(`  ${k + 1}/${runs.length}`);
}

const ok = out.filter((o) => !o.whole.error && !o.focused.error);
const sum = (f: (o: (typeof out)[number]) => number) => ok.reduce((s, o) => s + f(o), 0);
const pct = (a: number, b: number) => `${a}/${b} (${((100 * a) / Math.max(1, b)).toFixed(1)} %)`;
const sameStops = (o: (typeof out)[number]) => JSON.stringify(o.whole.stops.map((s) => s.name)) === JSON.stringify(o.focused.stops.map((s) => s.name));
console.log(`\n${runs.length} plans (44 dev + 132 variants), ${ok.length} compared, ${out.length - ok.length} with an error`);
for (const m of ["whole", "focused"] as const) {
  const pool = sum((o) => o[m].pool.length), stops = sum((o) => o[m].stops.length);
  console.log(`  ${m.padEnd(8)} places to choose from ${pool}: rated ${pct(sum((o) => o[m].pool.filter((p) => p.rated).length), pool)}, hours ${pct(sum((o) => o[m].pool.filter((p) => p.hours).length), pool)}, Google-only ${sum((o) => o[m].pool.filter((p) => p.source === "google").length)}`);
  console.log(`  ${"".padEnd(8)} stops ${stops}: rated ${pct(sum((o) => o[m].stops.filter((s) => s.rated).length), stops)}, hours ${pct(sum((o) => o[m].stops.filter((s) => s.hours).length), stops)}; walking ${sum((o) => o[m].walkMinutes)} min in all`);
}
console.log(`  Google-only places lost from the choice: ${sum((o) => o.lost.length)} in ${ok.filter((o) => o.lost.length).length} plans; used by the whole-area plan: ${sum((o) => o.lostUsed.length)}`);
console.log(`  Google places new to the choice: ${sum((o) => o.gainedGoogle.length)}`);
const diff = ok.filter((o) => !sameStops(o));
const worse = diff.filter((o) => o.focused.walkMinutes > o.whole.walkMinutes), better = diff.filter((o) => o.focused.walkMinutes < o.whole.walkMinutes);
const fewer = ok.filter((o) => o.focused.stops.length < o.whole.stops.length), more = ok.filter((o) => o.focused.stops.length > o.whole.stops.length);
console.log(`  plans with other stops: ${diff.length}; more walking ${worse.length}, less ${better.length}, same ${diff.length - worse.length - better.length}; fewer stops ${fewer.length}, more stops ${more.length}`);
for (const o of worse.sort((a, b) => b.focused.walkMinutes - b.whole.walkMinutes - (a.focused.walkMinutes - a.whole.walkMinutes))) {
  console.log(`    +${o.focused.walkMinutes - o.whole.walkMinutes} min ${o.id}: ${o.whole.stops.map((s) => s.name).join(", ")} -> ${o.focused.stops.map((s) => s.name).join(", ")}`);
}
for (const o of [...fewer, ...more]) console.log(`    stops ${o.whole.stops.length} -> ${o.focused.stops.length} ${o.id}`);
for (const o of out.filter((o) => o.whole.error || o.focused.error)) console.log(`  ERROR ${o.id}: ${o.whole.error ?? ""} ${o.focused.error ?? ""}`);

const d = new Date();
const z = (n: number) => String(n).padStart(2, "0");
const file = join(REPO_ROOT, "eval", "runs", `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}_${z(d.getHours())}-${z(d.getMinutes())}-${z(d.getSeconds())}_search-area.json`);
await mkdir(dirname(file), { recursive: true });
// Names and numbers only, no coordinates (some dev cases start at a private location).
const strip = (s: Side) => ({ ...s, pool: s.pool.map(({ lat: _a, lng: _b, ...p }) => p), stops: s.stops.map(({ lat: _a, lng: _b, ...p }) => p) });
await writeFile(file, JSON.stringify(out.map((o) => ({ ...o, whole: strip(o.whole), focused: strip(o.focused) })), null, 1) + "\n");
console.log(`Saved ${file}`);
