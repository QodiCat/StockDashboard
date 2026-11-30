import { test } from 'node:test';
import assert from 'node:assert/strict';
import { financingRatio, turnoverFromBreadth, parseNav, estimateEtf, applyDerived } from '../scripts/derived-model.mjs';
import { parseShanghai, parseShenzhen, parseBeijing, shareSnapshots } from '../scripts/fetch-derived-metrics.mjs';
import { etfRows } from '../frontend/dist/assets/dashboard-model.mjs';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fetchDerived } from '../scripts/fetch-derived-metrics.mjs';

test('financing ratios require same date, market and valid denominator; zero buying is valid', () => {
  const row = { DIM_DATE: '2026-11-27 00:00:00', RZMRE: 25 };
  const turnover = { date: '2026-11-27', market: 'sh', amount: 200 };
  assert.equal(financingRatio(row, turnover, 'sh').value, 12.5);
  assert.equal(financingRatio({ ...row, RZMRE: 0 }, turnover, 'sh').value, 0);
  for (const patch of [{ date: '2026-11-30' }, { market: 'sz' }, { amount: 0 }, { amount: null }]) assert.equal(financingRatio(row, { ...turnover, ...patch }, 'sh').value, null);
});

test('turnover cache retains complete markets and never fills unknown turnover with zero', () => {
  const rows = ['SH', 'SZ', 'BJ'].map((market, i) => ({ SECUCODE: `${i}.${market}`, MAX_TRADE_DATE: '2026-11-27', DEAL_AMOUNT: 100 }));
  let result = turnoverFromBreadth({ rows, total: 3 }); assert.equal(result.bj.amount, 100);
  result = turnoverFromBreadth({ rows: [...rows, { ...rows[0], SECUCODE: '4.SH', DEAL_AMOUNT: '-' }], total: 4 });
  assert.equal(result.sh, undefined); assert.equal(result.bj.amount, 100);
  assert.throws(() => turnoverFromBreadth({ rows, total: 4 }), /不完整/);
  assert.throws(() => turnoverFromBreadth({ rows: [...rows, rows[0]], total: 4 }), /重复/);
  assert.throws(() => turnoverFromBreadth({ rows: rows.map((r, i) => i ? r : { ...r, MAX_TRADE_DATE: '2026-11-30' }), total: 3 }), /混合/);
});

test('official turnover parsers exclude B shares and normalize hundred-million-yuan units', () => {
  const sh = { result: ['01', '02', '03'].map(code => ({ PRODUCT_CODE: code, TRADE_DATE: '20261127', TRADE_AMT: code === '02' ? '999' : '12.5' })) };
  assert.equal(parseShanghai(sh, '2026-11-27').amount, 25e8);
  assert.throws(() => parseShanghai(sh, '2026-11-30'), /日期/);
  const sz = [{ metadata: { tabkey: 'tab1', subname: '2026-11-27', cols: { cjje: '成交金额(亿元)' } }, data: [{ lbmc: '&nbsp;主板A股', cjje: '1,000.25' }, { lbmc: '创业板A股', cjje: '2' }, { lbmc: '主板B股', cjje: '999' }] }];
  assert.equal(parseShenzhen(sz, '2026-11-27').amount, 1002.25e8);
  assert.throws(() => parseShenzhen(sz, '2026-11-30'), /日期/);
  const bj = [{ xxzrlx: '2', rq: '20261127', hqcjje: 10000 }, { xxzrlx: 'XJX', rq: '20261127', hqcjje: 99 }];
  assert.equal(parseBeijing(bj, '2026-11-27').amount, 10000);
  assert.throws(() => parseBeijing(bj, '2026-11-30'), /日期/);
});

test('NAV parsing preserves blank values, validates pagination and rejects duplicate dates', () => {
  const payload = { ErrCode: 0, TotalCount: 1, Data: { LSJZList: [{ FSRQ: '2026-11-27', DWJZ: '', JZZZL: '0' }] } };
  assert.equal(parseNav(payload, '510001')[0].nav, null);
  assert.equal(parseNav(payload, '510001')[0].growth, 0);
  assert.throws(() => parseNav({ ...payload, TotalCount: 2 }, '510001'), /分页/);
  assert.throws(() => parseNav({ ...payload, TotalCount: 2, Data: { LSJZList: [...payload.Data.LSJZList, ...payload.Data.LSJZList] } }, '510001'), /重复/);
});

