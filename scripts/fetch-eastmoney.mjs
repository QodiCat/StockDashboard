import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

// Parameters and field mapping from https://data.eastmoney.com/newstatic/js/bkzj/list.js
export const TYPES = {
  industry: { name: '行业', page: 'hy', filter: 'm:90 s:4' },
  concept: { name: '概念', page: 'gn', filter: 'm:90 t:3' },
  region: { name: '地域', page: 'dy', filter: 'm:90 t:1' },
};
export const FIELDS = {
  f12: '板块代码', f14: '板块名称', f3: '今日涨跌幅(%)',
  f62: '主力净流入(元)', f184: '主力净流入占比(%)',
  f66: '超大单净流入(元)', f69: '超大单净流入占比(%)',
  f72: '大单净流入(元)', f75: '大单净流入占比(%)',
  f78: '中单净流入(元)', f81: '中单净流入占比(%)',
  f84: '小单净流入(元)', f87: '小单净流入占比(%)',
  f204: '主力净流入最大股',
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const shanghai = date => new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
}).format(date);

export function buildUrl(type, page) {
  if (!TYPES[type]) throw new Error(`未知板块类型: ${type}`);
  const url = new URL('https://push2.eastmoney.com/api/qt/clist/get');
  url.search = new URLSearchParams({
    pn: String(page), pz: '100', po: '1', np: '1', fltt: '2', invt: '2',
    fid: 'f62', fs: TYPES[type].filter, stat: '1',
    fields: [...Object.keys(FIELDS), 'f124', 'f1', 'f13'].join(','),
    ut: '8dec03ba335b81bf4ebdf7b29ec27d15',
  }).toString();
  return url;
}

export function parsePage(payload) {
  if (payload?.rc !== 0 || !payload.data ||
      !Number.isSafeInteger(payload.data.total) || payload.data.total < 0) {
    throw new Error(`接口返回异常或没有数据 (rc=${payload?.rc ?? '缺失'})`);
  }
  const { total, diff } = payload.data;
  if (!diff || typeof diff !== 'object') throw new Error('接口缺少 data.diff');
  const rows = Array.isArray(diff) ? diff : Object.values(diff);
  for (const row of rows) {
    if (!row || typeof row.f12 !== 'string' || typeof row.f14 !== 'string' ||
        !Object.hasOwn(row, 'f62')) throw new Error('板块字段结构发生变化');
  }
  return { total, rows };
}

export const ENDPOINTS = ['https://push2.eastmoney.com', 'https://82.push2.eastmoney.com'];

