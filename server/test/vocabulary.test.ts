import { test } from "node:test";
import assert from "node:assert/strict";
import { search, type VocabEntry } from "../src/understand/vocabulary.js";

const entry = (id: string, words: string[]): VocabEntry => ({ id, name: words[0], words, tags: {} });
const unit = (x: number, y: number) => {
  const n = Math.hypot(x, y);
  return Float32Array.from([x / n, y / n]);
};

test("an entry scores as its closest word, not as all its words together", () => {
  // Shop has the exact word ("store"); Warehouse is near it but not equal.
  const entries = [entry("building/warehouse", ["Warehouse"]), entry("shop", ["Shop", "retailer", "store"])];
  const index = { entries, vectors: [unit(1, 0.6), unit(0, 1), unit(0.3, 1), unit(1, 0)], owner: [0, 1, 1, 1] };
  const [first, second] = search(index, unit(1, 0), 2);
  assert.equal(first.entry.id, "shop");
  assert.ok(Math.abs(first.score - 1) < 1e-6);
  assert.equal(second.entry.id, "building/warehouse");
});
