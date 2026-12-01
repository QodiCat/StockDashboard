import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createUpdateManager } from '../scripts/update-dashboard.mjs';
import { createDashboardServer } from '../scripts/serve-dashboard.mjs';
import { PERIODS } from '../scripts/fetch-eastmoney.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'dashboard-update-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'frontend/dist'), { recursive: true });
  await cp(resolve('frontend/dist/data'), join(root, 'frontend/dist/data'), { recursive: true });
  return root;
}
const data = (root, file) => readFile(join(root, 'frontend/dist/data', file), 'utf8');

test('deduplicates active jobs and retains both snapshots when all sources fail', async t => {
  const root = await fixture(t);
  const before = await Promise.all(['dashboard.json', 'latest.json'].map(file => data(root, file)));
  let calls = 0;
  const manager = createUpdateManager({ root, run: async () => { calls++; throw new Error('离线测试'); } });
  const first = manager.start(), second = manager.start();
  assert.equal(first.started, true); assert.equal(second.started, false);
  assert.equal(first.task.id, second.task.id);
  await manager.wait();
  assert.equal(calls, 4);
  assert.equal(manager.status().status, 'failed');
  assert.ok(manager.status().modules.every(m => m.status === 'failed'));
  assert.deepEqual(await Promise.all(['dashboard.json', 'latest.json'].map(file => data(root, file))), before);
  assert.equal(manager.start().started, true, 'Can retry a finished job');
  await manager.wait();
});

test('publishes successful margin data and retains failed modules and CSV files', async t => {
  const root = await fixture(t);
  const previous = JSON.parse(await data(root, 'dashboard.json'));
  const csvBefore = await data(root, 'downloads/board-industry.csv');
  const manager = createUpdateManager({ root, run: async (script, workspace, onLog) => {
    onLog('测试请求');
    if (script !== 'fetch-margin.mjs') throw new Error('模拟来源不可用');
    const snapshot = JSON.parse(await data(workspace, 'latest.json'));
    snapshot.fetchedAt = '2026-11-30T06:00:00.000Z';
    for (const market of Object.values(snapshot.markets)) market.rows[0].DIM_DATE = '2026-11-30 00:00:00';
    await writeFile(join(workspace, 'frontend/dist/data/latest.json'), JSON.stringify(snapshot));
  } });
  manager.start(); await manager.wait();
  assert.equal(manager.status().status, 'partial');
  const updated = JSON.parse(await data(root, 'dashboard.json'));
  assert.equal(updated.marginOverview.rows.all.DIM_DATE, '2026-11-30 00:00:00');
  assert.deepEqual(updated.boards, previous.boards);
  assert.deepEqual(updated.etf, previous.etf);
  assert.deepEqual(updated.sentiment, previous.sentiment);
  assert.equal(await data(root, 'downloads/board-industry.csv'), csvBefore);
  const margin = JSON.parse(await data(root, 'latest.json'));
  assert.equal(margin.fetchedAt, updated.marginOverview.fetchedAt);
});

test('validation failure after collection never publishes staged data', async t => {
  const root = await fixture(t);
  const before = await Promise.all(['dashboard.json', 'latest.json'].map(file => data(root, file)));
  const manager = createUpdateManager({ root, run: async (script, workspace) => {
    if (script !== 'fetch-margin.mjs') throw new Error('测试离线');
    await writeFile(join(workspace, 'frontend/dist/data/latest.json'), '{"markets":{}}');
  } });
  manager.start(); await manager.wait();
  assert.equal(manager.status().status, 'failed');
  assert.deepEqual(await Promise.all(['dashboard.json', 'latest.json'].map(file => data(root, file))), before);
});

