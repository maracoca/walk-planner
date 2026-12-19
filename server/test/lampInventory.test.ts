import { test } from "node:test";
import assert from "node:assert/strict";
import { insideArea, type Area } from "../src/data/areaBoundary.js";
import { lampKind, parseLamps, splitCsvLine } from "../src/data/lampInventory.js";

test("lamps count by their lighting hours", () => {
  assert.equal(lampKind("HORAIRE EP"), "night");
  assert.equal(lampKind("24/24 (OU CIRC/NUIT/1/1BIS)"), "night");
  assert.equal(lampKind("REGIME PERMANENT"), "night");
  assert.equal(lampKind("HORAIRE SQUARE"), "parkHours");
  assert.equal(lampKind("HORAIRE SQUARE 1 + JOUR"), "parkHours");
  assert.equal(lampKind("BUTTES CHAUMONT"), "parkHours");
  // Daytime tunnel lights, lights on demand and lamps with no hours say nothing about night.
  assert.equal(lampKind("JOUR OU (CIRC2)"), null);
  assert.equal(lampKind("PLEIN SOLEIL (CIRC3)"), null);
  assert.equal(lampKind("HORAIRE A LA DEMANDE"), null);
  assert.equal(lampKind(""), null);
});

test("the lamp list is read with its byte-order mark, quotes and tunnels", () => {
  assert.deepEqual(splitCsvLine('a;"b;c";"d ""e"""'), ["a", "b;c", 'd "e"']);
  const text = "﻿x_wgs84;y_wgs84;voie_categorie;lib_regime\r\n" +
    "2.30;48.85;VOIES PUBLIQUES;HORAIRE EP\r\n" +
    "2.31;48.86;SOUTERRAINS;24/24 (OU CIRC/NUIT/1/1BIS)\r\n" +
    "2.32;48.87;SOUTERRAINS;JOUR OU (CIRC2)\r\n" +
    "9.00;48.85;VOIES PUBLIQUES;HORAIRE EP\r\n";
  const r = parseLamps(text, { south: 48.8, west: 2.2, north: 48.9, east: 2.5 });
  assert.equal(r.rows, 4);
  assert.equal(r.skipped, 2); // daytime tunnel light, and a lamp outside the area
  assert.deepEqual(r.lamps, [
    { lat: 48.85, lng: 2.3, kind: "night", tunnel: false },
    { lat: 48.86, lng: 2.31, kind: "night", tunnel: true },
  ]);
});

test("a point is inside an area made of separate boundary ways", () => {
  // A 2 x 2 square drawn as two ways that only close together, with a 1 x 1 hole.
  const area: Area = {
    relationId: 1, name: "test",
    lines: [
      [[0, 0], [0, 2], [2, 2]],
      [[2, 2], [2, 0], [0, 0]],
      [[0.5, 0.5], [0.5, 1.5], [1.5, 1.5], [1.5, 0.5], [0.5, 0.5]],
    ],
  };
  assert.equal(insideArea(area, 0.2, 0.2), true);
  assert.equal(insideArea(area, 1, 1), false); // in the hole
  assert.equal(insideArea(area, 3, 1), false);
});

test("the Nantes lamp list is read from its single position column", () => {
  const text = "﻿geo_point_2d;statut;secteur;commune\r\n" +
    "47.2, -1.6;Public;Opérateur public;NANTES\r\n" +
    "47.21, -1.55;Privé;CITELUM;NANTES\r\n" +
    "46.0, -1.6;Public;Opérateur public;ELSEWHERE\r\n";
  const r = parseLamps(text, { south: 47.1, west: -1.7, north: 47.3, east: -1.4 }, "nantes");
  assert.equal(r.rows, 3);
  assert.equal(r.skipped, 1);
  assert.deepEqual(r.lamps, [
    { lat: 47.2, lng: -1.6, kind: "night", tunnel: false },
    { lat: 47.21, lng: -1.55, kind: "night", tunnel: false },
  ]);
});
