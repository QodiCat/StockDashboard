import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requestQuoteSummary, fetchMarketBreadth, fetchIndustrySummary } from '../scripts/fetch-quote-summary.mjs';

const now = new Date('2026-12-01T14:40:00+08:00');
const markets = () => [
  { f13: 1, f12: '000002', f104: 600, f105: 1644, f106: 70, f124: now.getTime() / 1000 },
  { f13: 0, f12: '399107', f104: 600, f105: 2244, f106: 58, f124: now.getTime() / 1000 },
  { f13: 0, f12: '899050', f104: 30, f105: 326, f106: 1, f124: now.getTime() / 1000 },
];
const payload = diff => ({ rc: 0, data: { diff } });

test('a dropped socket retries using a fresh connection before switching to backup nodes', async () => {
  const hosts = [], waits = [];
  const result = await requestQuoteSummary(new URL('https://push2delay.eastmoney.com/api/qt/ulist.np/get'), {
    fetcher: async (url, options) => {
      hosts.push(url.hostname);
      assert.equal(options.headers.Connection, 'close');
      if (hosts.length < 3) throw Object.assign(new Error('fetch failed'), { cause: { code: 'UND_ERR_SOCKET' } });
      return { ok: true, json: async () => payload([]) };
    }, wait: async ms => waits.push(ms),
  });
  assert.equal(result.rc, 0);
  assert.deepEqual(hosts, ['push2delay.eastmoney.com', 'push2delay.eastmoney.com', 'push2.eastmoney.com']);
  assert.equal(waits.length, 2);
  let calls = 0;
  await assert.rejects(requestQuoteSummary(new URL('https://push2delay.eastmoney.com/api/qt/ulist.np/get'), {
    fetcher: async () => { calls++; throw new Error('fetch failed'); }, wait: async () => {},
  }), error => /连接暂时不可用/.test(error.message) && error.detail.includes('fetch failed'));
  assert.equal(calls, 4, 'Retries are bounded');
});

test('one request aggregates all three A-share markets and leaves undisclosed excluded counts unknown', async () => {
  let calls = 0;
  const result = await fetchMarketBreadth('2026-12-01', { now, get: async url => {
    calls++;
    assert.equal(url.pathname, '/api/qt/ulist.np/get');
    assert.equal(url.searchParams.get('secids'), '1.000002,0.399107,0.899050');
    return payload(markets());
  } });
  assert.equal(calls, 1);
  assert.deepEqual([result.counts.up, result.counts.down, result.counts.flat, result.counts.excluded, result.total], [1230, 4214, 129, null, 5573]);
});

test('market summary rejects missing markets, duplicates, constituent-only data and stale timestamps', async () => {
  const reject = async (rows, pattern) => assert.rejects(fetchMarketBreadth('2026-12-01', { now, get: async () => payload(rows) }), pattern);
  await reject(markets().slice(0, 2), /缺少/);
  await reject([markets()[0], markets()[0], markets()[2]], /重复/);
  const constituentOnly = markets(); Object.assign(constituentOnly[2], { f104: 10, f105: 30, f106: 10 });
  await reject(constituentOnly, /范围不足/);
  const stale = markets(); stale[1].f124 -= 300;
  await reject(stale, /延迟/);
  const oldDate = markets(); oldDate[1].f124 -= 86400;
  await reject(oldDate, /日期不符/);
});

test('industry summary requests only its known universe and rejects incomplete or unrelated quotes', async () => {
  const universe = { dates: ['2026-12-01'], rows: [{ code: 'BK0001' }, { code: 'BK0002' }] };
  const rows = ['BK0001', 'BK0002'].map((f12, index) => ({ f12, f13: 90, f14: f12, f62: index * 100, f124: now.getTime() / 1000 }));
  const result = await fetchIndustrySummary(universe, '2026-12-01', { now, get: async url => {
    assert.equal(url.searchParams.get('secids'), '90.BK0001,90.BK0002');
    return payload(rows);
  } });
  assert.equal(result.total, 2);
  assert.match(result.source, /已知2个行业/);
  await assert.rejects(fetchIndustrySummary(universe, '2026-12-01', { now, get: async () => payload(rows.slice(0, 1)) }), /不完整/);
  await assert.rejects(fetchIndustrySummary(universe, '2026-12-01', { now, get: async () => payload([rows[0], rows[0]]) }), /异常/);
});
