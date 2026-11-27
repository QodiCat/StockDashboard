import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchPool, calculateBoardStats, calculateBreadth, parseExtremes, fetchBreadth } from '../scripts/fetch-sentiment.mjs';
test('seal and break rates share the same denominator; height comes from continuous ladder', () => {
  const stats = calculateBoardStats(80, 20, [{ height: 6, code_list: [{ code: '603960', continue_num: 6 }] }], 0);
  assert.equal(stats.sealRatePercent, 80); assert.equal(stats.breakRatePercent, 20);
  assert.equal(stats.consecutiveHeight, 6); assert.equal(stats.limitDown, 0);
  const empty = calculateBoardStats(0, 0, [], 0);
  assert.equal(empty.sealRatePercent, null); assert.equal(empty.consecutiveHeight, 0);
  assert.equal(calculateBoardStats(1, 0, [], 0).consecutiveHeight, 1);
});
test('breadth excludes missing and untraded rows, includes flat zero, and handles zero decliners', () => {
  const row = change => ({ SECUCODE: '600000.SH', NEW_PRICE: 10, DEAL_AMOUNT: 100, CHANGE_RATE: change });
  const stats = calculateBreadth([row(2), row(1), row(-1), row(0), row(null), { ...row(-2), DEAL_AMOUNT: 0 }]);
  assert.deepEqual([stats.up, stats.down, stats.flat, stats.excluded, stats.ratio], [2, 1, 1, 2, 2]);
  assert.equal(calculateBreadth([row(1)]).ratio, null);
  assert.match(calculateBreadth([row(1)]).ratioText, /无穷大/);
});
test('stock pools handle empty lower-limit lists, server caps, wrong dates and repeated pages', async () => {
  const response = (rows, total, count = 2, date = '20261127') => ({ status_code: 0, data: { date, info: rows, page: { total, count } } });
  const empty = await fetchPool('lower_limit_pool', '2026-11-27', { get: async () => response([], 0, 0) });
  assert.equal(empty.total, 0);
  let calls = 0;
  const data = await fetchPool('limit_up_pool', '2026-11-27', { delay: 0, get: async () => response([{ code: ++calls === 1 ? '600000' : '600001', name: '样例' }], 2) });
  assert.equal(data.total, 2); assert.equal(data.rows.length, 2);
  await assert.rejects(fetchPool('limit_up_pool', '2026-11-27', { get: async () => response([], 0, 0, '20261126') }), /日期不符/);
  await assert.rejects(fetchPool('limit_up_pool', '2026-11-27', { delay: 0, get: async () => response([{ code: '600000', name: '样例' }], 2) }), /重复/);
});
test('new high/low extraction verifies date, period mapping, and complete row structure', () => {
  const html = '<span>更新时间：2026-11-27</span><a board="2">一年新高</a><table><tbody><tr>' +
    ['1', '600000', '<a>浦发银行</a>', '2.00%', '1.00%', '12', '11', '2026-11-26'].map(c => `<td>${c}</td>`).join('') + '</tr></tbody></table>';
  const result = parseExtremes(html, '2026-11-27');
  assert.equal(result.rows[0].code, '600000'); assert.equal(result.rows[0].name, '浦发银行'); assert.equal(result.pages, 1);
  assert.throws(() => parseExtremes(html, '2026-11-26'), /日期不符/);
  assert.throws(() => parseExtremes(html.replace('board="2"', 'board="4"'), '2026-11-27'), /周期/);
});
test('breadth download rejects stale snapshots and truncated pages', async () => {
  const payload = (date, nextpage) => ({ success: true, result: { count: 2, nextpage, data: [{ SECUCODE: '600000.SH', MAX_TRADE_DATE: date }] } });
  await assert.rejects(fetchBreadth('2026-11-27', { get: async () => payload('2026-11-26', false) }), /日期不符/);
  await assert.rejects(fetchBreadth('2026-11-27', { get: async () => payload('2026-11-27', false) }), /不完整/);
});
