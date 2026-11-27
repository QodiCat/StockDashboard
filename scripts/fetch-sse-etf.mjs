import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const SOURCE = 'https://www.sse.com.cn/market/funddata/volumn/etfvolumn/';
export const SQL_ID = 'COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGM_SEARCH_L';
const sleep = ms => new Promise(r => setTimeout(r, ms));
export function buildEtfUrl(date = '', page = 1) {
  const url = new URL('https://query.sse.com.cn/commonQuery.do');
  url.search = new URLSearchParams({ sqlId: SQL_ID, isPagination: 'true', STAT_DATE: date,
    'pageHelp.pageSize': '1000', 'pageHelp.pageNo': String(page), 'pageHelp.beginPage': String(page),
    'pageHelp.cacheSize': '1', 'pageHelp.endPage': String(page) });
  return url;
}
export function parseEtfPage(payload) {
  const info = payload?.pageHelp;
  if (!Array.isArray(payload?.result) || !info || !Number.isSafeInteger(info.total) || info.total < 0 ||
      !Number.isSafeInteger(info.pageCount) || info.pageCount < 0 ||
      payload.actionErrors?.length || Object.keys(payload.fieldErrors ?? {}).length) throw new Error('上交所ETF接口返回异常');
  for (const row of payload.result) {
    if (!/^\d{6}$/.test(row?.SEC_CODE) || !/^\d{4}-\d{2}-\d{2}$/.test(row.STAT_DATE) ||
        typeof row.SEC_NAME !== 'string' || !/^\d+(\.\d+)?$/.test(String(row.TOT_VOL))) throw new Error('上交所ETF字段结构发生变化');
  }
  return { rows: payload.result, total: info.total, pages: info.pageCount };
}
async function request(url) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(25000), headers: {
        Referer: SOURCE, 'User-Agent': 'Mozilla/5.0', Accept: 'application/json',
      } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } catch (error) { lastError = error; if (attempt < 2) await sleep(1000 * (attempt + 1)); }
  }
  throw new Error(`上交所请求失败: ${lastError.cause?.code ?? lastError.message}；请检查网络，或使用 Node 的 NODE_USE_ENV_PROXY=1 与 HTTPS_PROXY 环境变量。`);
}
export async function fetchEtfDate(date = '', { get = request, delay = 1000 } = {}) {
  const rows = [], pages = [], seen = new Set(); let total, actualDate;
  for (let pn = 1; pn <= 1000; pn++) {
    if (pn > 1) await sleep(delay);
    // Pin the latest date after page 1 so a release during pagination cannot mix days.
    const url = buildEtfUrl(actualDate ?? date, pn);
    const payload = await get(url), page = parseEtfPage(payload);
    total ??= page.total;
    if (page.total !== total) throw new Error('抓取期间ETF总数变化');
    pages.push({ url: url.href, response: payload });
    if (!total) return { date: date || null, total: 0, rows: [], pages };
    if (!page.rows.length) throw new Error('ETF分页提前结束');
    actualDate ??= page.rows[0].STAT_DATE;
    if (date && actualDate !== date) throw new Error('接口未返回所请求日期的数据');
    for (const row of page.rows) {
      if (row.STAT_DATE !== actualDate) throw new Error('ETF数据混入其他日期');
      if (seen.has(row.SEC_CODE)) throw new Error(`ETF分页重复: ${row.SEC_CODE}`);
      seen.add(row.SEC_CODE); rows.push(row);
    }
    if (rows.length === total) return { date: actualDate, total, rows, pages };
    if (rows.length > total || pn >= page.pages) throw new Error('ETF分页数量不完整');
  }
  throw new Error('ETF分页超过上限');
}
// Decimal strings are in 10,000 shares; use integer hundredths to avoid subtraction noise.
function hundredths(value) {
  const [whole, decimals = ''] = String(value).split('.');
  if (decimals.length > 2) throw new Error('总份额精度超过两位，请更新精度处理');
  return BigInt(whole) * 100n + BigInt(decimals.padEnd(2, '0'));
}
function decimal(value) {
  const negative = value < 0n, n = negative ? -value : value;
  return `${negative ? '-' : ''}${n / 100n}.${String(n % 100n).padStart(2, '0')}`;
}
export function computeChanges(snapshots, names = {}) {
  if (!snapshots.length) throw new Error('缺少ETF快照');
  const maps = snapshots.map(s => new Map(s.rows.map(r => [r.SEC_CODE, r])));
  return snapshots[0].rows.map(row => {
    const result = { date: row.STAT_DATE, code: row.SEC_CODE, name: row.SEC_NAME,
      expandedName: names[row.SEC_CODE] ?? '', type: row.ETF_TYPE ?? '', totalShares10k: row.TOT_VOL };
    for (const days of [1, 5, 10]) {
      const base = maps[days]?.get(row.SEC_CODE);
      result[`baseDate${days}d`] = snapshots[days]?.date ?? '';
      result[`shareChange${days}d10k`] = base ? decimal(hundredths(row.TOT_VOL) - hundredths(base.TOT_VOL)) : null;
      result[`note${days}d`] = base ? '份额净变化，未做份额折算等调整；非金额净流入' : '缺少基期记录，未按0处理';
    }
    return result;
  });
}
export function csv(headers, rows) {
  const cell = value => {
    let text = value == null ? '' : String(value);
    if (typeof value === 'string' && /^\s*[=+@]/.test(text)) text = `'${text}`;
    if (typeof value === 'string' && /^\s*-/.test(text) && !/^-\d+(\.\d+)?$/.test(text)) text = `'${text}`;
    return `"${text.replaceAll('"', '""')}"`;
  };
  return '\uFEFF' + [headers, ...rows].map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}
