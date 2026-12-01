// Market filter and field meanings follow the publisher's quote-center bundle:
// https://quote.eastmoney.com/center/static/build/index.js (hs_a_board).
export const A_SHARE_FILTER = 'm:0 t:6 f:!2,m:0 t:80 f:!2,m:1 t:2 f:!2,m:1 t:23 f:!2,m:0 t:81 s:262144 f:!2';
export const LIVE_ENDPOINT = 'https://push2delay.eastmoney.com';
const shanghaiDate = now => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

export function liveBreadthUrl(page) {
  const url = new URL('/api/qt/clist/get', LIVE_ENDPOINT);
  // Sort by code so moving prices do not move stocks between pages.
  url.search = new URLSearchParams({ pn: String(page), pz: '100', po: '1', np: '1', fltt: '2', invt: '2', fid: 'f12',
    fs: A_SHARE_FILTER, fields: 'f2,f3,f6,f12,f13,f14,f124', ut: 'fa5fd1943c7b386f172d6893dbfba10b' });
  return url;
}

async function request(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://quote.eastmoney.com/center/gridlist.html' } });
  if (!response.ok) throw new Error(`盘中行情 HTTP ${response.status}`);
  return response.json();
}

export async function fetchLiveBreadth(date, { get = request, concurrency = 4, now = new Date() } = {}) {
  const parse = payload => {
    const rows = payload?.data?.diff;
    if (payload?.rc !== 0 || !Number.isSafeInteger(payload.data?.total) || payload.data.total < 1 || !rows || typeof rows !== 'object') throw new Error('盘中行情响应异常');
    return { total: payload.data.total, rows: Array.isArray(rows) ? rows : Object.values(rows) };
  };
  const first = parse(await get(liveBreadthUrl(1)));
  if (!first.rows.length || first.rows.length > first.total) throw new Error('盘中行情分页不完整');
  const pages = Math.ceil(first.total / first.rows.length);
  if (pages > 200) throw new Error('盘中行情范围异常');
  const results = [first]; let cursor = 2;
  // Wait for all workers, including on errors, so a later job never overlaps
  // requests left running by this one.
  const workers = await Promise.allSettled(Array.from({ length: Math.min(concurrency, pages - 1) }, async () => {
    while (cursor <= pages) {
      const page = cursor++, result = parse(await get(liveBreadthUrl(page)));
      if (result.total !== first.total || result.rows.length !== Math.min(first.rows.length, first.total - (page - 1) * first.rows.length)) throw new Error('盘中行情总数变化或分页不完整');
      results[page - 1] = result;
    }
  }));
  const failed = workers.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
  const seen = new Set(); let newest = 0;
  const rows = results.flatMap(result => result.rows).map(row => {
    const market = row.f13 === 1 && /^(60|68)/.test(row.f12) ? 'SH' : row.f13 === 0 && /^(00|30)/.test(row.f12) ? 'SZ' : row.f13 === 0 && /^(4|8|92)/.test(row.f12) ? 'BJ' : null;
    if (!market || !/^\d{6}$/.test(row.f12) || seen.has(`${market}.${row.f12}`)) throw new Error('盘中行情证券范围异常或代码重复');
    seen.add(`${market}.${row.f12}`);
    if (typeof row.f6 === 'number' && row.f6 > 0) {
      if (!Number.isFinite(row.f124) || shanghaiDate(new Date(row.f124 * 1000)) !== date) throw new Error('盘中行情日期不符');
      newest = Math.max(newest, row.f124 * 1000);
    }
    return { SECUCODE: `${row.f12}.${market}`, SECURITY_NAME_ABBR: row.f14, NEW_PRICE: row.f2, CHANGE_RATE: row.f3, DEAL_AMOUNT: row.f6 };
  });
  if (rows.length !== first.total || !newest || now.getTime() - newest > 120_000 || newest - now.getTime() > 60_000) throw new Error('盘中行情缺失或已延迟超过2分钟');
  return { rows, total: first.total, source: '东方财富沪深京A股盘中行情列表（含ST），逐股统计', quoteAt: new Date(newest).toISOString() };
}
