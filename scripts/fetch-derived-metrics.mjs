import { readFile, readdir, mkdir, writeFile, rename } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { financingRatio, turnoverFromBreadth, parseNav, estimateEtf, applyDerived } from './derived-model.mjs';
import { csv } from './fetch-sse-etf.mjs';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const optional = async path => { try { return await json(path); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };
const directories = async path => { try { return (await readdir(path, { withFileTypes: true })).filter(e => e.isDirectory()).map(e => join(path, e.name)); } catch (error) { if (error.code === 'ENOENT') return []; throw error; } };
async function archives(roots, category) {
  const result = [];
  for (const root of new Set(roots)) {
    result.push(...await directories(join(root, 'data', category)));
    for (const run of await directories(join(root, 'data/update-runs'))) result.push(...await directories(join(run, 'data', category)));
  }
  return result.sort().reverse();
}
async function request(url, referer) {
  let failure;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const headers = { Referer: referer };
      if (new URL(url).hostname !== 'www.bse.cn') headers['User-Agent'] = 'Mozilla/5.0';
      const response = await fetch(url, { signal: AbortSignal.timeout(10000), headers });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const text = await response.text();
      const wrapped = text.trim().match(/^(?:dashboardMetrics|null)\(([\s\S]*)\);?$/);
      return JSON.parse(wrapped ? wrapped[1] : text);
    } catch (error) { failure = error; }
  }
  throw failure;
}

export function parseShanghai(payload, date) {
  const rows = payload?.result;
  const selected = ['01', '03'].map(code => rows?.filter(r => r.PRODUCT_CODE === code));
  if (!Array.isArray(rows) || selected.some(list => list?.length !== 1)) throw new Error('沪市A股成交额类别缺失');
  const amount = selected.reduce((sum, [row]) => {
    if (row.TRADE_DATE !== date.replaceAll('-', '') || !/^\d+(\.\d+)?$/.test(row.TRADE_AMT)) throw new Error('沪市成交额日期或金额不符');
    return sum + Number(row.TRADE_AMT) * 1e8;
  }, 0);
  if (!(amount > 0)) throw new Error('沪市成交额无效');
  return { date, market: 'sh', amount, source: '上交所每日股票情况：主板A＋科创板，亿元换算为元' };
}
export function parseShenzhen(payload, date) {
  const report = payload?.find?.(p => p.metadata?.tabkey === 'tab1');
  if (report?.metadata.subname !== date || !report.metadata.cols?.cjje?.includes('亿元')) throw new Error('深市成交额日期或单位不符');
  const clean = value => value.replaceAll('&nbsp;', '').trim();
  const selected = ['主板A股', '创业板A股'].map(name => report.data.filter(r => clean(r.lbmc) === name));
  if (selected.some(rows => rows.length !== 1)) throw new Error('深市A股成交额类别缺失');
  const amount = selected.reduce((sum, [r]) => { const value = r.cjje.replaceAll(',', ''); if (!/^\d+(\.\d+)?$/.test(value)) throw new Error('深市成交额无效'); return sum + Number(value) * 1e8; }, 0);
  if (!(amount > 0)) throw new Error('深市成交额无效');
  return { date, market: 'sz', amount, source: '深交所市场总貌：主板A股＋创业板A股，亿元换算为元' };
}
export function parseBeijing(payload, date) {
  const rows = Array.isArray(payload) ? payload.filter(row => row.xxzrlx === '2') : [];
  if (rows.length !== 1 || rows[0].rq !== date.replaceAll('-', '') || typeof rows[0].hqcjje !== 'number' || !Number.isFinite(rows[0].hqcjje) || rows[0].hqcjje <= 0) throw new Error('北交所日报日期、类别或成交额无效');
  return { date, market: 'bj', amount: rows[0].hqcjje, source: '北交所股票日报：xxzrlx=2的本日成交金额（元）；大宗交易附注不重复加总' };
}

