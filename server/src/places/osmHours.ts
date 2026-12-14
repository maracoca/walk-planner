/**
 * OSM's opening_hours tag, read into the same weekly periods Google gives (so one check, openFor, serves both).
 *
 * Only the common forms are read: "24/7"; rules separated by ";" (or by "," before a new day list), each
 * "<days> <times>" or "<days> off"; days like Mo-Fr, Sa,Su, Su-Th; times like 09:00-13:00,14:00-18:00, also past
 * midnight (18:00-02:00). A later rule replaces earlier ones for its days, as in OSM. Public-holiday rules (PH) are
 * skipped (holidays are not known here). Anything else (comments, "by appointment", "||", open ends "+", months,
 * week numbers) gives null: hours unknown, as when there is no tag. In Cluj 92.5 % of the values use the simple form.
 * Spec: https://wiki.openstreetmap.org/wiki/Key:opening_hours/specification
 */
import type { OpeningPeriod } from "./google.js";

/** Weekly opening periods and the place's offset from UTC, the two things openFor needs. */
export interface OpeningHours {
  periods: OpeningPeriod[] | null;
  utcOffsetMinutes: number | null;
}

const DAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const DAY = "(?:Mo|Tu|We|Th|Fr|Sa|Su|PH)";
const DAY_LIST = `${DAY}(?:-${DAY})?(?:,${DAY}(?:-${DAY})?)*`;
const TIME = "\\d{1,2}:\\d\\d-\\d{1,2}:\\d\\d";
const RULE = new RegExp(`^(?:(${DAY_LIST}) )?(${TIME}(?:,${TIME})*|off|closed)$`);

/** Monday-based day numbers (0 = Mo) named by a day list; PH is left out. */
function daysOf(list: string): number[] {
  const out = new Set<number>();
  for (const part of list.split(",")) {
    const [a, b] = part.split("-");
    if (a === "PH" || b === "PH") continue;
    const from = DAYS.indexOf(a);
    const to = b ? DAYS.indexOf(b) : from;
    for (let d = from; ; d = (d + 1) % 7) {
      out.add(d);
      if (d === to) break;
    }
  }
  return [...out];
}

/** Splits into rules: at ";", and at "," when a new day list starts after a rule that already has its times. */
function rules(value: string): string[] {
  const out: string[] = [];
  for (const chunk of value.split(";")) {
    let current = "";
    for (const piece of chunk.split(",")) {
      const startsWithDay = new RegExp(`^${DAY}\\b`).test(piece);
      if (current && startsWithDay && /\d:\d\d|off|closed/.test(current)) {
        out.push(current);
        current = piece;
      } else current = current ? `${current},${piece}` : piece;
    }
    if (current.trim()) out.push(current);
  }
  return out.map((r) => r.trim()).filter(Boolean);
}

export function parseOsmHours(value: string | undefined): OpeningPeriod[] | null {
  if (!value) return null;
  const v = value.trim().replace(/\s*-\s*/g, "-").replace(/\s*,\s*/g, ",").replace(/\s+/g, " ");
  if (v === "24/7") return [{ open: { day: 0, hour: 0, minute: 0 } }];
  if (/["|+]/.test(v)) return null;

  // Minutes from the day's start, per Monday-based day; a later rule replaces the day.
  const week: Array<Array<[number, number]>> = Array.from({ length: 7 }, () => []);
  for (const rule of rules(v)) {
    const m = RULE.exec(rule);
    if (!m) return null;
    const days = m[1] ? daysOf(m[1]) : [0, 1, 2, 3, 4, 5, 6];
    if (m[1] && days.length === 0) continue; // a holiday-only rule
    const spans: Array<[number, number]> = [];
    if (m[2] !== "off" && m[2] !== "closed") {
      for (const t of m[2].split(",")) {
        const [o, c] = t.split("-").map((x) => {
          const [h, min] = x.split(":").map(Number);
          return h * 60 + min;
        });
        if (o >= 24 * 60 || c > 48 * 60) return null;
        spans.push([o, c <= o ? c + 24 * 60 : c]);
      }
    }
    for (const d of days) week[d] = spans;
  }

  const periods: OpeningPeriod[] = [];
  week.forEach((spans, d) => {
    const day = (d + 1) % 7; // Google: 0 = Sunday
    for (const [o, c] of spans) {
      periods.push({
        open: { day, hour: Math.floor(o / 60), minute: o % 60 },
        close: { day: (day + Math.floor(c / 1440)) % 7, hour: Math.floor((c % 1440) / 60), minute: c % 60 },
      });
    }
  });
  // Closed every day is not something a place maps on purpose; treat it as unknown.
  return periods.length ? periods : null;
}

/** The time zone's offset from UTC at that moment, in minutes ("Europe/Bucharest" in winter: 120). */
export function utcOffsetMinutes(timeZone: string, ms: number): number {
  const name = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" })
    .formatToParts(new Date(ms))
    .find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  const m = /GMT([+-])(\d\d):(\d\d)/.exec(name);
  return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
}
