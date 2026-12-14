/**
 * Sentence → editable items.
 *
 *  1. The LLM reads the sentence and returns labels only: the separate items,
 *     plain search phrases for each, required/optional, order, count, pace,
 *     and street preferences chosen from the supported menu.
 *  2. Each search phrase is compared with the OSM and Google vocabularies
 *     (embeddings) to get real candidates.
 *  3. When the best candidate is not clearly ahead, the LLM picks from the
 *     candidates only (or none). It can never produce a tag that does not exist.
 *
 * Code turns the labels into minutes (stays.ts). The user then reviews and
 * edits everything before planning.
 */
import { PARAMS } from "../params.js";
import { STREET_PROPERTIES, streetProperty, type StreetPropertyId } from "../routing/streetProperties.js";
import type { Item, KindChoice, OsmKind, Pace, StreetPreference, TypicalVisit, Understanding } from "../types.js";
import { cached } from "../apiCache.js";
import { embed, llmCacheExtra, llmModel, llmParams, openai } from "./openai.js";
import { indexes, search, type Match } from "./vocabulary.js";
import { defaultStay } from "../planning/stays.js";

// Step 1: read the sentence

interface ParsedItem {
  phrase: string;
  label: string;
  search: string[];
  details: string;
  required: boolean;
  order: number | null;
  count: number | null;
  pace: Pace;
  typical_visit: TypicalVisit;
  stay_minutes: number | null;
}

interface Parsed {
  items: ParsedItem[];
  street: Array<{ property: StreetPropertyId; mode: "prefer" | "require" }>;
  unsupported: string[];
}

const PARSE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["items", "street", "unsupported"],
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["phrase", "label", "search", "details", "required", "order", "count", "pace", "typical_visit", "stay_minutes"],
        properties: {
          phrase: { type: "string" },
          label: { type: "string" },
          search: { type: "array", items: { type: "string" } },
          details: { type: "string" },
          required: { type: "boolean" },
          order: { anyOf: [{ type: "integer" }, { type: "null" }] },
          count: { anyOf: [{ type: "integer" }, { type: "null" }] },
          pace: { type: "string", enum: ["quick", "normal", "long"] },
          typical_visit: { type: "string", enum: ["brief", "short", "medium", "long"] },
          stay_minutes: { anyOf: [{ type: "integer" }, { type: "null" }] },
        },
      },
    },
    street: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["property", "mode"],
        properties: {
          property: { type: "string", enum: STREET_PROPERTIES.map((p) => p.id) },
          mode: { type: "string", enum: ["prefer", "require"] },
        },
      },
    },
    unsupported: { type: "array", items: { type: "string" } },
  },
} as const;

const PARSE_PROMPT = `
You read one request for a walk between two points and list what the person wants to do on the way.
Return labels only; the app turns them into numbers and searches the map itself.

You may be told where the walk starts and ends. The start and the end are never items, even when the request
mentions them (for example "before I reach X" when X is the end of the walk).

For each place the person wants to visit or pass, return one item. Each separate need is its own item, even when
one place could serve several of them.
- phrase: the person's own words for it.
- label: a short display name, capitalised ("Museum", "Coffee").
- search: 1 to 3 plain English names of kinds of place where this can be done, as they would appear on a map
  Name the general kind; style, diet, religion, price and similar qualities are wishes, even when a narrower
  kind of place exists ("a gothic cathedral" -> ["cathedral"], "a second-hand bookshop" -> ["bookshop"],
  "a halal butcher" -> ["butcher"]).
  Use the thing itself when it is a kind of place ("museum" -> ["museum"]).
  When it is a need rather than a place, name the kinds of place that meet it
  ("charge my phone" -> ["cafe", "library"]; "something sweet" -> ["bakery", "ice cream shop"]).
- details: words that describe what the place itself is like ("gothic", "second-hand", "halal", "with a garden",
  "that allows dogs"), in a few words; empty if none. Never put here what they will do there ("to meet a friend",
  "to work on my laptop"), how long they stay (that is pace), when it must be open (the app checks opening hours),
  or whether it is optional.
- required: false only if the words make it optional ("if there's one", "along the way", "maybe", "if possible",
  "if there's time"); otherwise true. Listing things or "then" does not make anything optional.
- order: 1, 2, 3... only when the person states a sequence between stops ("first", "then", "after that", "finally");
  otherwise null. A list joined by commas or "and" is not a sequence ("a chemist, a shoe repair shop and a key cutter"
  has no order).
- count: the number of such places when the person says a number or a plural with a number word; otherwise null.
- pace: "quick" if they signal a short stay ("quick", "grab", "pop in", "to go"), "long" if they signal a long one
  ("spend time", "explore", "linger", "relax"), otherwise "normal".
- typical_visit: how long this person will stay there. Judge by what they will do there, not by the kind of place
  alone; when they do not say, take what people usually do there:
  "brief" (a few minutes: buy one or two things they already know they want, such as medicine, bread, a newspaper
  or a drink; use a cash machine or a toilet; rest on a bench; or only see or pass a place on the way),
  "short" (about a quarter hour: look around a shop or buy several things, coffee to go, an errand at a counter),
  "medium" (about half an hour: sit down at a cafe or to eat or drink something, look around a gallery, an
  activity or a service that takes time, visit a church, spend time in a park),
  "long" (an hour or more: explore a museum or a large garden or attraction, a meal at a restaurant).
- stay_minutes: only if the person states a duration for this place ("an hour at the museum" -> 60); otherwise null.

Street preferences: when the person describes the streets or paths, or how the walk itself should be (how tiring,
how safe, what or whom they walk with), choose the items from this menu that clearly serve it. When they name the
streets they want, choose only those; do not add others for the reason they give.
A quality of a place ("a café that allows dogs") belongs in that place's details, never in street preferences.
${STREET_PROPERTIES.map((p) => `- ${p.id}: ${p.description}`).join("\n")}
Decide the mode separately for each preference, from the words about that preference only:
"require" when they say they cannot do without it ("no stairs at all"), otherwise "prefer". A polite request or a
wish ("please", "I'd like", "if possible") is "prefer", even when another preference in the same request is required.
A wish about the streets or the walk that no menu item serves ("shady", "flat", "scenic") goes in unsupported, in a
few words.

Do not add places or preferences the person did not ask for. Do not include the start or the end point as items.
`.trim();