function etfFixture() {
  const snapshots = Array.from({ length: 11 }, (_, i) => ({ date: `2026-11-${String(27 - i).padStart(2, '0')}`, rows: [{ SEC_CODE: '510001', TOT_VOL: String(110 - i) }, { SEC_CODE: '510002', TOT_VOL: '50' }] }));
  const navByCode = Object.fromEntries(['510001', '510002'].map(code => [code, snapshots.map((s, i) => ({ date: s.date, nav: 2 * Math.pow(1.01, 10 - i), growth: 1, event: '' }))]));
  return { snapshots, navByCode, rows: [{ code: '510001', name: '增长基金' }, { code: '510002', name: '零变动基金' }] };
}
test('ETF flows multiply 10k shares by daily NAV and rolling periods sum daily values', () => {
  const f = etfFixture(), flow = estimateEtf(f.rows, f.snapshots, f.navByCode);
  const daily = flow.rows[0].daily;
  assert.equal(daily[0].amount, 10000 * f.navByCode['510001'][0].nav);
  assert.equal(flow.rows[0].periods[5].amount, daily.slice(0, 5).reduce((sum, d) => sum + d.amount, 0));
  assert.notEqual(flow.rows[0].periods[5].amount, 5 * daily[0].amount);
  assert.equal(flow.rows[1].periods[10].amount, 0);
  assert.equal(flow.periods[1].covered, 2); assert.equal(flow.periods[10].complete, true);
  const displayed = etfRows([{ ...f.rows[0], shareChange5d10k: '5' }], 5, flow)[0];
  assert.equal(displayed.amount, flow.rows[0].periods[5].amount);
});
test('missing exact NAV, corporate actions and split-like NAV changes are excluded with coverage', () => {
  for (const mutate of [f => f.navByCode['510001'].shift(), f => f.navByCode['510001'][0].event = '份额折算', f => f.navByCode['510001'][0].nav *= 0.5]) {
    const f = etfFixture(); mutate(f);
    const flow = estimateEtf(f.rows, f.snapshots, f.navByCode);
    assert.equal(flow.rows[0].periods[1].amount, null);
    assert.ok(flow.rows[0].periods[1].reason);
    assert.equal(flow.periods[1].covered, 1); assert.equal(flow.periods[1].value, 0); assert.equal(flow.periods[1].complete, false);
  }
  const f = etfFixture();
  assert.equal(estimateEtf(f.rows, f.snapshots, {}).periods[1].value, null);
  assert.throws(() => estimateEtf(f.rows, f.snapshots.slice(0, 10), f.navByCode), /11/);
});
test('stale derived figures are not attached to new source snapshots', () => {
  const snapshot = { marginOverview: { fetchedAt: 'new-margin' }, etf: { fetchedAt: 'new-etf', latestDate: '2026-11-27' } };
  applyDerived(snapshot, { marginFetchedAt: 'old', etfFetchedAt: 'old', etf: { date: '2026-11-27' } });
  assert.equal(snapshot.availability.financingBuyRatio.value, null);
  assert.equal(snapshot.etfFlow, null);
  assert.throws(() => shareSnapshots({ queries: [] }, { dates: [{ date: '2026-11-27', count: 1 }] }), /不完整/);
});

test('derived collection matches source batches, computes both indicators and writes downloadable audit data', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dashboard-derived-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dest = join(root, 'frontend/dist/data'), run = join(root, 'data/sse-etf/2026-11-30-test');
  await mkdir(dest, { recursive: true }); await mkdir(run, { recursive: true });
  const f = etfFixture();
  const snapshot = { marginOverview: { fetchedAt: 'margin-batch', rows: Object.fromEntries(['all', 'sh', 'sz', 'bj'].map(m => [m, { DIM_DATE: '2026-11-27 00:00:00', RZMRE: m === 'all' ? 300 : 100 }])) },
    etf: { fetchedAt: 'etf-batch', latestDate: '2026-11-27', dates: f.snapshots.map(s => ({ date: s.date, count: 2 })), rows: f.rows } };
  await writeFile(join(dest, 'dashboard.json'), JSON.stringify(snapshot));
  await writeFile(join(run, 'raw.json'), JSON.stringify({ fetchedAt: 'etf-batch', queries: f.snapshots.map(s => ({ response: { result: s.rows.map(r => ({ ...r, STAT_DATE: s.date })) } })) }));
  const get = async url => {
    if (url.includes('sse.com.cn/')) return { result: ['01', '03'].map(code => ({ PRODUCT_CODE: code, TRADE_DATE: '20261127', TRADE_AMT: '1' })) };
    if (url.includes('szse.cn/')) return [{ metadata: { tabkey: 'tab1', subname: '2026-11-27', cols: { cjje: '亿元' } }, data: ['主板A股', '创业板A股'].map(lbmc => ({ lbmc, cjje: '1' })) }];
    if (url.includes('bse.cn/')) return [{ xxzrlx: '2', rq: '20261127', hqcjje: 2e8 }];
    const code = new URL(url).searchParams.get('fundCode');
    return { ErrCode: 0, TotalCount: 11, Data: { LSJZList: f.navByCode[code].map(n => ({ FSRQ: n.date, DWJZ: String(n.nav), JZZZL: '1' })) } };
  };
  const result = await fetchDerived({ root, cacheRoot: root, get });
  assert.equal(result.financing.all.value, 300 / 6e8 * 100);
  assert.equal(result.etf.periods[1].covered, 2);
  const saved = JSON.parse(await readFile(join(dest, 'dashboard.json'), 'utf8'));
  assert.equal(saved.availability.financingBuyRatio.value, result.financing.all.value);
  assert.ok((await readFile(join(dest, 'downloads/etf-flows.csv'), 'utf8')).includes('510001'));
  assert.ok((await readFile(join(dest, 'downloads/financing-ratios.csv'), 'utf8')).includes('融资买入占比(%)'));
});
