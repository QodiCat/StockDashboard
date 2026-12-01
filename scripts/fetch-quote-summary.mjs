import { LIVE_ENDPOINT } from './fetch-live-breadth.mjs';

const endpoints = [LIVE_ENDPOINT, 'https://push2.eastmoney.com', 'https://82.push2.eastmoney.com'];
const dateInShanghai = value => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(value);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function requestQuoteSummary(url, { fetcher = fetch, wait = sleep, timeout = 5000 } = {}) {
  const errors = [];
  // A fresh connection and one retry on the primary host handle dropped sockets;
  // alternate hosts are bounded so retries cannot accumulate across auto jobs.
  for (const [attempt, host] of [endpoints[0], ...endpoints].entries()) {
    const candidate = new URL(url); candidate.host = new URL(host).host;
    try {
      const response = await fetcher(candidate, { signal: AbortSignal.timeout(timeout), headers: {
        'User-Agent': 'Mozilla/5.0', Referer: 'https://quote.eastmoney.com/', Connection: 'close',
      } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      if (payload?.rc !== 0 || !Array.isArray(payload.data?.diff)) throw new Error('行情响应异常');
      return payload;
    } catch (error) {
      errors.push(`${candidate.hostname}: ${error.cause?.code || error.code || error.message}`);
      if (attempt < 3) await wait(250 * (attempt + 1));
    }
  }
  const error = new Error('行情连接暂时不可用，重试及备用节点均未恢复');
  error.detail = errors.join('；');
  throw error;
}

function quoteUrl(secids, fields) {
  const url = new URL('/api/qt/ulist.np/get', LIVE_ENDPOINT);
  url.search = new URLSearchParams({ secids: secids.join(','), fields: fields.join(','), fltt: '2', invt: '2' });
  return url;
}

function validateTime(timestamp, date, now) {
  if (!Number.isFinite(timestamp) || timestamp <= 0) throw new Error('行情时间缺失');
  const quoteAt = new Date(timestamp * 1000);
  if (dateInShanghai(quoteAt) !== date) throw new Error('行情日期不符，保留上次数据');
  // Off-session snapshots legitimately keep their last trading timestamp.
  const minutes = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', hourCycle: 'h23' }).format(now)) * 60 +
    Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', minute: '2-digit' }).format(now));
  const open = minutes >= 570 && minutes < 690 || minutes >= 780 && minutes < 900;
  if (timestamp * 1000 - now.getTime() > 60_000 || open && now.getTime() - timestamp * 1000 > 120_000) throw new Error('行情已延迟，保留上次数据');
  return quoteAt.toISOString();
}

// These are the publisher's market-level up/down/flat counts carried by its
// Shanghai A, Shenzhen A and Beijing quote records. They are not index returns
// or a count of the 50 index constituents. The BJ response covers the market.
export async function fetchMarketBreadth(date, { get = requestQuoteSummary, now = new Date() } = {}) {
  const keys = ['1.000002', '0.399107', '0.899050'];
  const payload = await get(quoteUrl(keys, ['f12', 'f13', 'f14', 'f104', 'f105', 'f106', 'f124']));
  const rows = payload.data?.diff;
  if (!Array.isArray(rows) || rows.length !== keys.length) throw new Error('市场汇总缺少沪A、深A或北交所');
  const quotes = new Map();
  for (const row of rows) {
    const key = `${row.f13}.${row.f12}`;
    if (!keys.includes(key) || quotes.has(key)) throw new Error('市场汇总范围异常或重复');
    if (![row.f104, row.f105, row.f106].every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error('市场涨跌家数字段异常');
    const total = row.f104 + row.f105 + row.f106;
    // Reject constituent-only responses or a changed endpoint definition.
    if (total < (key === '0.899050' ? 100 : 1000)) throw new Error('市场汇总范围不足，未采用指数成份股家数');
    validateTime(row.f124, date, now);
    quotes.set(key, row);
  }
  const counts = rows.reduce((sum, row) => ({ up: sum.up + row.f104, down: sum.down + row.f105, flat: sum.flat + row.f106 }), { up: 0, down: 0, flat: 0 });
  const quoteAt = new Date(Math.min(...rows.map(row => row.f124)) * 1000).toISOString();
  return { counts: { ...counts, excluded: null, ratio: counts.down ? counts.up / counts.down : null }, total: counts.up + counts.down + counts.flat,
    quoteAt, source: '东方财富沪A、深A、北交所市场涨跌汇总（含ST）；汇总接口不披露未纳入家数', method: 'market-summary' };
}

export async function fetchIndustrySummary(universe, date, { get = requestQuoteSummary, now = new Date() } = {}) {
  const codes = universe?.rows?.map(row => row.code);
  if (!codes?.length || new Set(codes).size !== codes.length || codes.some(code => !/^BK\d+$/.test(code))) throw new Error('缺少完整的已知行业列表');
  const payload = await get(quoteUrl(codes.map(code => `90.${code}`), ['f12', 'f13', 'f14', 'f62', 'f124']));
  const rows = payload.data?.diff, seen = new Set();
  if (!Array.isArray(rows) || rows.length !== codes.length) throw new Error('行业批量行情不完整');
  for (const row of rows) {
    if (row.f13 !== 90 || !codes.includes(row.f12) || seen.has(row.f12) || typeof row.f14 !== 'string' || !Number.isFinite(row.f62)) throw new Error('行业行情范围、代码或资金字段异常');
    validateTime(row.f124, date, now); seen.add(row.f12);
  }
  return { type: 'industry', period: 'today', total: rows.length, rows, pages: [{ fetchedAt: now.toISOString() }],
    source: `东方财富批量行情 · 已知${codes.length}个行业`, universeDates: universe.dates || [] };
}
