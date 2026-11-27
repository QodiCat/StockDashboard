import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchMargin } from '../scripts/fetch-margin.mjs';
import { MARKETS, buildMarginUrl, parseMarginPage, metrics, toMarginCsv, format } from '../frontend/dist/assets/margin-model.mjs';
const row = day => ({ DIM_DATE: `2026-11-${day} 00:00:00`, RZYE: 100, RZRQYE: 120, RZJME: 99,
  RZJME3D: -123, RZJME5D: 234, RZJME10D: 345, RZMRE3D: null, NEW: 3500, ZDF3D: -1.75 });
const payload = (rows, total = 2, pages = 2) => ({ success: true, result: { count: total, pages, data: rows } });
test('market report and filters match the source page', () => {
  for (const [market, code] of [['all', ''], ['sh', '007'], ['sz', '001'], ['bj', '002']]) {
    const url = buildMarginUrl(market, 2, 240);
    assert.equal(url.searchParams.get('reportName'), market === 'all' ? 'RPTA_RZRQ_LSHJ' : 'RPTA_WEB_RZRQ_LSSH');
    assert.equal(url.searchParams.get('filter'), code ? `(SCDM=${code})` : '');
    assert.equal(url.searchParams.get('pageNumber'), '2');
  }
});
test('pagination handles server caps, truncates requested history and saves real URLs', async () => {
  let count = 0;
  const data = await fetchMargin('sh', { days: 2, delay: 0, get: async url => {
    assert.equal(url.searchParams.get('pageNumber'), String(++count));
    return payload(count === 1 ? [row('26')] : [row('25'), row('24')], 3);
  } });
  assert.equal(data.rows.length, 2); assert.equal(data.total, 3); assert.equal(data.pages.length, 2);
  assert.equal(data.rows[1].DIM_DATE.slice(0, 10), '2026-11-25');
  const all = await fetchMargin('all', { days: 0, get: async () => payload([row('26'), row('25')], 2, 1) });
  assert.equal(all.rows.length, 2);
});
test('rejects schema errors, duplicate dates, changed totals, and truncated pages', async () => {
  assert.throws(() => parseMarginPage({ success: false, result: null }));
  assert.throws(() => parseMarginPage(payload([{ DIM_DATE: '2026-11-26' }])));
  await assert.rejects(fetchMargin('sh', { delay: 0, get: async () => payload([row('26')]) }), /重复日期/);
  await assert.rejects(fetchMargin('sh', { get: async () => payload([row('26')], 2, 1) }), /提前结束/);
  let calls = 0;
  await assert.rejects(fetchMargin('sh', { delay: 0, get: async () => payload([row(calls++ ? '25' : '26')], calls === 1 ? 2 : 3) }), /总数变化/);
});
test('all four periods use original cumulative values and exports preserve numeric units', () => {
  for (const market of Object.keys(MARKETS)) {
    for (const period of [1, 3, 5, 10]) {
      assert.ok(metrics(period, market).some(m => m.key === (period === 1 ? 'RZJME' : `RZJME${period}D`)));
    }
  }
  const csv = toMarginCsv([row('26')], 'sh', 3);
  assert.ok(csv.startsWith('\uFEFF')); assert.ok(csv.includes('"-123"')); assert.ok(csv.includes('"-1.75"'));
  assert.ok(csv.includes('"3日融资净买入(元)"')); assert.ok(!csv.includes('"99"'));
  assert.equal(format(null), '—'); assert.equal(format(0), '0元'); assert.equal(format(-1.75, '%'), '-1.75%');
});
