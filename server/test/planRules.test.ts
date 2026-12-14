import { test } from "node:test";
import assert from "node:assert/strict";
import { checkPlan, type RuleItem, type RulePlan } from "../src/eval/planRules.js";

const items: RuleItem[] = [
  { id: "i1", label: "Haircut", required: true, order: 1, count: 1 },
  { id: "i2", label: "Groceries", required: true, order: 2, count: 1 },
  { id: "i3", label: "Pub", required: false, order: null, count: 1 },
];
const stop = (itemId: string, arriveMinute: number, openWholeStay: boolean | null = true) => ({ itemId, name: itemId, arriveMinute, stayMinutes: 10, openWholeStay });
const plan = (over: Partial<RulePlan> = {}): RulePlan => ({
  stops: [stop("i1", 5), stop("i2", 30)],
  totals: { walkMinutes: 40, stayMinutes: 20, budgetMinutes: 90 },
  coverage: [{ property: "no_steps", badPercent: 0 }],
  skipped: [],
  streetRelaxed: [],
  ...over,
});
const rules = (p: RulePlan, street: Array<{ property: string; mode: "prefer" | "require" }> = []) => checkPlan(items, street, p).map((v) => v.rule);

test("a good plan keeps every rule", () => {
  assert.deepEqual(rules(plan()), []);
});

test("a closed stop, an overrun and a wrong order are found", () => {
  assert.deepEqual(rules(plan({ stops: [stop("i1", 5, false), stop("i2", 30)] })), ["open"]);
  assert.deepEqual(rules(plan({ stops: [stop("i1", 5, null), stop("i2", 30)] })), [], "unknown hours are not a violation");
  assert.deepEqual(rules(plan({ totals: { walkMinutes: 80, stayMinutes: 20, budgetMinutes: 90 } })), ["time"]);
  assert.deepEqual(rules(plan({ stops: [stop("i2", 5), stop("i1", 30)] })), ["order"]);
});

test("a missing required stop must be explained", () => {
  assert.deepEqual(rules(plan({ stops: [stop("i1", 5)] })), ["required"]);
  assert.deepEqual(rules(plan({ stops: [stop("i1", 5)], skipped: [{ itemId: "i2", reason: "closed" }] })), []);
});

test("a required street property must hold unless it was loosened", () => {
  const req = [{ property: "no_steps", mode: "require" as const }];
  const steps = plan({ coverage: [{ property: "no_steps", badPercent: 12 }] });
  assert.deepEqual(rules(steps, req), ["streets"]);
  assert.deepEqual(rules({ ...steps, streetRelaxed: ["no_steps"] }, req), []);
  assert.deepEqual(rules(steps, [{ property: "no_steps", mode: "prefer" }]), []);
});

test("optional stops may not add more than their allowed minutes to the walk (E40)", () => {
  const d = (walkMinutes: number) => ({ walkMinutes, withoutOptionalMinutes: 30, optionalStops: 1, allowedPerStopMinutes: 5 });
  assert.deepEqual(rules(plan({ optionalDetour: d(35) })), []);
  assert.deepEqual(rules(plan({ optionalDetour: d(57) })), ["detour"]);
});