function previousDate(date) {
  const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10);
}
async function main() {
  const { values } = parseArgs({ options: { date: { type: 'string', default: '' },
    out: { type: 'string', default: 'data/sse-etf' }, help: { type: 'boolean', short: 'h' } } });
  if (values.help) { console.log('用法: node scripts/fetch-sse-etf.mjs [--date YYYY-MM-DD] [--out data/sse-etf]\n默认最新披露日，获取11个有效交易日的ETF份额及1/5/10日份额变化；不生成未经净值验证的金额流向。'); return; }
  if (values.date && (!/^\d{4}-\d{2}-\d{2}$/.test(values.date) || Number.isNaN(Date.parse(values.date)) || new Date(values.date).toISOString().slice(0, 10) !== values.date)) throw new Error('--date 必须为有效的 YYYY-MM-DD');
  const fetchedAt = new Date().toISOString();
  const directory = join(resolve(values.out), fetchedAt.replaceAll(/[:.]/g, '-'));
  const snapshots = [], queries = [];
  let cursor = values.date;
  for (let i = 0; i < 70 && snapshots.length < 11; i++) {
    if (i) await sleep(1000);
    const snapshot = await fetchEtfDate(cursor);
    queries.push(...snapshot.pages);
    if (snapshot.total) {
      snapshots.push(snapshot); console.log(`${snapshot.date}: ${snapshot.total} 只ETF（${snapshots.length}/11个交易日）`);
      cursor = previousDate(snapshot.date);
    } else { if (!cursor) throw new Error('最新ETF数据为空'); cursor = previousDate(cursor); }
  }
  if (snapshots.length < 11) throw new Error('未取得11个有效交易日，未保存不完整结果');
  const names = {}, nameQueries = [];
  for (let offset = 0; offset < snapshots[0].rows.length; offset += 100) {
    await sleep(1000);
    const codes = snapshots[0].rows.slice(offset, offset + 100).map(r => r.SEC_CODE);
    const url = new URL('https://query.sse.com.cn/security/stock/queryExpandName.do');
    url.search = new URLSearchParams({ secCodes: codes.join(',') });
    const payload = await request(url);
    if (!Array.isArray(payload?.result)) throw new Error('基金扩位简称接口异常');
    for (const pair of payload.result) if (Array.isArray(pair) && typeof pair[1] === 'string') names[pair[0]] = pair[1];
    nameQueries.push({ url: url.href, response: payload });
  }
  const changes = computeChanges(snapshots, names);
  await mkdir(directory, { recursive: true });
  const meta = { source: SOURCE, fetchedAt, latestDate: snapshots[0].date,
    dates: snapshots.map(s => ({ date: s.date, count: s.total })),
    units: { totalShares: '万份', shareChange: '万份' },
    method: '份额净变化=期末总份额-基期总份额；1/5/10日按有效交易日快照计。未经份额折算等公司行动调整，不等同于金额净流入；该页面不提供净值，未计算金额。',
    missingBaselines: Object.fromEntries([1, 5, 10].map(d => [d, changes.filter(r => r[`shareChange${d}d10k`] === null).length])) };
  await writeFile(join(directory, 'raw.json'), JSON.stringify({ ...meta, queries, nameQueries }, null, 2));
  await writeFile(join(directory, 'indicators.json'), JSON.stringify({ ...meta, rows: changes }, null, 2));
  const history = snapshots.flatMap(s => s.rows).sort((a, b) => b.STAT_DATE.localeCompare(a.STAT_DATE) || a.SEC_CODE.localeCompare(b.SEC_CODE));
  await writeFile(join(directory, 'history.csv'), csv(['日期', '基金代码', '基金简称', '基金扩位简称', 'ETF类型', '总份额(万份)'],
    history.map(r => [r.STAT_DATE, r.SEC_CODE, r.SEC_NAME, names[r.SEC_CODE] ?? '', r.ETF_TYPE, r.TOT_VOL])));
  await writeFile(join(directory, 'latest.csv'), csv(['日期', '基金代码', '基金简称', '基金扩位简称', 'ETF类型', '总份额(万份)',
    ...[1, 5, 10].flatMap(d => [`${d}日基期日期`, `${d}日份额净变化(万份)`, `${d}日说明`])],
  changes.map(r => [r.date, r.code, r.name, r.expandedName, r.type, r.totalShares10k,
    ...[1, 5, 10].flatMap(d => [r[`baseDate${d}d`], r[`shareChange${d}d10k`], r[`note${d}d`]])])));
  await writeFile(join(directory, 'metadata.json'), JSON.stringify(meta, null, 2));
  console.log(`已保存至 ${directory}，含官方原始数据、历史份额、最新指标及口径说明。`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
