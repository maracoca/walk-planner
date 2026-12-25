import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { StreetAnswer, UploadResult } from '../src/api/types.ts';
import { AnswerQueue } from '../src/osm/answerQueue.ts';

const answer = (wayId: number): StreetAnswer => ({ wayId, property: 'lit', value: 'yes', answeredAt: '2026-12-25T18:00:00Z' });

/** A phone whose storage outlives the app, and a server that can be out of reach. */
function phone() {
  const disk: { value: string | null } = { value: null };
  const server = { online: false, got: [] as number[][] };
  const open = () =>
    new AnswerQueue(
      {
        read: async () => disk.value,
        write: async (v) => {
          disk.value = v;
        },
      },
      async (_token, answers): Promise<UploadResult> => {
        await new Promise((r) => setTimeout(r, 1));
        if (!server.online) throw new Error('Cannot reach the server');
        server.got.push(answers.map((a) => a.wayId));
        return { mode: 'dry-run', server: '', changesetId: null, applied: answers, appOnly: [], skipped: [] };
      },
    );
  return { disk, server, open };
}

test('answers survive a failed send and the app being closed', async () => {
  const p = phone();
  const walk = p.open();
  await walk.add(answer(1));
  await walk.add(answer(2));
  await assert.rejects(walk.send('t'), /Cannot reach/);

  const home = p.open();
  assert.equal(await home.load(), 2);
  p.server.online = true;
  assert.equal((await home.send('t'))?.applied.length, 2);
  assert.deepEqual(p.server.got, [[1, 2]]);
  assert.equal(p.disk.value, null);
  assert.equal(await home.send('t'), null);
});

test('two sends at once are one request', async () => {
  const p = phone();
  p.server.online = true;
  const q = p.open();
  await q.add(answer(1));
  await Promise.all([q.send('t'), q.send('t')]);
  assert.deepEqual(p.server.got, [[1]]);
});

test('an answer given while others are being sent is kept for the next time', async () => {
  const p = phone();
  p.server.online = true;
  const q = p.open();
  await q.add(answer(1));
  const sending = q.send('t');
  await q.add(answer(2));
  await sending;
  assert.equal(await p.open().load(), 1);
  await q.send('t');
  assert.deepEqual(p.server.got, [[1], [2]]);
});

test('damaged or unreadable storage does not stop new answers', async () => {
  const p = phone();
  p.disk.value = '{broken';
  const q = p.open();
  await q.add(answer(1));
  assert.equal(await p.open().load(), 1);
  const noDisk = new AnswerQueue({ read: () => Promise.reject(new Error('x')), write: () => Promise.reject(new Error('x')) }, async () => assert.fail());
  await noDisk.add(answer(3));
  assert.equal(await noDisk.load(), 1);
});
