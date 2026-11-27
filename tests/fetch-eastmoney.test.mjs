import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildUrl, parsePage, fetchBoards, toCsv } from '../scripts/fetch-eastmoney.mjs';

const row = code => ({ f12: code, f14: '模拟板块,"示例"', f62: -123, f124: 1735689600 });
test('three board filters match the source page', () => {
  for (const [type, fs] of [['industry', 'm:90 s:4'], ['concept', 'm:90 t:3'], ['region', 'm:90 t:1']]) {
    assert.equal(buildUrl(type, 2).searchParams.get('fs'), fs);
    assert.equal(buildUrl(type, 2).searchParams.get('pn'), '2');
  }
});
test('pagination handles capped page sizes and object diff; CSV keeps amounts and quotes', async () => {
  let calls = 0;
  const result = await fetchBoards('concept', { delay: 0, get: async url => {
    assert.equal(url.searchParams.get('pn'), String(++calls));
    return { rc: 0, data: { total: 3, diff: calls === 1 ? [row('BK001'), row('BK002')] : { 0: row('BK003') } } };
  } });
  assert.equal(calls, 2);
  assert.equal(result.rows.length, 3);
  const csv = toCsv(result);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes('"-123"'));
  assert.ok(csv.includes('"模拟板块,""示例"""'));
  assert.ok(csv.includes('2025-01-01 08:00:00'));
});
test('limit truncates output without extra requests', async () => {
  const result = await fetchBoards('region', { limit: 1, get: async () => ({ rc: 0, data: { total: 2, diff: [row('BK1'), row('BK2')] } }) });
  assert.equal(result.rows.length, 1);
  assert.equal(result.total, 2);
});
test('rejects unavailable responses, truncated pages, and repeated pages', async () => {
  assert.throws(() => parsePage({ rc: 1, data: null }));
  let count = 0;
  await assert.rejects(fetchBoards('industry', { delay: 0, get: async () => ({ rc: 0, data: { total: 2, diff: count++ ? [] : [row('BK1')] } }) }), /分页提前结束/);
  await assert.rejects(fetchBoards('industry', { delay: 0, get: async () => ({ rc: 0, data: { total: 2, diff: [row('BK1')] } }) }), /重复板块/);
});
