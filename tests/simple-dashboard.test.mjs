import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { simpleSummary, inCollectionWindow, collectionIntervalMs } from '../frontend/dist/assets/simple-model.mjs';

test('simple rankings use computed cash flows and require every one of five days to be positive', async () => {
  const data = JSON.parse(await readFile('frontend/dist/data/dashboard.json', 'utf8'));
  const createFlow = (code, days) => ({ code, name: code, periods: { 1: { amount: days[0] } }, daily: days.map(amount => ({ amount })) });
  data.etfFlow = { rows: [createFlow('A', [2, 3, 4, 5, 6]), createFlow('B', [10, 10, null, 10, 10]), createFlow('C', [8, 2, 0, 4, 1]), createFlow('D', [-1, 10, 10, 10, 10])] };
  const before = JSON.stringify(data);
  const model = simpleSummary(data);
  assert.deepEqual(model.leaders.map(r => r.code), ['B', 'C', 'A']);
  assert.deepEqual(model.continuous.map(r => [r.code, r.amount]), [['A', 20]]);
  assert.equal(model.distribution.reduce((sum, r) => sum + r.count, 0), data.sentiment.board.limitUp);
  assert.ok(model.ladder.every(r => r.height >= 3));
  assert.equal(JSON.stringify(data), before, 'Original snapshot stays unchanged');
});
test('simple page handles unavailable ETF estimates and empty sentiment lists', async () => {
  const data = JSON.parse(await readFile('frontend/dist/data/dashboard.json', 'utf8'));
  data.etfFlow = null;
  data.sentiment.details.ladder = [];
  data.sentiment.details.high = [];
  data.sentiment.board.limitUp = 0;
  const model = simpleSummary(data);
  assert.deepEqual(model.leaders, []); assert.deepEqual(model.continuous, []);
  assert.deepEqual(model.ladder, []); assert.deepEqual(model.highs, []);
});
test('automatic collection follows the four Shanghai weekday intervals at every boundary', () => {
  const cases = [
    ['09:29:59', null], ['09:30:00', 30_000], ['09:59:59', 30_000],
    ['10:00:00', 60_000], ['10:59:59', 60_000], ['11:00:00', null],
    ['11:29:59', null], ['12:59:59', null], ['13:00:00', 60_000],
    ['14:14:59', 60_000], ['14:15:00', 30_000], ['14:59:59', 30_000], ['15:00:00', null],
  ];
  for (const [time, expected] of cases) {
    const now = new Date(`2026-11-30T${time}+08:00`);
    assert.equal(collectionIntervalMs(now), expected, time);
    assert.equal(inCollectionWindow(now), expected !== null, time);
  }
  for (const day of ['2026-11-28', '2026-11-29']) for (const [time] of cases) {
    assert.equal(collectionIntervalMs(new Date(`${day}T${time}+08:00`)), null, `${day} ${time}`);
  }
});
