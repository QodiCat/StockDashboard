import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectSimple, fetchSimpleLimits, SIMPLE_MODULES } from '../scripts/fetch-simple-dashboard.mjs';
import { createUpdateManager } from '../scripts/update-dashboard.mjs';
import { mergeSimpleSnapshot } from '../frontend/dist/assets/simple-model.mjs';

const baseline = () => readFile('frontend/dist/data/dashboard.json', 'utf8').then(JSON.parse);
const modules = () => SIMPLE_MODULES.map(([key, name]) => ({ key, name, status: 'pending' }));
const now = new Date('2026-12-01T10:00:00+08:00');

test('simple collection runs only four independent card sources and keeps dates on partial failures', async () => {
  const full = await baseline(), before = JSON.stringify(full), states = modules(), calls = [];
  const previous = { baseBuiltAt: full.builtAt, limits: { board: { ...full.sentiment.board, date: '2026-11-30' }, ladder: full.sentiment.details.ladder } };
  const patch = await collectSimple({ baseline: full, previous, modules: states, now, sources: {
    boards: async (type, options) => {
      calls.push([type, options]);
      return { type, period: 'today', total: 1, pages: [{ fetchedAt: now.toISOString() }], rows: [
        { f12: 'BK1', f14: '测试行业', f62: 100, f124: now.getTime() / 1000 },
      ] };
    },
    limits: async date => { calls.push(['limits', date]); throw new Error('源站暂不可用'); },
    breadth: async date => { calls.push(['breadth', date]); return { total: 1, rows: [{ SECUCODE: '000001.SZ', NEW_PRICE: 10, CHANGE_RATE: 2, DEAL_AMOUNT: 100 }] }; },
    high: async (kind, date) => { calls.push([kind, date]); return { date, rows: [] }; },
  } });
  assert.deepEqual(calls, [['industry', { period: 'today' }], ['limits', '2026-12-01'], ['breadth', '2026-12-01'], ['cxg', '2026-12-01']]);
  assert.deepEqual(states.map(m => m.status), ['succeeded', 'failed', 'succeeded', 'succeeded']);
  assert.deepEqual(patch.limits, previous.limits);
  const merged = mergeSimpleSnapshot(full, patch);
  assert.equal(merged.sentiment.board.date, '2026-11-30');
  assert.equal(merged.sentiment.breadth.date, '2026-12-01');
  assert.equal(merged.sentiment.breadth.up, 1);
  assert.deepEqual(merged.sentiment.details.high, []);
  assert.deepEqual(merged.etfFlow, full.etfFlow);
  assert.deepEqual(merged.marginOverview, full.marginOverview);
  assert.equal(JSON.stringify(full), before);
  assert.equal(mergeSimpleSnapshot({ ...full, builtAt: 'new-full-snapshot' }, patch).boards.industry.today, full.boards.industry.today, 'Full refresh invalidates old simple overlays');
});

test('all simple sources failing rejects without replacing an existing patch', async () => {
  const full = await baseline(), previous = { baseBuiltAt: full.builtAt, builtAt: 'old' }, states = modules();
  const fail = async () => { throw new Error('offline'); };
  await assert.rejects(collectSimple({ baseline: full, previous, modules: states, now,
    sources: { boards: fail, limits: fail, breadth: fail, high: fail } }), /均未更新/);
  assert.ok(states.every(m => m.status === 'failed'));
  assert.equal(previous.builtAt, 'old');
});

test('simple limits validate pool totals and continuous ladder, including an empty market', async () => {
  const pool = async kind => ({ total: 0, rows: [], metadata: { limit_up_count: { today: { num: 0, open_num: 0, rate: 0 } }, limit_down_count: { today: { num: 0 } } } });
  const result = await fetchSimpleLimits('2026-12-01', { pool, get: async () => ({ status_code: 0, data: [] }) });
  assert.equal(result.board.limitUp, 0);
  assert.equal(result.board.breakRatePercent, null);
  await assert.rejects(fetchSimpleLimits('2026-12-01', { pool, get: async () => ({ status_code: 0, data: [{ height: 3, number: 1, code_list: [{ code: '000001', continue_num: 3 }] }] }) }), /不一致/);
});

test('simple mode shares the full task lock, skips full collectors and publishes only its compact snapshot', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dashboard-simple-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dest = join(root, 'frontend/dist/data');
  await mkdir(dest, { recursive: true });
  const full = await baseline(), raw = JSON.stringify(full);
  await writeFile(join(dest, 'dashboard.json'), raw);
  const manager = createUpdateManager({ root, run: () => assert.fail('Automatic simple collection must never launch full scripts'),
    simpleCollect: async ({ baseline, modules: states }) => {
      assert.equal(baseline.builtAt, full.builtAt);
      for (const state of states) state.status = 'succeeded';
      return { baseBuiltAt: full.builtAt, builtAt: now.toISOString() };
    },
  });
  const first = manager.start('simple'), duplicate = manager.start('full');
  assert.equal(first.task.mode, 'simple');
  assert.equal(duplicate.started, false);
  assert.equal(duplicate.task.id, first.task.id);
  await manager.wait();
  assert.equal(manager.status().status, 'succeeded');
  assert.equal(await readFile(join(dest, 'dashboard.json'), 'utf8'), raw);
  assert.equal(JSON.parse(await readFile(join(dest, 'simple-dashboard.json'), 'utf8')).baseBuiltAt, full.builtAt);
});