export function shareSnapshots(raw, etf) {
  const dates = new Map(etf.dates.map(d => [d.date, new Map()]));
  for (const query of raw.queries || []) for (const row of query.response?.result || []) {
    const group = dates.get(row.STAT_DATE); if (!group) continue;
    if (group.has(row.SEC_CODE)) throw new Error('ETF历史份额重复');
    group.set(row.SEC_CODE, row);
  }
  return etf.dates.map(d => {
    const rows = [...dates.get(d.date).values()];
    if (rows.length !== d.count) throw new Error('ETF历史份额分页不完整');
    return { date: d.date, rows };
  });
}

export async function fetchDerived({ root = process.cwd(), cacheRoot = project, get = request, concurrency = 4 } = {}) {
  const dest = join(root, 'frontend/dist/data'), dashboard = await json(join(dest, 'dashboard.json'));
  const margin = dashboard.marginOverview.rows;
  const cache = await optional(join(dest, 'metrics-cache.json')) || { turnover: {}, nav: {} };
  const runDir = join(root, 'data/derived', new Date().toISOString().replaceAll(/[:.]/g, '-'));
  await mkdir(runDir, { recursive: true });
  // Retain daily full-market snapshots so next-session margin figures can match their date.
  for (const dir of await archives([root, cacheRoot], 'sentiment')) {
    const raw = await optional(join(dir, 'raw.json'));
    if (!raw?.breadth) continue;
    try {
      const values = turnoverFromBreadth(raw.breadth), date = Object.values(values)[0]?.date;
      if (date) cache.turnover[date] = { ...cache.turnover[date], ...values };
    } catch (error) { console.log(`跳过不完整成交额快照：${error.message}`); }
  }
  for (const market of ['sh', 'sz', 'bj']) {
    const date = margin[market].DIM_DATE.slice(0, 10);
    try {
      const urls = {
        sh: `https://query.sse.com.cn/commonQuery.do?sqlId=COMMON_SSE_SJ_GPSJ_CJGK_MRGK_C&PRODUCT_CODE=01,03&type=inParams&SEARCH_DATE=${date}`,
        sz: `https://www.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=1803_sczm&TABKEY=tab1&txtQueryDate=${date}`,
        bj: `https://www.bse.cn/marketStatController/dailyReport.do?HQJSRQ=${date.replaceAll('-', '')}`,
      };
      const url = urls[market], payload = await get(url, { sh: 'https://www.sse.com.cn/', sz: 'https://www.szse.cn/', bj: 'https://www.bse.cn/static/statisticdata.html' }[market]);
      const turnover = { sh: parseShanghai, sz: parseShenzhen, bj: parseBeijing }[market](payload, date);
      (cache.turnover[date] ??= {})[market] = turnover;
      await writeFile(join(runDir, `turnover-${market}.json`), JSON.stringify({ url, payload }));
    } catch (error) { console.log(`${market}交易所成交额请求失败，尝试同日完整行情缓存：${error.message}`); }
  }
  const financing = Object.fromEntries(['sh', 'sz', 'bj'].map(m => [m, financingRatio(margin[m], cache.turnover[margin[m].DIM_DATE.slice(0, 10)]?.[m], m)]));
  const allDate = margin.all.DIM_DATE.slice(0, 10), sameDate = Object.values(financing).every(v => v.date === allDate && v.value !== null);
  financing.all = financingRatio(margin.all, sameDate ? { date: allDate, market: 'all', amount: Object.values(financing).reduce((sum, v) => sum + v.turnoverAmount, 0), source: Object.values(financing).map(v => v.source).join('；') } : null, 'all');

  let rawEtf;
  for (const dir of await archives([root, cacheRoot], 'sse-etf')) {
    const candidate = await optional(join(dir, 'raw.json'));
    if (candidate?.fetchedAt === dashboard.etf.fetchedAt) { rawEtf = candidate; break; }
  }
  if (!rawEtf) throw new Error('未找到与当前ETF快照匹配的原始11日份额记录');
  const snapshots = shareSnapshots(rawEtf, dashboard.etf);
  const latest = snapshots[0].date, earliest = snapshots.at(-1).date;
  const rawNav = {}, navByCode = {}, errors = {};
  let cursor = 0, completed = 0, failures = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (cursor < dashboard.etf.rows.length) {
      const row = dashboard.etf.rows[cursor++], cached = cache.nav[row.code];
      try {
        if (cached?.latest === latest && cached?.earliest === earliest && snapshots.every(s => cached.rows.some(n => n.date === s.date && n.nav > 0)) && Date.now() - Date.parse(cached.fetchedAt) < 6 * 3600 * 1000) navByCode[row.code] = cached.rows;
        else {
          if (failures >= 12) throw new Error('连续净值请求失败，已暂停本轮后续请求');
          const url = `https://api.fund.eastmoney.com/f10/lsjz?fundCode=${row.code}&pageIndex=1&pageSize=100&startDate=${earliest}&endDate=${latest}`;
          const payload = await get(url, `https://fundf10.eastmoney.com/jjjz_${row.code}.html`);
          const rows = parseNav(payload, row.code); failures = 0;
          rawNav[row.code] = { url, payload };
          navByCode[row.code] = rows;
          cache.nav[row.code] = { latest, earliest, fetchedAt: new Date().toISOString(), rows };
          await new Promise(r => setTimeout(r, 150));
        }
      } catch (error) { failures++; errors[row.code] = error.message; }
      completed++; if (completed % 25 === 0 || completed === dashboard.etf.rows.length) console.log(`单位净值 ${completed}/${dashboard.etf.rows.length}，请求失败 ${Object.keys(errors).length}`);
    }
  }));
  const etf = estimateEtf(dashboard.etf.rows, snapshots, navByCode);
  etf.source = '上交所ETF总份额 + 天天基金历史单位净值';
  etf.requestFailures = errors;
  const derived = { fetchedAt: new Date().toISOString(), marginFetchedAt: dashboard.marginOverview.fetchedAt, etfFetchedAt: dashboard.etf.fetchedAt, financing, etf };
  await writeFile(join(runDir, 'raw-nav.json'), JSON.stringify(rawNav));
  await writeFile(join(dest, 'metrics-cache.json'), JSON.stringify(cache));
  await writeFile(join(dest, 'derived-metrics.json'), JSON.stringify(derived));
  await mkdir(join(dest, 'downloads'), { recursive: true });
  await writeFile(join(dest, 'downloads/financing-ratios.csv'), csv(['市场', '日期', '融资买入额(元)', 'A股成交额(元)', '融资买入占比(%)', '口径', '缺失原因'], Object.entries(financing).map(([m, r]) => [m, r.date, r.buyAmount, r.turnoverAmount, r.value, r.method, r.reason])));
  await writeFile(join(dest, 'downloads/etf-flows.csv'), csv(['基金代码', '基金名称', '日期', '单位净值(元)', ...[1, 5, 10].flatMap(p => [`${p}日估算净流入(元)`, `${p}日缺失原因`])], etf.rows.map(r => [r.code, r.name, etf.date, r.nav, ...[1, 5, 10].flatMap(p => [r.periods[p].amount, r.periods[p].reason])])));
  applyDerived(dashboard, derived);
  await writeFile(join(dest, 'dashboard.json.tmp'), JSON.stringify(dashboard));
  await rename(join(dest, 'dashboard.json.tmp'), join(dest, 'dashboard.json'));
  console.log(`融资买入占比：${financing.all.value ?? financing.all.reason}；ETF单日净流入估算覆盖 ${etf.periods[1].covered}/${etf.periods[1].total}`);
  if (financing.all.value === null || etf.periods[1].covered < etf.periods[1].total) console.log('部分指标缺失：请查看页面覆盖范围及逐基金原因');
  return derived;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { root: { type: 'string', default: process.cwd() }, 'cache-root': { type: 'string', default: project } } });
  fetchDerived({ root: resolve(values.root), cacheRoot: resolve(values['cache-root']) }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
