import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { finite, sortedRows, etfRows, sentimentCards } from '../frontend/dist/assets/dashboard-model.mjs';
import { normalizeBoard } from '../scripts/sync-dashboard-data.mjs';

test('ETF changes retain missing baselines and zero, sort numerically, and search expanded names', () => {
  const rows = etfRows([
    { code: '510001', name: '甲', expandedName: '上证基金', shareChange5d10k: '-2.10' },
    { code: '510002', name: '乙', shareChange5d10k: null },
    { code: '510003', name: '丙', shareChange5d10k: '0.00' },
    { code: '510004', name: '丁', shareChange5d10k: '10.00' },
  ], 5);
  assert.equal(rows[1].change, null); assert.equal(rows[2].change, 0);
  assert.deepEqual(sortedRows(rows, 'change').map(r => r.code), ['510004', '510003', '510001', '510002']);
  assert.deepEqual(sortedRows(rows, 'change', 1).map(r => r.code), ['510001', '510003', '510004', '510002']);
  assert.equal(sortedRows(rows, 'change', -1, '上证')[0].code, '510001');
  assert.equal(finite(null), null); assert.equal(finite(0), 0);
});

test('board date comes from upstream timestamp and rolling-period fields remain separate', () => {
  const sample = { type: 'industry', period: '5d', total: 1, pages: [{ fetchedAt: '2026-11-27 21:00:00' }], rows: [{
    f12: 'BK1', f14: '行业', f124: Date.parse('2026-11-26T15:00:00+08:00') / 1000, f62: 111, f164: 555, f109: 5.5, f165: 2, f166: 1, f168: 2, f170: 3, f172: 4, f257: '最大股',
  }] };
  const result = normalizeBoard(sample);
  assert.equal(result.rows[0].mainFlow, 555); assert.equal(result.rows[0].changeRate, 5.5);
  assert.deepEqual(result.dates, ['2026-11-26']);
  assert.throws(() => normalizeBoard({ ...sample, total: 2 }), /不完整/);
});

test('two-panel snapshot is complete, unknown amounts stay null, and all download targets exist', async () => {
  const data = JSON.parse(await readFile('frontend/dist/data/dashboard.json', 'utf8'));
  for (const type of ['industry', 'concept', 'region']) for (const period of ['today', '5d', '10d']) {
    const group = data.boards[type][period];
    assert.equal(group.rows.length, group.total);
    assert.ok(group.dates.length > 0);
    assert.equal(new Set(group.rows.map(r => r.code)).size, group.total);
    await access(`frontend/dist/data/downloads/board-${type}${period === 'today' ? '' : `-${period}`}.csv`);
  }
  assert.ok(data.etf.rows.length > 0);
  for (const metric of Object.values(data.availability)) assert.ok(metric.value === null || Number.isFinite(metric.value));
  if (data.etfFlow) {
    assert.equal(data.etfFlow.date, data.etf.latestDate);
    assert.equal(data.etfFlow.periods[1].total, data.etf.rows.length);
    assert.ok(data.etfFlow.periods[1].covered <= data.etf.rows.length);
  }
  const cards = sentimentCards(data.sentiment);
  assert.equal(cards.length, 8); assert.equal(cards[0].value, `${data.sentiment.board.limitUp} / ${data.sentiment.board.limitDown}`);
  assert.equal(data.sentiment.details.limitUp.length, data.sentiment.board.limitUp);
  assert.equal(data.sentiment.details.limitDown.length, data.sentiment.board.limitDown);
  assert.equal(data.sentiment.details.high.length, data.sentiment.extremes.high);
  const html = await readFile('frontend/dist/index.html', 'utf8');
  for (const match of html.matchAll(/href="(data\/downloads\/[^"#]+)"/g)) await access(`frontend/dist/${match[1]}`);
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'No duplicate element IDs across the two panels');
});
