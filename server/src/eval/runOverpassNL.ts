/**
 * Kind matching on an outside dataset: OverpassNL (Staniek et al., TACL 2024,
 * https://github.com/raphael-sch/OverpassNL), English requests written for real
 * Overpass queries shared on overpass-turbo.eu.
 *
 *   npm run eval:overpassnl -- [--label name] [--limit n] [--concurrency n] [--fresh]
 *
 * --fresh asks the LLM again instead of using saved answers (and saves nothing), to see how much results move between
 * runs.
 *
 * Only the requests whose query looks for one kind of place (one exact tag such
 * as amenity=toilets, nothing else) are used. Each goes through the
 * understanding step alone (no planning), and is scored like a dev case with one
 * expected item: is one of the chosen OSM kinds that tag, or a more specific
 * kind of it? The requests are labels for a map search ("hostel in current
 * view"), not stops on a walk, and the understanding step finds no stop in some
 * of them; each is therefore sent inside the same frame (WALK_FRAME). The
 * dataset has no licence file, so it is downloaded into
 * eval/external/ (not in git) and never copied into the repository; runs are
 * saved there too, since they contain its requests.
 * PRESET_INDEX_DIR runs the same requests against another preset index.
 */
import "dotenv/config";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import { kindTagMatch, scoreUnderstanding, type Expected } from "./metrics.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const DIR = join(REPO_ROOT, "eval", "external", "overpassnl");
const ZIP_URL = "https://github.com/raphael-sch/OverpassNL/raw/main/dataset/OverpassNL_v1.zip";
const SPLITS = ["train", "dev", "test"] as const;
const WALK_FRAME = (request: string) => `On my walk I want to stop at: ${request}`;

/** Keys whose values are kinds of place a person could walk to. */
const PLACE_KEYS = new Set(["amenity", "shop", "tourism", "leisure", "craft", "healthcare", "historic", "office", "sport", "club"]);

/**
 * The one tag a query looks for, or null when it asks for anything more: another tag, a name, a regular expression,
 * a distance, a user or a date. The same tag on nodes, ways and relations counts once.
 */
