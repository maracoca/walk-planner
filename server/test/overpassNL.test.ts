import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { singleKindTag, unzip } from "../src/eval/runOverpassNL.js";

test("only queries for one kind of place are used", () => {
  const q = (body: string) => `[out:json][timeout:25];(${body});out;>;out skel qt;`;
  assert.equal(singleKindTag(q('node["amenity"="toilets"]({{bbox}});way["amenity"="toilets"]({{bbox}});')), "amenity=toilets");
  assert.equal(singleKindTag(`[out:json];{{geocodeArea:"stuttgart"}}->.searchArea;(node["tourism"="museum"](area.searchArea););out;`), "tourism=museum");
  // Two kinds, another tag, a name, a pattern, a distance, a key that is not a kind of place.
  assert.equal(singleKindTag(q('node["amenity"="school"];node["amenity"="kindergarten"];')), null);
  assert.equal(singleKindTag(q('nwr["amenity"="hospital"]["healthcare:speciality"~"intensive"];')), null);
  assert.equal(singleKindTag(q('node["name"="Planegg"]["railway"="station"];')), null);
  assert.equal(singleKindTag(q('node["amenity"~"cafe|bar"];')), null);
  assert.equal(singleKindTag(q('node["amenity"="cafe"](around:500,52.5,13.4);')), null);
  assert.equal(singleKindTag(q('way["railway"="abandoned"];')), null);
});

test("unzip reads stored and deflated entries", () => {
  const entry = (name: string, data: Buffer, method: 0 | 8, offset: number) => {
    const body = method === 8 ? deflateRawSync(data) : data;
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    return { local: Buffer.concat([local, n, body]), central: Buffer.concat([central, n]) };
  };
  const a = entry("d/a.nl", Buffer.from("hello\nworld"), 8, 0);
  const b = entry("d/b.nl", Buffer.from("plain"), 0, a.local.length);
  const cd = Buffer.concat([a.central, b.central]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(2, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(a.local.length + b.local.length, 16);
  const files = unzip(Buffer.concat([a.local, b.local, cd, end]));
  assert.equal(files.get("d/a.nl")?.toString(), "hello\nworld");
  assert.equal(files.get("d/b.nl")?.toString(), "plain");
});
