import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { csv } from './fetch-sse-etf.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const todayShanghai = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
export const POOL_FIELDS = {
  limit_up_pool: '199112,10,9001,330323,330324,330325,9002,330329,133971,133970,1968584,3475914,9003',
  open_limit_pool: '199112,9002,48,1968584,3475914,9003',
  lower_limit_pool: '199112,10,330333,330334,1968584,3475914',
};
export function poolUrl(kind, date, page = 1) {
  if (!Object.hasOwn(POOL_FIELDS, kind)) throw new Error('未知股池');
  const url = new URL(`https://data.10jqka.com.cn/dataapi/limit_up/${kind}`);
  url.search = new URLSearchParams({ page: String(page), limit: '200', field: POOL_FIELDS[kind],
    filter: 'HS,GEM2STAR', date: date.replaceAll('-', ''), order_field: '199112', order_type: '0' });
  return url;
}
export async function request(url, encoding = 'json') {
  let error;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      if (encoding === 'gb18030') return new TextDecoder('gb18030').decode(await response.arrayBuffer());
      return await response.json();
    } catch (e) { error = e; if (attempt < 2) await sleep(1000 * (attempt + 1)); }
  }
  throw new Error(`${new URL(url).hostname}: ${error.cause?.code ?? error.message}`);
}
export async function fetchPool(kind, date, { get = request, delay = 600 } = {}) {
  const rows = [], pages = [], seen = new Set(); let total, metadata;
  for (let page = 1; page <= 100; page++) {
    if (page > 1) await sleep(delay);
    const url = poolUrl(kind, date, page), payload = await get(url), d = payload?.data;
    if (payload.status_code !== 0 || !Array.isArray(d?.info) || !Number.isSafeInteger(d.page?.total) || d.page.total < 0) throw new Error('同花顺股池返回异常');
    if (d.date !== date.replaceAll('-', '')) throw new Error(`股池日期不符: 请求 ${date}，返回 ${d.date}`);
    total ??= d.page.total; metadata ??= d;
    if (total !== d.page.total) throw new Error('股池总数变化，请重新抓取');
    pages.push({ url: url.href, response: payload });
    for (const row of d.info) {
      if (!/^\d{6}$/.test(row.code) || typeof row.name !== 'string' || seen.has(row.code)) throw new Error('股池代码异常或重复');
      seen.add(row.code); rows.push(row);
    }
    if (rows.length === total) return { rows, total, pages, metadata: { ...metadata, info: undefined } };
    if (!d.info.length || rows.length > total || page >= d.page.count) throw new Error('股池分页不完整');
  }
  throw new Error('股池分页超过上限');
}
export async function fetchBreadth(date, { get = request, delay = 600 } = {}) {
  const rows = [], pages = [], seen = new Set(); let total;
  for (let page = 1; page <= 100; page++) {
    if (page > 1) await sleep(delay);
    const url = new URL('https://data.eastmoney.com/dataapi/xuangu/list');
    url.search = new URLSearchParams({ st: 'SECURITY_CODE', sr: '1', ps: '1000', p: String(page),
      sty: 'SECUCODE,SECURITY_CODE,SECURITY_NAME_ABBR,NEW_PRICE,CHANGE_RATE,DEAL_AMOUNT,LISTING_DATE' });
    const payload = await get(url), d = payload?.result;
    if (payload.success !== true || !Array.isArray(d?.data) || !Number.isSafeInteger(d.count) || d.count < 1) throw new Error('涨跌家数行情异常');
    total ??= d.count;
    if (total !== d.count) throw new Error('行情总数变化');
    pages.push({ url: url.href, response: payload });
    for (const row of d.data) {
      if (row.MAX_TRADE_DATE !== date) throw new Error(`行情日期不符: ${row.MAX_TRADE_DATE}`);
      if (typeof row.SECUCODE !== 'string' || seen.has(row.SECUCODE)) throw new Error('行情代码缺失或重复');
      seen.add(row.SECUCODE); rows.push(row);
    }
    if (rows.length === total) return { rows, total, pages };
    if (!d.data.length || rows.length > total || !d.nextpage) throw new Error('行情分页不完整');
  }
  throw new Error('行情分页超过上限');
}
const clean = text => text.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim();
export function parseExtremes(html, expectedDate, { allowPreviousDate = false } = {}) {
  const date = html.match(/更新时间[：:]\s*(\d{4}-\d{2}-\d{2})/)?.[1];
  if (!date || date !== expectedDate && !(allowPreviousDate && date < expectedDate)) throw new Error(`新高新低日期不符: ${date ?? '未识别'}`);
  if (!/board="2">一年新[高低]/.test(html)) throw new Error('新高新低榜单周期定义缺失');
  const body = html.match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/)?.[1];
  if (body == null) throw new Error('新高新低表格缺失');
  const rows = [];
  for (const match of body.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...match[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(m => clean(m[1]));
    if (cells.length !== 8 || !/^\d{6}$/.test(cells[1])) {
      if (cells.some(c => c.includes('暂无'))) continue;
      throw new Error('新高新低表格字段异常');
    }
    rows.push({ rank: Number(cells[0]), code: cells[1], name: cells[2], changeRate: cells[3], turnover: cells[4], price: cells[5], priorExtreme: cells[6], priorDate: cells[7] });
  }
  const pageInfo = html.match(/page_info[^>]*>\s*(\d+)\/(\d+)/);
  return { date, rows, page: Number(pageInfo?.[1] ?? 1), pages: Number(pageInfo?.[2] ?? 1) };
}
export async function fetchExtremes(kind, date, { get = request, delay = 600, allowPreviousDate = false } = {}) {
  if (!['cxg', 'cxd'].includes(kind)) throw new Error('未知新高新低榜单');
  const rows = [], pages = [], seen = new Set(); let expectedPages, actualDate;
  for (let pn = 1; pn <= 100; pn++) {
    if (pn > 1) await sleep(delay);
    const url = `https://data.10jqka.com.cn/rank/${kind}/board/2/${pn === 1 ? '' : `field/stockcode/order/asc/page/${pn}/`}`;
    const html = await get(url, 'gb18030'), page = parseExtremes(html, date, { allowPreviousDate });
    actualDate ??= page.date;
    if (page.date !== actualDate) throw new Error('新高新低分页混合日期');
    expectedPages ??= page.pages;
    if (page.pages !== expectedPages || page.page !== pn) throw new Error('新高新低分页不符');
    pages.push({ url, html });
    for (const row of page.rows) {
      if (seen.has(row.code)) throw new Error('新高新低分页重复');
      seen.add(row.code); rows.push(row);
    }
    if (pn >= page.pages) return { date: actualDate, period: '原站一年口径（board=2），非独立复算52周', rows, pages };
    if (!page.rows.length) throw new Error('新高新低分页提前结束');
  }
  throw new Error('新高新低分页超过上限');
}
export function calculateBreadth(rows) {
  const counts = { up: 0, down: 0, flat: 0, excluded: 0 };
  for (const row of rows) {
    if (!/\.(SH|SZ|BJ)$/.test(row.SECUCODE) || typeof row.CHANGE_RATE !== 'number' || !Number.isFinite(row.CHANGE_RATE) ||
        typeof row.DEAL_AMOUNT !== 'number' || row.DEAL_AMOUNT <= 0 || typeof row.NEW_PRICE !== 'number' || row.NEW_PRICE <= 0) { counts.excluded++; continue; }
    counts[row.CHANGE_RATE > 0 ? 'up' : row.CHANGE_RATE < 0 ? 'down' : 'flat']++;
  }
  return { ...counts, ratio: counts.down ? counts.up / counts.down : null,
    ratioText: counts.down ? `${counts.up}:${counts.down}` : counts.up ? '上涨有家数，下跌为0，比值无穷大' : '无涨跌样本，比值未定义' };
}
export function calculateBoardStats(up, broken, ladder, down) {
  const touched = up + broken;
  return { limitUp: up, limitDown: down, broken, touched,
    sealRatePercent: touched ? up / touched * 100 : null, breakRatePercent: touched ? broken / touched * 100 : null,
    consecutiveHeight: Math.max(up ? 1 : 0, ...ladder.map(r => r.height)),
    leaders: ladder.filter(r => r.height === Math.max(0, ...ladder.map(x => x.height))).flatMap(r => r.code_list) };
}
async function main() {
  const { values } = parseArgs({ options: { date: { type: 'string', default: todayShanghai() }, out: { type: 'string', default: 'data/sentiment' }, help: { type: 'boolean', short: 'h' } } });
  if (values.help) { console.log('用法: node scripts/fetch-sentiment.mjs [--date YYYY-MM-DD] [--out data/sentiment]\n抓取当日涨跌停、封板率、炸板率、连续涨停高度、涨跌家数比、一年新高新低家数。行情及新高新低仅支持源站当前日期；日期不符直接报错。'); return; }
  const date = values.date;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) throw new Error('无效日期');
  const pools = {};
  for (const kind of Object.keys(POOL_FIELDS)) { pools[kind] = await fetchPool(kind, date); console.log(`${kind}: ${pools[kind].total} 只`); await sleep(600); }
  const ladderUrl = new URL('https://data.10jqka.com.cn/dataapi/limit_up/continuous_limit_up');
  ladderUrl.search = new URLSearchParams({ date: date.replaceAll('-', ''), filter: 'HS,GEM2STAR' });
  const ladderPayload = await request(ladderUrl), ladder = ladderPayload?.data;
  if (ladderPayload.status_code !== 0 || !Array.isArray(ladder)) throw new Error('连板梯队返回异常');
  const upCodes = new Set(pools.limit_up_pool.rows.map(r => r.code));
  const brokenCodes = new Set(pools.open_limit_pool.rows.map(r => r.code));
  if ([...upCodes].some(c => brokenCodes.has(c))) throw new Error('涨停与炸板名单不应重叠');
  for (const group of ladder) {
    if (!Number.isSafeInteger(group.height) || group.height < 1 || !Array.isArray(group.code_list) || group.number !== group.code_list.length ||
        group.code_list.some(r => r.continue_num !== group.height || !upCodes.has(r.code))) throw new Error('连板梯队与当日涨停名单不一致');
  }
  const boardStats = calculateBoardStats(pools.limit_up_pool.total, pools.open_limit_pool.total, ladder, pools.lower_limit_pool.total);
  const official = pools.limit_up_pool.metadata;
  if (official.limit_up_count?.today?.num !== boardStats.limitUp || official.limit_up_count.today.open_num !== boardStats.broken ||
      official.limit_down_count?.today?.num !== boardStats.limitDown || Math.abs(official.limit_up_count.today.rate * 100 - boardStats.sealRatePercent) > 0.001) throw new Error('自算统计与源站汇总不一致');
  const breadth = await fetchBreadth(date); console.log(`涨跌行情: ${breadth.total} 只`);
  const high = await fetchExtremes('cxg', date), low = await fetchExtremes('cxd', date);
  const fetchedAt = new Date().toISOString();
  const summary = { date, fetchedAt, status: official.trade_status,
    board: { ...boardStats, scope: '同花顺涨停复盘默认筛选HS,GEM2STAR；不含北交所，ST及新股采用供应商默认筛选',
      formulas: { sealRate: '收盘涨停家数/(收盘涨停家数+收盘未封住的炸板家数)', breakRate: '炸板家数/(涨停家数+炸板家数)', height: '连续涨停交易日数（首板=1），不使用几天几板中的累计板数' } },
    breadth: { ...calculateBreadth(breadth.rows), total: breadth.total, scope: '东财沪深京A股，含ST；剔除无成交、价格或涨跌幅缺失者。比值=上涨家数/下跌家数，平盘不计入分母' },
    extremes: { high: high.rows.length, low: low.rows.length, scope: '同花顺一年新高/新低榜board=2，含ST；沿用原站样本、复权和等值处理，非独立复算严格52周突破',
      sourceHigh: high.pages[0].url, sourceLow: low.pages[0].url },
    sources: { boards: 'https://data.10jqka.com.cn/datacenterph/limitup/limtupInfo.html', breadth: 'https://data.eastmoney.com/xuangu/', highs: high.pages[0].url, lows: low.pages[0].url } };
  const dir = join(resolve(values.out), `${date}_${fetchedAt.replaceAll(/[:.]/g, '-')}`);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'summary.json'), JSON.stringify(summary, null, 2));
  await writeFile(join(dir, 'raw.json'), JSON.stringify({ pools, ladder: { url: ladderUrl.href, response: ladderPayload }, breadth, high, low }, null, 2));
  const metrics = [
    ['涨停家数', boardStats.limitUp, '家', summary.board.scope], ['跌停家数', boardStats.limitDown, '家', summary.board.scope],
    ['封板率', boardStats.sealRatePercent, '%', summary.board.scope], ['炸板率', boardStats.breakRatePercent, '%', summary.board.scope],
    ['炸板家数', boardStats.broken, '家', summary.board.scope], ['连板高度', boardStats.consecutiveHeight, '板', summary.board.scope],
    ['上涨家数', summary.breadth.up, '家', summary.breadth.scope], ['下跌家数', summary.breadth.down, '家', summary.breadth.scope],
    ['平盘家数', summary.breadth.flat, '家', summary.breadth.scope], ['涨跌家数比', summary.breadth.ratio, '倍', summary.breadth.scope],
    ['一年新高家数', summary.extremes.high, '家', summary.extremes.scope], ['一年新低家数', summary.extremes.low, '家', summary.extremes.scope],
  ];
  await writeFile(join(dir, 'summary.csv'), csv(['日期', '指标', '数值', '单位', '统计范围及口径'], metrics.map(r => [date, ...r])));
  for (const [kind, pool] of Object.entries(pools)) await writeFile(join(dir, `${kind}.csv`), csv(['日期', '代码', '名称', '涨跌幅(%)', '几天几板(不等同连续涨停)', '最新价(元)'], pool.rows.map(r => [date, r.code, r.name, r.change_rate, r.high_days, r.latest])));
  await writeFile(join(dir, 'ladder.csv'), csv(['日期', '连续涨停高度', '代码', '名称'], ladder.flatMap(g => g.code_list.map(r => [date, g.height, r.code, r.name]))));
  await writeFile(join(dir, 'breadth.csv'), csv(['日期', '证券代码', '名称', '最新价(元)', '涨跌幅(%)', '成交金额(元)'], breadth.rows.map(r => [date, r.SECUCODE, r.SECURITY_NAME_ABBR, r.NEW_PRICE, r.CHANGE_RATE, r.DEAL_AMOUNT])));
  for (const [name, result] of [['year_high', high], ['year_low', low]]) await writeFile(join(dir, `${name}.csv`), csv(['日期', '代码', '名称', '涨跌幅', '换手率', '最新价', '前期极值', '前期极值日期'], result.rows.map(r => [date, r.code, r.name, r.changeRate, r.turnover, r.price, r.priorExtreme, r.priorDate])));
  console.log(JSON.stringify(summary, null, 2)); console.log(`已保存 ${dir}`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch(error => { console.error(error.message); process.exitCode = 1; });