export function singleKindTag(query: string): string | null {
  if (/around|if:|uid:|user:|changed|newer|poly:|\((?:r|w|n|id)[:.]/.test(query)) return null;
  const filters = [...query.matchAll(/\[([^[\]]*)\]/g)].map((m) => m[1]).filter((f) => !/^(out|timeout|bbox|maxsize|date)\b/.test(f));
  if (filters.length === 0) return null;
  const tags = new Set<string>();
  for (const f of filters) {
    const m = /^"([^"]+)"="([^"*]+)"$/.exec(f);
    if (!m || !PLACE_KEYS.has(m[1])) return null;
    tags.add(`${m[1]}=${m[2]}`);
  }
  return tags.size === 1 ? [...tags][0] : null;
}

/** The files of a zip archive (stored or deflated entries), by name. */
export function unzip(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error("not a zip file");
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = buf.readUInt16LE(eocd + 10); n > 0; n--) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    if (!name.endsWith("/")) out.set(name, method === 8 ? inflateRawSync(data) : Buffer.from(data));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

interface Case {
  id: string;
  split: (typeof SPLITS)[number];
  request: string;
  tag: string;
}

async function loadCases(): Promise<Case[]> {
  const zipFile = join(DIR, "OverpassNL_v1.zip");
  if (!existsSync(zipFile)) {
    await mkdir(DIR, { recursive: true });
    console.log(`Downloading ${ZIP_URL}`);
    const res = await fetch(ZIP_URL);
    if (!res.ok) throw new Error(`Download failed: ${res.status}`);
    await writeFile(zipFile, Buffer.from(await res.arrayBuffer()));
  }
  const files = unzip(await readFile(zipFile));
  const text = (name: string) => {
    const f = [...files.entries()].find(([k]) => k.endsWith(`/${name}`) || k === name)?.[1];
    if (!f) throw new Error(`${name} missing from the archive`);
    return f.toString("utf8").split("\n");
  };
  const cases: Case[] = [];
  const seen = new Set<string>();
  for (const split of SPLITS) {
    const nl = text(`dataset.${split}.nl`), query = text(`dataset.${split}.query`);
    nl.forEach((request, i) => {
      const tag = singleKindTag(query[i] ?? "");
      const key = request.trim().toLowerCase();
      if (!tag || !key || seen.has(key)) return;
      seen.add(key);
      cases.push({ id: `${split}-${i + 1}`, split, request: request.trim(), tag });
    });
  }
  return cases;
}

function args() {
  const a = process.argv.slice(2);
  const val = (name: string) => {
    const i = a.indexOf(name);
    return i >= 0 ? a[i + 1] : undefined;
  };
  return {
    label: val("--label") ?? "run",
    limit: val("--limit") ? Number(val("--limit")) : null,
    concurrency: Math.max(1, Math.min(10, Number(val("--concurrency") ?? 6))),
    fresh: a.includes("--fresh"),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const opts = args();
  process.env.API_CACHE = opts.fresh ? "off" : "record";
  const { understand } = await import("../understand/understand.js");
  const { llmModel, embeddingModel } = await import("./../understand/openai.js");
  const { PARAMS } = await import("../params.js");

  let cases = await loadCases();
  if (opts.limit) cases = cases.slice(0, opts.limit);
  console.log(`${cases.length} single-kind requests (${SPLITS.map((s) => `${s} ${cases.filter((c) => c.split === s).length}`).join(", ")}), ${llmModel()} / ${embeddingModel()}, index ${process.env.PRESET_INDEX_DIR ?? "default"}`);

  type Result = Case & {
    error?: string;
    items?: number;
    found?: boolean;
    kinds?: string[];
    kindsFit?: number;
    shortlist?: boolean;
    shortcut?: boolean | null;
    llmPicks?: number;
  };
  const results: Result[] = new Array(cases.length);
  let next = 0, done = 0;
  await Promise.all(
    Array.from({ length: opts.concurrency }, async () => {
      while (next < cases.length) {
        const i = next++;
        const c = cases[i];
        try {
          const u = await understand(WALK_FRAME(c.request));
          const expected: Expected = { items: [{ what: c.request, tags: [c.tag] }], street: [], unsupported: [] };
          const s = scoreUnderstanding(expected, { items: u.items, street: u.street, unsupported: u.unsupported, kindChoices: u.kindChoices });
          const paired = s.pairs[0] ? u.items[s.pairs[0].produced] : null;
          const kinds = paired ? paired.osm : u.items.flatMap((it) => it.osm);
          results[i] = {
            ...c,
            items: u.items.length,
            found: s.itemsMatched === 1,
            kinds: kinds.map((k) => k.presetId),
            kindsFit: kinds.filter((k) => kindTagMatch(k.tags, c.tag) > 0).length,
            shortlist: s.shortlist.hit === 1,
            shortcut: s.shortcut.n ? s.shortcut.correct === s.shortcut.n : null,
            llmPicks: (u.kindChoices ?? []).filter((k) => k.by === "llm").length,
          };
        } catch (e) {
          results[i] = { ...c, error: e instanceof Error ? e.message : String(e) };
        }
        if (++done % 50 === 0) console.log(`  ${done}/${cases.length}`);
      }
    }),
  );

  const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}% (${n}/${d})` : "n/a");
  const summarize = (rs: Result[]) => {
    const ok = rs.filter((r) => !r.error);
    const kinds = ok.reduce((a, r) => a + (r.kinds?.length ?? 0), 0);
    const shortcut = ok.filter((r) => r.shortcut !== null && r.shortcut !== undefined);
    return {
      cases: rs.length,
      errors: rs.length - ok.length,
      found: pct(ok.filter((r) => r.found).length, ok.length),
      kindsFit: pct(ok.reduce((a, r) => a + (r.kindsFit ?? 0), 0), kinds),
      shortlist: pct(ok.filter((r) => r.shortlist).length, ok.length),
      shortcut: pct(shortcut.filter((r) => r.shortcut).length, shortcut.length),
      llmPicks: ok.reduce((a, r) => a + (r.llmPicks ?? 0), 0),
    };
  };
  const summary: Record<string, ReturnType<typeof summarize>> = { all: summarize(results) };
  for (const s of SPLITS) summary[s] = summarize(results.filter((r) => r.split === s));
  console.log("\n            found              kinds fit          shortlist          shortcut right     LLM picks  errors");
  for (const [k, v] of Object.entries(summary)) {
    console.log(`  ${k.padEnd(6)}  ${v.found.padEnd(17)}  ${v.kindsFit.padEnd(17)}  ${v.shortlist.padEnd(17)}  ${v.shortcut.padEnd(17)}  ${String(v.llmPicks).padEnd(9)}  ${v.errors}`);
  }

  const started = new Date();
  const z = (n: number) => String(n).padStart(2, "0");
  const stamp = `${started.getFullYear()}-${z(started.getMonth() + 1)}-${z(started.getDate())}_${z(started.getHours())}-${z(started.getMinutes())}-${z(started.getSeconds())}`;
  const out = join(DIR, "runs", `${stamp}_${opts.label}.json`);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify({ meta: { label: opts.label, fresh: opts.fresh, frame: WALK_FRAME("<request>"), index: process.env.PRESET_INDEX_DIR ?? "default", llmModel: llmModel(), embeddingModel: embeddingModel(), params: PARAMS }, summary, results }, null, 2));
  console.log(`\nSaved ${out}`);
}
