import { test } from 'node:test';
import assert from 'node:assert/strict';
import { meters, metersToLine } from '../src/osm/geo.ts';
import { RouteFollower, type Fix, type Route } from '../src/walk/follower.ts';

const rules = { offRouteMeters: 40, offRouteSeconds: 15, offRouteWalkedMeters: 20, gapSeconds: 45, reachedMeters: 35 };
/** Metres east and north of a corner in Cluj. */
const at = (x: number, y: number) => ({ lat: 46.77 + y / 111_320, lng: 23.6 + x / (111_320 * Math.cos((46.77 * Math.PI) / 180)) });
const line = (...pts: [number, number][]): [number, number][] => pts.map(([x, y]) => [at(x, y).lat, at(x, y).lng]);

/** Walks along points at 1.4 m/s, one position every 5 m, with GPS noise up to `noise` metres. Returns when it was off. */
function walk(f: RouteFollower, path: [number, number][], noise = 0, startTime = 0): { offAt: [number, number] | null; time: number; off: boolean } {
  let seed = 5, time = startTime, offAt: [number, number] | null = null, off = false;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let i = 0; i + 1 < path.length; i++) {
    const [ax, ay] = path[i], [bx, by] = path[i + 1];
    const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / 5));
    for (let k = 0; k <= n; k++) {
      const x = ax + ((bx - ax) * k) / n, y = ay + ((by - ay) * k) / n;
      time += 5 / 1.4 * 1000;
      off = f.update({ ...at(x + noise * rand(), y + noise * rand()), accuracy: 10, time });
      if (off && !offAt) offAt = [Math.round(x), Math.round(y)];
    }
  }
  return { offAt, time, off };
}

/** East for 400 m with a stop at 400, then north for 300 m. */
const route: Route = { legs: [line([0, 0], [400, 0]), line([400, 0], [400, 300])], stops: [at(400, 0)] };
const follow = (r: Route = route) => new RouteFollower(r, rules, { meters, metersToLine });

test('walking the route, with noisy GPS or on the other pavement, is never "off"', () => {
  assert.equal(walk(follow(), [[0, 0], [400, 0], [400, 300]], 15).offAt, null);
  assert.equal(walk(follow(), [[0, 18], [380, 18], [382, 300]], 10).offAt, null);
});

test('turning into another street is noticed within about 70 m', () => {
  const r = walk(follow(), [[0, 0], [200, 0], [200, 200]], 8);
  assert.ok(r.offAt, 'noticed');
  assert.ok(r.offAt[1] > 40 && r.offAt[1] <= 75, `at ${r.offAt[1]} m from the route`);
});

test('a parallel street 60 m away, as on the first real walk, is noticed', () => {
  const r = walk(follow(), [[0, 0], [100, 0], [100, 60], [400, 60]], 8);
  assert.ok(r.offAt);
  assert.ok(r.offAt[0] < 160);
});

test('coming back to the route ends it', () => {
  const f = follow();
  const away = walk(f, [[200, 0], [200, 120]]);
  assert.equal(away.off, true);
  assert.equal(walk(f, [[200, 120], [200, 0], [230, 0]], 0, away.time).off, false);
});

test('one bad position, vague positions, or standing still do not count', () => {
  const f = follow();
  const fix = (x: number, y: number, time: number, accuracy = 10): Fix => ({ ...at(x, y), accuracy, time });
  assert.equal(f.update(fix(100, 0, 0)), false);
  assert.equal(f.update(fix(100, 90, 5_000)), false, 'a jump');
  assert.equal(f.update(fix(105, 0, 30_000)), false);
  for (let t = 40; t < 200; t += 10) assert.equal(f.update(fix(150, 200 + t, t * 1000, 80)), false, 'vague');
  for (let t = 200; t < 400; t += 10) assert.equal(f.update(fix(150 + (t % 20) / 4, 60, t * 1000)), false, 'standing');
});

test('stops are reached on the way, walking around in one is fine, and legs already walked no longer count', () => {
  const f = follow();
  const r = walk(f, [[0, 0], [400, 0], [450, 30], [430, -40], [400, 0], [400, 150]]);
  assert.equal(r.offAt, null);
  assert.deepEqual([...f.reached], [0]);
  assert.deepEqual(f.remaining(), []);
  // Back along the first street, which is behind the user now.
  assert.ok(walk(f, [[400, 150], [400, 0], [200, 0]], 0, r.time).offAt);
});

test('after the end nothing is "off" any more, but passing the end with a stop still to come is not the end', () => {
  const f = follow();
  assert.equal(walk(f, [[0, 0], [400, 0], [400, 300], [600, 500]]).offAt, null);
  const loop = follow({ legs: [line([0, 0], [300, 0]), line([300, 0], [0, 0])], stops: [at(300, 0)] });
  assert.ok(walk(loop, [[0, 0], [0, 200]]).offAt);
});
