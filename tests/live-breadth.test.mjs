import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchLiveBreadth, liveBreadthUrl, A_SHARE_FILTER } from '../scripts/fetch-live-breadth.mjs';
import { calculateBreadth, fetchExtremes } from '../scripts/fetch-sentiment.mjs';

const now = new Date('2026-12-01T13:40:00+08:00');
const row = (f12, f13, f3, extra = {}) => ({ f12, f13, f14: f12, f2: 10, f3, f6: 100, f124: now.getTime() / 1000, ...extra });
const payload = (rows, total = rows.length) => ({ rc: 0, data: { total, diff: rows } });

test('live breadth uses the official A-share filter and includes Shanghai, Shenzhen and Beijing without indices or B shares', async () => {
  const url = liveBreadthUrl(1);
  assert.equal(url.searchParams.get('fs'), A_SHARE_FILTER);
  assert.equal(url.searchParams.get('fid'), 'f12');
  assert.match(A_SHARE_FILTER, /s:262144/);
  const result = await fetchLiveBreadth('2026-12-01', { now, get: async () => payload([
    row('600000', 1, 1), row('000001', 0, -1), row('920000', 0, 0), row('688001', 1, '-', { f6: 0, f124: 0 }),
  ]) });
  assert.deepEqual(result.rows.map(row => row.SECUCODE), ['600000.SH', '000001.SZ', '920000.BJ', '688001.SH']);
  const stats = calculateBreadth(result.rows);
  assert.deepEqual([stats.up, stats.down, stats.flat, stats.excluded], [1, 1, 1, 1]);
  assert.equal(result.quoteAt, now.toISOString());
});

test('live breadth follows server page caps and rejects duplicates, changed totals and stale data', async () => {
  const options = { now, get: async url => payload([row(url.searchParams.get('pn') === '1' ? '600000' : '000001', 1, 1)], 2) };
  // Use valid Shanghai codes on both pages.
  options.get = async url => payload([row(url.searchParams.get('pn') === '1' ? '600000' : '600001', 1, 1)], 2);
  assert.equal((await fetchLiveBreadth('2026-12-01', options)).rows.length, 2);
  await assert.rejects(fetchLiveBreadth('2026-12-01', { now, get: async () => payload([row('600000', 1, 1)], 2) }), /重复/);
  await assert.rejects(fetchLiveBreadth('2026-12-01', { now, get: async url => payload([row('600000', 1, 1)], Number(url.searchParams.get('pn')) === 1 ? 2 : 3) }), /总数变化/);
  await assert.rejects(fetchLiveBreadth('2026-12-01', { now, get: async () => payload([row('600000', 1, 1, { f124: now.getTime() / 1000 - 300 })]) }), /延迟/);
  await assert.rejects(fetchLiveBreadth('2026-12-01', { now, get: async () => payload([row('600000', 1, 1, { f124: now.getTime() / 1000 - 86400 })]) }), /日期不符/);
  await assert.rejects(fetchLiveBreadth('2026-12-01', { now, get: async () => payload([row('000001', 1, 1)]) }), /范围异常/);
});

const html = (date, page = 1) => `<span>更新时间：${date}</span><a board="2">一年新高</a><tbody><tr>${['1', page === 1 ? '600000' : '600001', '样例', '2%', '1%', '12', '11', '2026-11-29'].map(x => `<td>${x}</td>`).join('')}</tr></tbody><span class="page_info">${page}/2</span>`;
test('latest disclosed highs keep their original date while strict collectors still reject old data', async () => {
  let calls = 0;
  const result = await fetchExtremes('cxg', '2026-12-01', { allowPreviousDate: true, delay: 0, get: async () => html('2026-11-30', ++calls) });
  assert.equal(result.date, '2026-11-30');
  assert.equal(result.rows.length, 2);
  await assert.rejects(fetchExtremes('cxg', '2026-12-01', { get: async () => html('2026-11-30') }), /日期不符/);
  calls = 0;
  await assert.rejects(fetchExtremes('cxg', '2026-12-01', { allowPreviousDate: true, delay: 0, get: async () => html(++calls === 1 ? '2026-11-30' : '2026-12-01', calls) }), /混合日期/);
});
