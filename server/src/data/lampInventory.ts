/**
 * A city's own list of public street lamps (open data), used by the street-table export to check and add to OSM's
 * `lit` answers (docs/experiments.md, E53). Two formats:
 *   - "paris": "Eclairage public" (Ville de Paris), one row per lamp, from the maintenance database of the city's
 *     lighting contractor, ODbL; columns x_wgs84, y_wgs84, voie_categorie, lib_regime (below).
 *   - "nantes": "Luminaires d'éclairage public de Nantes Métropole", one row per fixture, Licence Ouverte 2.0
 *     (E60); a column geo_point_2d ("lat, lng"). It has no lighting hours or tunnel marks, so every fixture counts
 *     as lit every night and none as a tunnel lamp; public, communal and private fixtures all count (a lamp lights the
 *     way whoever owns it).
 *
 * Paris lamps are sorted by its lighting hours (`lib_regime`) and place (`voie_categorie`):
 *   - night:     lit every night ("HORAIRE EP" = the public-lighting hours, dusk to dawn; "24/24"; "REGIME PERMANENT")
 *   - parkHours: lit only while a park or square is open ("HORAIRE SQUARE…", "BUTTES CHAUMONT")
 *   - not used:  daytime extra lights in tunnels ("JOUR", "PLEIN SOLEIL"), lights switched on demand, decorative
 *                lighting and lamps with no hours, since none of them says the street is lit at night.
 * Lamps in tunnels and underpasses (SOUTERRAINS) are kept apart: they light the tunnel, not the street above it.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { BBox } from "./cityTypes.js";

export type LampKind = "night" | "parkHours";
export interface Lamp { lat: number; lng: number; kind: LampKind; tunnel: boolean }

/** How a lamp's lighting hours count; null = not evidence that the street is lit at night. */
export function lampKind(regime: string): LampKind | null {
  const r = regime.trim().toUpperCase();
  if (r === "HORAIRE EP" || r.startsWith("24/24") || r === "REGIME PERMANENT") return "night";
  if (r.startsWith("HORAIRE SQUARE") || r === "BUTTES CHAUMONT") return "parkHours";
  return null;
}

/** Splits one line of the city's CSV (";"-separated, fields may be quoted). */
export function splitCsvLine(line: string, sep = ";"): string[] {
  const out: string[] = [];
  let cur = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

export type LampFormat = "paris" | "nantes";

/** Lamps inside bbox that count (see lampKind), from the CSV text. */
export function parseLamps(text: string, bbox: BBox, format: LampFormat = "paris"): { lamps: Lamp[]; rows: number; skipped: number } {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim() !== "");
  const head = splitCsvLine(lines[0]);
  const col = (name: string) => {
    const i = head.indexOf(name);
    if (i < 0) throw new Error(`Lamp list has no column "${name}" (columns: ${head.join(", ")})`);
    return i;
  };
  const lamps: Lamp[] = [];
  let skipped = 0;
  const inside = (lat: number, lng: number) =>
    Number.isFinite(lat) && Number.isFinite(lng) && lat >= bbox.south && lat <= bbox.north && lng >= bbox.west && lng <= bbox.east;
  if (format === "nantes") {
    const cp = col("geo_point_2d");
    for (const line of lines.slice(1)) {
      const [lat, lng] = (splitCsvLine(line)[cp] ?? "").split(",").map((v) => Number(v.trim()));
      if (inside(lat, lng)) lamps.push({ lat, lng, kind: "night", tunnel: false });
      else skipped++;
    }
    return { lamps, rows: lines.length - 1, skipped };
  }
  const [cx, cy, cCat, cReg] = [col("x_wgs84"), col("y_wgs84"), col("voie_categorie"), col("lib_regime")];
  for (const line of lines.slice(1)) {
    const f = splitCsvLine(line);
    const lng = Number(f[cx]), lat = Number(f[cy]);
    const kind = lampKind(f[cReg] ?? "");
    if (!kind || !inside(lat, lng)) {
      skipped++;
      continue;
    }
    lamps.push({ lat, lng, kind, tunnel: (f[cCat] ?? "").trim().toUpperCase() === "SOUTERRAINS" });
  }
  return { lamps, rows: lines.length - 1, skipped };
}

/** The city's lamp list, downloaded once into rawDir (not in git). */
export async function loadLamps(cityId: string, url: string, bbox: BBox, rawDir: string, format: LampFormat = "paris") {
  const file = path.join(rawDir, `${cityId}-lamps.csv`);
  if (!existsSync(file)) {
    await mkdir(rawDir, { recursive: true });
    console.log(`Downloading the lamp list ${url} ...`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Lamp list download failed: HTTP ${res.status}`);
    // Written beside the target and renamed, so a broken download is never mistaken for the list.
    await writeFile(`${file}.part`, await res.text());
    await rename(`${file}.part`, file);
  }
  return { file, ...parseLamps(await readFile(file, "utf8"), bbox, format) };
}
