import { readFile, readdir, mkdir, writeFile, copyFile, rename } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PERIODS, TYPES } from './fetch-eastmoney.mjs';
import { applyDerived } from './derived-model.mjs';

const json = async path => JSON.parse(await readFile(path, 'utf8'));
async function latestRun(root, required) {
  const entries = (await readdir(root, { withFileTypes: true })).filter(e => e.isDirectory() && /^\d{4}-/.test(e.name)).map(e => e.name).sort().reverse();
  for (const name of entries) {
    const dir = join(root, name), files = new Set(await readdir(dir));
    if (required.every(file => files.has(file))) return dir;
  }
  throw new Error(`未找到完整数据: ${root}。请先运行对应抓取脚本。`);
}
export function normalizeBoard(result) {
  const config = PERIODS[result.period ?? 'today'];
  if (!config || result.rows.length !== result.total) throw new Error('板块快照不完整');
  const keys = Object.keys(config.fields);
  const rows = result.rows.map(row => ({ code: row.f12, name: row.f14, changeRate: row[keys[2]],
    mainFlow: row[keys[3]], mainRatio: row[keys[4]], superLargeFlow: row[keys[5]], largeFlow: row[keys[7]],
    mediumFlow: row[keys[9]], smallFlow: row[keys[11]], leadingStock: row[keys[13]], updatedAt: row.f124 }));
  const dates = [...new Set(rows.filter(r => Number.isFinite(r.updatedAt) && r.updatedAt > 0).map(r =>
    new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(r.updatedAt * 1000))))].sort();
  return { type: result.type, name: TYPES[result.type].name, period: result.period ?? 'today', total: result.total,
    dates, fetchedAt: result.pages.at(-1).fetchedAt, rows };
}
export async function syncDashboard({ root = process.cwd(), modules = null } = {}) {
  const dest = resolve(root, 'frontend/dist/data'), downloads = join(dest, 'downloads');
  await mkdir(downloads, { recursive: true });
  const previous = modules ? await json(join(dest, 'dashboard.json')) : null;
  const includes = key => !modules || modules.includes(key);
  const boardFiles = Object.keys(TYPES).flatMap(type => Object.keys(PERIODS).map(period => `${type}${period === 'today' ? '' : `-${period}`}.json`));
  const boardRun = includes('boards') ? await latestRun(resolve(root, 'data/eastmoney'), boardFiles) : null;
  const etfRun = includes('etf') ? await latestRun(resolve(root, 'data/sse-etf'), ['indicators.json', 'latest.csv', 'history.csv']) : null;
  const moodRun = includes('sentiment') ? await latestRun(resolve(root, 'data/sentiment'), ['summary.json', 'raw.json', 'summary.csv']) : null;
  const boards = boardRun ? {} : previous.boards;
  for (const file of boardRun ? boardFiles : []) {
    const normalized = normalizeBoard(await json(join(boardRun, file)));
    (boards[normalized.type] ??= {})[normalized.period] = normalized;
    await copyFile(join(boardRun, file.replace('.json', '.csv')), join(downloads, `board-${file.replace('.json', '.csv')}`));
  }
  const etf = etfRun ? await json(join(etfRun, 'indicators.json')) : previous.etf;
  const summary = moodRun ? await json(join(moodRun, 'summary.json')) : null, raw = moodRun ? await json(join(moodRun, 'raw.json')) : null;
  const sentiment = moodRun ? { ...summary, details: { limitUp: raw.pools.limit_up_pool.rows, limitDown: raw.pools.lower_limit_pool.rows,
    broken: raw.pools.open_limit_pool.rows, ladder: raw.ladder.response.data,
    high: raw.high.rows, low: raw.low.rows } } : previous.sentiment;
  for (const file of etfRun ? ['latest.csv', 'history.csv'] : []) await copyFile(join(etfRun, file), join(downloads, `etf-${file}`));
  for (const file of moodRun ? ['summary.csv', 'limit_up_pool.csv', 'lower_limit_pool.csv', 'open_limit_pool.csv', 'ladder.csv', 'breadth.csv', 'year_high.csv', 'year_low.csv'] : []) {
    await copyFile(join(moodRun, file), join(downloads, `sentiment-${file}`));
  }
  const margin = await json(join(dest, 'latest.json'));
  const snapshot = { builtAt: new Date().toISOString(), boards, etf, sentiment,
    marginOverview: { fetchedAt: margin.fetchedAt, rows: Object.fromEntries(Object.entries(margin.markets).map(([key, value]) => [key, value.rows[0]])) },
  };
  let derived;
  try { derived = await json(join(dest, 'derived-metrics.json')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  applyDerived(snapshot, derived);
  await writeFile(join(dest, 'dashboard.json.tmp'), JSON.stringify(snapshot));
  await rename(join(dest, 'dashboard.json.tmp'), join(dest, 'dashboard.json'));
  console.log(`已同步9组板块、${etf.rows.length}只ETF、${sentiment.date}情绪指标和两融概况到前端。`);
  return snapshot;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) syncDashboard().catch(e => { console.error(e.message); process.exitCode = 1; });
