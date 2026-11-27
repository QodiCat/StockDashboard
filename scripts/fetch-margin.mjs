import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { MARKETS, buildMarginUrl, parseMarginPage, toMarginCsv } from '../frontend/dist/assets/margin-model.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function request(url) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(20000), headers: {
        'User-Agent': 'Mozilla/5.0', Referer: 'https://data.eastmoney.com/rzrq/sh.html',
      } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      parseMarginPage(payload);
      return payload;
    } catch (error) {
      lastError = error;
      if (attempt < 2) await sleep(1000 * (attempt + 1));
    }
  }
  throw new Error(`融资融券请求失败: ${lastError.cause?.code ?? lastError.message}`);
}
export async function fetchMargin(market, { days = 240, delay = 1000, get = request } = {}) {
  const rows = [], pages = [], seen = new Set();
  let total;
  for (let pn = 1; pn <= 1000; pn++) {
    if (pn > 1) await sleep(delay);
    const url = buildMarginUrl(market, pn, days ? Math.min(days, 500) : 500);
    const payload = await get(url);
    const page = parseMarginPage(payload);
    total ??= page.total;
    if (page.total !== total) throw new Error('抓取期间总数变化，请重新运行');
    const target = days ? Math.min(days, total) : total;
    if (!page.rows.length || !total) throw new Error('融资融券接口没有完整数据');
    pages.push({ url: url.href, response: payload });
    for (const row of page.rows) {
      const date = row.DIM_DATE.slice(0, 10);
      if (seen.has(date)) throw new Error(`分页出现重复日期: ${date}`);
      if (rows.length && row.DIM_DATE >= rows.at(-1).DIM_DATE) throw new Error('融资融券日期排序异常');
      seen.add(date); rows.push(row);
    }
    if (rows.length >= target) return { market, total, rows: rows.slice(0, target), pages };
    if (pn >= page.pages) throw new Error('融资融券分页提前结束');
  }
  throw new Error('超过分页上限');
}
async function main() {
  const { values } = parseArgs({ options: {
    days: { type: 'string', default: '240' }, out: { type: 'string', default: 'data/eastmoney/rzrq' },
    help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) { console.log('用法: node scripts/fetch-margin.mjs [--days 240] [--out data/eastmoney/rzrq]\n抓取全部、沪市、深市、京市，含1/3/5/10日指标。--days 0 抓取全部历史；默认最近240个交易日，并更新前端快照。'); return; }
  const days = Number(values.days);
  if (!Number.isSafeInteger(days) || days < 0) throw new Error('--days 必须为非负整数');
  const fetchedAt = new Date().toISOString();
  const directory = join(resolve(values.out), fetchedAt.replaceAll(/[:.]/g, '-'));
  const markets = {};
  let failed = false;
  for (const market of Object.keys(MARKETS)) {
    console.log(`正在抓取${MARKETS[market].name}融资融券……`);
    try {
      const result = await fetchMargin(market, { days });
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, `${market}.json`), JSON.stringify({ ...result, fetchedAt }, null, 2));
      for (const period of [1, 3, 5, 10]) await writeFile(join(directory, `${market}-${period}d.csv`), toMarginCsv(result.rows, market, period));
      markets[market] = { rows: result.rows, total: result.total };
      console.log(`${MARKETS[market].name}: ${result.rows.length}/${result.total} 条，最新 ${result.rows[0].DIM_DATE.slice(0, 10)}`);
    } catch (error) { failed = true; process.exitCode = 1; console.error(error.message); }
    if (market !== 'bj') await sleep(1000);
  }
  if (failed) throw new Error('部分市场抓取失败，保留上次完整前端快照；已成功市场的数据保存在本次目录。');
  const snapshot = { fetchedAt, source: 'https://data.eastmoney.com/rzrq/sh.html', markets };
  const snapshotPath = resolve('frontend/dist/data/latest.json');
  await mkdir(resolve('frontend/dist/data'), { recursive: true });
  await writeFile(snapshotPath, JSON.stringify(snapshot));
  console.log(`已保存 ${directory}，前端快照已更新。`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