// Keep the working node for subsequent pages and board types in this run.
export function createRequester({
  fetchImpl = fetch, timeout = 15000, attempts = 3, retryDelay = 1000,
  onRetry = message => console.error(message),
} = {}) {
  let preferred = 0;
  return async (url, type) => {
    const failures = [];
    for (let attempt = 0; attempt < attempts; attempt++) {
      const index = (preferred + attempt) % ENDPOINTS.length;
      const candidate = new URL(url);
      candidate.host = new URL(ENDPOINTS[index]).host;
      try {
        const response = await fetchImpl(candidate, {
          signal: AbortSignal.timeout(timeout),
          headers: {
            'User-Agent': 'Mozilla/5.0',
            Referer: `https://data.eastmoney.com/bkzj/${TYPES[type].page}.html`,
            Accept: 'application/json',
          },
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const payload = await response.json();
        parsePage(payload);
        preferred = index;
        return { payload, url: candidate.href };
      } catch (error) {
        // Codes describe network failures without printing proxy credentials or query strings.
        const reason = error.cause?.code ?? error.code ?? error.message;
        failures.push(`${candidate.hostname}: ${reason}`);
        if (attempt < attempts - 1) {
          const next = new URL(ENDPOINTS[(preferred + attempt + 1) % ENDPOINTS.length]).hostname;
          onRetry(`${candidate.hostname} 请求失败 (${reason})，切换至 ${next}，第 ${attempt + 2}/${attempts} 次尝试……`);
          await sleep(retryDelay * (attempt + 1));
        }
      }
    }
    throw new Error(`接口请求失败: ${failures.join('；')}。请检查本机网络、防火墙或代理设置，确认可访问上述数据节点。`);
  };
}
const request = createRequester();

export async function fetchBoards(type, { limit = 0, delay = 1000, get } = {}) {
  if (!TYPES[type]) throw new Error(`未知板块类型: ${type}`);
  const rows = [], pages = [], seen = new Set();
  let expected;
  // Stop according to the actual total, including servers that cap page size.
  for (let pn = 1; pn <= 1000; pn++) {
    if (pn > 1) await sleep(delay);
    const url = buildUrl(type, pn);
    const response = get ? { payload: await get(url, type), url: url.href } : await request(url, type);
    const { payload } = response;
    const page = parsePage(payload);
    expected ??= page.total;
    if (expected !== page.total) throw new Error('抓取期间板块总数变化，请重新运行');
    pages.push({ url: response.url, fetchedAt: shanghai(new Date()), response: payload });
    if (!expected) throw new Error('接口返回 0 条板块数据，请稍后重试');
    if (!page.rows.length) throw new Error(`分页提前结束: ${rows.length}/${expected}`);
    for (const row of page.rows) {
      if (seen.has(row.f12)) throw new Error(`分页出现重复板块 ${row.f12}，请重新运行`);
      seen.add(row.f12);
      rows.push(row);
    }
    const target = limit ? Math.min(limit, expected) : expected;
    if (rows.length >= target) return { type, total: expected, rows: rows.slice(0, target), pages };
  }
  throw new Error('超过分页上限，未保存不完整数据');
}

export function toCsv(result) {
  const cell = value => {
    let text = value == null || value === '-' ? '' : String(value);
    // Avoid treating upstream text as an Excel formula; keep negative numbers numeric.
    if (typeof value === 'string' && /^[\s]*[=+\-@]/.test(text)) text = `'${text}`;
    return `"${text.replaceAll('"', '""')}"`;
  };
  const header = ['板块类型', ...Object.values(FIELDS), '数据更新时间(北京时间)', '抓取时间(北京时间)'];
  const fetchedAt = result.pages.at(-1).fetchedAt;
  const lines = result.rows.map(row => [TYPES[result.type].name,
    ...Object.keys(FIELDS).map(key => row[key]),
    typeof row.f124 === 'number' && row.f124 > 0 ? shanghai(new Date(row.f124 * 1000)) : '', fetchedAt,
  ]);
  return '\uFEFF' + [header, ...lines].map(line => line.map(cell).join(',')).join('\r\n') + '\r\n';
}

async function main() {
  const { values } = parseArgs({ options: {
    type: { type: 'string', default: 'all' },
    limit: { type: 'string', default: '0' },
    out: { type: 'string', default: 'data/eastmoney' },
    help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) {
    console.log('用法: node scripts/fetch-eastmoney.mjs [--type all|industry|concept|region] [--limit 10] [--out data/eastmoney]\n默认抓取三类板块全部当日数据；--limit 0 表示全部。需要 Node.js 22 或更新版本。');
    return;
  }
  const types = values.type === 'all' ? Object.keys(TYPES) : [values.type];
  const limit = Number(values.limit);
  if (types.some(t => !TYPES[t])) throw new Error('--type 必须为 all、industry、concept 或 region');
  if (!Number.isSafeInteger(limit) || limit < 0) throw new Error('--limit 必须为非负整数');
  let directory;
  for (const type of types) {
    console.log(`正在抓取${TYPES[type].name}板块……`);
    try {
      const result = await fetchBoards(type, { limit });
      // Create an isolated run directory only after the first successful fetch.
      directory ??= join(resolve(values.out), new Date().toISOString().replaceAll(/[:.]/g, '-'));
      await mkdir(directory, { recursive: true });
      const base = join(directory, type);
      await writeFile(`${base}.json`, JSON.stringify(result, null, 2), 'utf8');
      await writeFile(`${base}.csv`, toCsv(result), 'utf8');
      console.log(`${TYPES[type].name}: ${result.rows.length}/${result.total} 条，已保存 ${base}.csv`);
    } catch (error) {
      process.exitCode = 1;
      console.error(`${TYPES[type].name}抓取失败：${error.message}`);
    }
    if (type !== types.at(-1)) await sleep(1000);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