/** Where the walk starts and ends, as the person typed them; lets the model tell the endpoints apart from stops. */
export interface Endpoints {
  origin?: string | null;
  destination?: string | null;
}

function userMessage(request: string, ends: Endpoints): string {
  const lines: string[] = [];
  if (ends.origin?.trim()) lines.push(`Start of the walk: ${ends.origin.trim()}`);
  if (ends.destination?.trim()) lines.push(`End of the walk: ${ends.destination.trim()}`);
  return lines.length ? `${lines.join("\n")}\n\nRequest: ${request}` : request;
}

async function parseSentence(request: string, ends: Endpoints): Promise<Parsed> {
  const model = llmModel();
  const user = userMessage(request, ends);
  return cached("llm-parse", { model, ...llmCacheExtra(), prompt: PARSE_PROMPT, request: user }, async () => {
    const res = await openai().responses.create({
      model,
      ...(llmParams() as object),
      input: [
        { role: "system", content: PARSE_PROMPT },
        { role: "user", content: user },
      ],
      text: { format: { type: "json_schema", name: "walk_request", schema: PARSE_SCHEMA, strict: true } },
    });
    return JSON.parse(res.output_text) as Parsed;
  });
}

// Steps 2 and 3: phrases → real kinds of place

interface Candidates {
  osm: Match[];
  google: Match[];
}

/** Take the best candidate without asking when it is clearly ahead of the next one. */
function clearWinner(matches: Match[], minScore: number): Match | null {
  const [first, second] = matches;
  if (!first || first.score < minScore) return null;
  if (!second || first.score - second.score >= PARAMS.presetClearLead.value) return first;
  return null;
}

/** Google type names are the vocabulary itself, so an exact name is unambiguous. */
function exactGoogle(matches: Match[]): Match | null {
  return matches[0] && matches[0].score > 0.97 ? matches[0] : null;
}

const PICK_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["picks"],
  properties: {
    picks: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["item", "osm", "google"],
        properties: {
          item: { type: "integer" },
          osm: { type: "array", items: { type: "string" } },
          google: { type: "array", items: { type: "string" } },
        },
      },
    },
  },
} as const;

interface Pick {
  item: number;
  osm: string[];
  google: string[];
}

async function pickKinds(items: ParsedItem[], cands: Candidates[]): Promise<Pick[]> {
  const listing = items
    .map((it, i) =>
      [
        `Item ${i}: "${it.phrase}" (searching for: ${it.search.join(", ")}${it.details ? `; wishes: ${it.details}` : ""})`,
        `  OSM options: ${cands[i].osm.map((m) => `${m.entry.id} = ${m.entry.name}`).join(" | ") || "none"}`,
        `  Google options: ${cands[i].google.map((m) => m.entry.id).join(" | ") || "none"}`,
      ].join("\n"),
    )
    .join("\n\n");
  const system = `
For each item, choose the kinds of place from its options that match what the person is looking for.
osm: 1 to 3 option ids; prefer the general kind over a narrow variant unless the person asked for that variant.
google: 0 to 2 option ids; choose none when no option is that kind of place.
Choose only from the listed options. Choose none rather than something that does not fit.
`.trim();
  const model = llmModel();
  const out = await cached("llm-pick", { model, ...llmCacheExtra(), system, listing }, async () => {
    const res = await openai().responses.create({
      model,
      ...(llmParams() as object),
      input: [
        { role: "system", content: system },
        { role: "user", content: listing },
      ],
      text: { format: { type: "json_schema", name: "kind_picks", schema: PICK_SCHEMA, strict: true } },
    });
    return JSON.parse(res.output_text) as { picks: Pick[] };
  });
  return out.picks;
}