test('successful collectors publish normalized snapshots even when derived metric collection fails', async t => {
  const root = await fixture(t);
  const baseline = JSON.parse(await data(root, 'dashboard.json'));
  const manager = createUpdateManager({ root, run: async (script, workspace) => {
    if (script === 'fetch-derived-metrics.mjs') throw new Error('模拟净值采集失败');
    const runDir = async folder => { const dir = join(workspace, 'data', folder, '2026-11-30-test'); await mkdir(dir, { recursive: true }); return dir; };
    const save = (dir, file, value) => writeFile(join(dir, file), JSON.stringify(value));
    const csv = (dir, file, existing) => cp(join(workspace, 'frontend/dist/data/downloads', existing), join(dir, file));
    if (script === 'fetch-eastmoney.mjs') {
      const dir = await runDir('eastmoney');
      for (const [type, periods] of Object.entries(baseline.boards)) for (const [period, group] of Object.entries(periods)) {
        const keys = Object.keys(PERIODS[period].fields);
        const rows = group.rows.map(row => ({ ...Object.fromEntries(keys.map((key, i) => [key, [row.code, row.name, row.changeRate, row.mainFlow, row.mainRatio, row.superLargeFlow, null, row.largeFlow, null, row.mediumFlow, null, row.smallFlow, null, row.leadingStock][i]])), f124: row.updatedAt }));
        const file = `${type}${period === 'today' ? '' : `-${period}`}`;
        await save(dir, `${file}.json`, { type, period, total: rows.length, rows, pages: [{ fetchedAt: '2026-11-30' }] });
        await csv(dir, `${file}.csv`, `board-${file}.csv`);
      }
    } else if (script === 'fetch-sse-etf.mjs') {
      const dir = await runDir('sse-etf');
      await save(dir, 'indicators.json', baseline.etf);
      for (const file of ['latest.csv', 'history.csv']) await csv(dir, file, `etf-${file}`);
    } else if (script === 'fetch-sentiment.mjs') {
      const dir = await runDir('sentiment'), s = baseline.sentiment;
      await save(dir, 'summary.json', s);
      await save(dir, 'raw.json', { pools: { limit_up_pool: { rows: s.details.limitUp }, lower_limit_pool: { rows: s.details.limitDown }, open_limit_pool: { rows: s.details.broken } }, ladder: { response: { data: s.details.ladder } }, high: { rows: s.details.high }, low: { rows: s.details.low } });
      for (const file of ['summary', 'limit_up_pool', 'lower_limit_pool', 'open_limit_pool', 'ladder', 'breadth', 'year_high', 'year_low']) await csv(dir, `${file}.csv`, `sentiment-${file}.csv`);
    }
    // The margin fixture already contains a complete four-market snapshot.
  } });
  manager.start(); await manager.wait();
  assert.equal(manager.status().status, 'partial', manager.status().message);
  assert.ok(manager.status().modules.slice(0, 4).every(module => module.status === 'succeeded' && module.message === '已更新'));
  assert.equal(manager.status().modules.at(-1).status, 'failed');
  const updated = JSON.parse(await data(root, 'dashboard.json'));
  assert.equal(updated.boards.industry.today.fetchedAt, '2026-11-30');
  assert.deepEqual(updated.etf.rows, baseline.etf.rows);
});

test('HTTP API starts once, exposes progress, rejects cross-site requests and serves local assets', async t => {
  let starts = 0, current = { status: 'idle', modules: [] }, requestedModes = [];
  const updates = {
    status: () => current,
    start: mode => {
      requestedModes.push(mode);
      if (current.status === 'running') return { started: false, task: current };
      starts++; current = { id: 'test-job', status: 'running', modules: [] };
      return { started: true, task: current };
    },
  };
  const server = createDashboardServer({ updates });
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  t.after(() => new Promise(resolveClose => { server.close(resolveClose); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = await fetch(`${base}/api/update/status`);
  assert.equal((await get.json()).status, 'idle');
  const options = { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: '{}' };
  assert.equal((await fetch(`${base}/api/update`, options)).status, 202);
  assert.equal((await fetch(`${base}/api/update`, options)).status, 200);
  assert.equal(starts, 1);
  assert.equal((await fetch(`${base}/api/update/simple`, options)).status, 200);
  assert.deepEqual(requestedModes, ['full', 'full', 'simple']);
  assert.equal((await fetch(`${base}/api/update/simple`)).status, 405);
  assert.equal((await fetch(`${base}/api/update/simple`, { ...options, headers: { ...options.headers, Origin: 'https://foreign.example' } })).status, 403);
  assert.equal((await (await fetch(`${base}/api/update/status`)).json()).id, 'test-job');
  assert.equal((await fetch(`${base}/api/update`, { ...options, headers: { ...options.headers, Origin: 'https://foreign.example' } })).status, 403);
  assert.equal((await fetch(`${base}/api/update`, { method: 'POST' })).status, 415);
  assert.equal((await fetch(`${base}/api/update`)).status, 405);
  assert.equal((await fetch(`${base}/api/unknown`)).status, 404);
  assert.equal((await fetch(`${base}/%E0%A4%A`)).status, 400);
  const html = await fetch(base);
  assert.equal(html.status, 200); assert.match(await html.text(), /一键更新全部数据/);
  const asset = await fetch(`${base}/assets/dashboard-update.mjs`);
  assert.equal(asset.status, 200); assert.equal(asset.headers.get('Cache-Control'), 'no-store');
});
