import { test } from "node:test";
import assert from "node:assert/strict";
import { parseOsmHours, utcOffsetMinutes } from "../src/places/osmHours.js";
import { openFor } from "../src/places/google.js";

// Monday 2026-12-14 at 00:00 in Cluj (UTC+2) = Sunday 22:00 UTC.
const MONDAY = Date.parse("2026-12-14T00:00:00+02:00");
const at = (value: string, dayOffset: number, hhmm: string, stay = 10) => {
  const periods = parseOsmHours(value);
  if (!periods) return null;
  const [h, m] = hhmm.split(":").map(Number);
  return openFor({ periods, utcOffsetMinutes: 120 }, MONDAY, dayOffset * 1440 + h * 60 + m, stay);
};

test("common forms", () => {
  assert.equal(at("Mo-Fr 09:00-18:00", 0, "10:00"), true);
  assert.equal(at("Mo-Fr 09:00-18:00", 0, "08:00"), false);
  assert.equal(at("Mo-Fr 09:00-18:00", 5, "10:00"), false, "Saturday");
  assert.equal(at("Mo-Fr 09:00-18:00", 0, "17:55", 10), false, "the stay must end before closing");
  assert.equal(at("Mo-Sa 07:00-22:00; Su 08:00-22:00", 6, "07:30"), false);
  assert.equal(at("Mo-Sa 07:00-22:00; Su 08:00-22:00", 6, "08:30"), true);
  assert.equal(at("24/7", 3, "03:00"), true);
  assert.equal(at("10:00-22:00", 2, "21:00"), true);
});

test("later rules replace earlier ones; off and holidays", () => {
  assert.equal(at("Mo-Su 10:00-18:00; Sa,Su off", 5, "12:00"), false);
  assert.equal(at("Mo-Fr 09:00-17:00; PH off", 0, "10:00"), true);
  assert.equal(at("Mo-Fr 10:00-14:00; Sa-Su off", 6, "12:00"), false);
});

test("lunch breaks, commas between rules, spaces, past midnight", () => {
  assert.equal(at("Mo-Fr 09:00-13:00, 13:30-17:00; Sa-Su off", 0, "13:10"), false);
  assert.equal(at("Mo-Fr 09:00-13:00, 13:30-17:00; Sa-Su off", 0, "14:00"), true);
  assert.equal(at("Mo-Fr 08:00-20:00, Sa 08:00-14:00", 5, "13:00"), true);
  assert.equal(at("Mo,We 10:00-12:00", 2, "11:00"), true);
  assert.equal(at("Mo,We 10:00-12:00", 1, "11:00"), false);
  assert.equal(at("Mo-Fr 07:00 - 15:30", 0, "15:00"), true);
  assert.equal(at("Mo-We 08:00-01:00, Th,Fr 08:00-02:00, Sa 12:00-02:00, Su 12:00-01:00", 4, "23:30", 60), true, "Friday night past midnight");
  assert.equal(at("Su-Th 09:00-23:00, Fr-Sa 09:00-24:00", 6, "09:30"), true, "Sunday");
});

test("forms not read give unknown", () => {
  for (const v of ['"by appointment"', "Mo-Fr 10:00-14:00 || \"on appointment\"", "Mo-Fr 10:00+", "Jan-Mar Mo-Fr 10:00-12:00", "off"]) {
    assert.equal(parseOsmHours(v), null, v);
  }
  assert.equal(parseOsmHours(undefined), null);
});

test("time zone offsets", () => {
  assert.equal(utcOffsetMinutes("Europe/Bucharest", MONDAY), 120);
  assert.equal(utcOffsetMinutes("Europe/Bucharest", Date.parse("2026-07-01T12:00:00Z")), 180);
  assert.equal(utcOffsetMinutes("Europe/Berlin", MONDAY), 60);
});