function dedupe(matches: Match[]): Match[] {
  const best = new Map<string, Match>();
  for (const m of matches) {
    const prev = best.get(m.entry.id);
    if (!prev || prev.score < m.score) best.set(m.entry.id, m);
  }
  return [...best.values()].sort((a, b) => b.score - a.score);
}

export async function understand(request: string, ends: Endpoints = {}): Promise<Understanding> {
  const parsed = await parseSentence(request, ends);
  const { osm, google } = await indexes();

  const phrases = parsed.items.flatMap((it) => it.search.slice(0, 3));
  const vectors = phrases.length ? await embed(phrases) : [];
  let v = 0;
  const cands: Candidates[] = parsed.items.map((it) => {
    const own = it.search.slice(0, 3).map(() => vectors[v++]);
    return {
      osm: dedupe(own.flatMap((q) => search(osm, q, PARAMS.presetTopK.value))).slice(0, PARAMS.presetTopK.value),
      google: dedupe(own.flatMap((q) => search(google, q, 5))).slice(0, 5),
    };
  });

  // Ask the LLM only for items whose candidates are not clear-cut.
  const chosen = parsed.items.map((it, i) => {
    if (it.search.length !== 1) return null;
    const o = clearWinner(cands[i].osm, PARAMS.presetMinScore.value);
    const g = exactGoogle(cands[i].google);
    const noGoogle = (cands[i].google[0]?.score ?? 0) < PARAMS.googleTypeMinScore.value;
    if (o && (g || noGoogle) && !it.details) return { osm: [o.entry.id], google: g ? [g.entry.id] : [] };
    return null;
  });
  const byShortcut = chosen.map((c) => c !== null);
  const unclear = chosen.map((c, i) => (c ? -1 : i)).filter((i) => i >= 0);
  if (unclear.length) {
    const picks = await pickKinds(
      unclear.map((i) => parsed.items[i]),
      unclear.map((i) => cands[i]),
    );
    unclear.forEach((itemIndex, k) => {
      const p = picks.find((x) => x.item === k);
      const osmIds = new Set(cands[itemIndex].osm.map((m) => m.entry.id));
      const gIds = new Set(cands[itemIndex].google.map((m) => m.entry.id));
      chosen[itemIndex] = {
        osm: (p?.osm ?? []).filter((id) => osmIds.has(id)).slice(0, 3),
        google: (p?.google ?? []).filter((id) => gIds.has(id)).slice(0, 2),
      };
    });
  }

  const notices: string[] = [];
  const items: Item[] = parsed.items.map((it, i) => {
    const pick = chosen[i] ?? { osm: [], google: [] };
    const osmKinds: OsmKind[] = pick.osm.map((id) => {
      const e = osm.entries.find((x) => x.id === id)!;
      return { presetId: e.id, name: e.name, tags: e.tags };
    });
    if (osmKinds.length === 0 && pick.google.length === 0) {
      notices.push(`Could not find a kind of place on the map for "${it.phrase}".`);
    }
    const count = Math.min(PARAMS.maxCountPerItem.value, Math.max(1, it.count ?? 1));
    const stated = it.stay_minutes != null && it.stay_minutes > 0;
    return {
      id: `i${i + 1}`,
      phrase: it.phrase,
      label: it.label,
      search: it.search.slice(0, 3),
      details: it.details,
      osm: osmKinds,
      googleTypes: pick.google,
      required: it.required,
      order: it.order,
      count,
      pace: it.pace,
      stayMinutes: stated ? it.stay_minutes! : defaultStay(it.typical_visit, it.pace),
      stayFixed: stated || it.pace !== "normal",
      visit: it.typical_visit,
    };
  });

  const street: StreetPreference[] = [];
  for (const s of parsed.street) {
    const prop = streetProperty(s.property);
    if (!prop || street.some((x) => x.property === s.property)) continue;
    street.push({ property: prop.id, label: prop.label, mode: s.mode });
  }
  for (const u of parsed.unsupported) notices.push(`Street wish not supported yet: ${u}.`);

  const kindChoices: KindChoice[] = items.map((it, i) => ({
    itemId: it.id,
    by: byShortcut[i] ? "shortcut" : "llm",
    options: cands[i].osm.map((m) => ({ presetId: m.entry.id, tags: m.entry.tags })),
  }));
  return { items, street, notices, unsupported: [...parsed.unsupported], kindChoices };
}
