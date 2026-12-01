import { fetchBoards, createRequester, ENDPOINTS } from './fetch-eastmoney.mjs';
import { normalizeBoard } from './sync-dashboard-data.mjs';
import { fetchPool, fetchExtremes, calculateBreadth, calculateBoardStats, request } from './fetch-sentiment.mjs';
import { fetchLiveBreadth, LIVE_ENDPOINT } from './fetch-live-breadth.mjs';
import { fetchIndustrySummary, fetchMarketBreadth } from './fetch-quote-summary.mjs';

const boardRequest = createRequester({ endpoints: [LIVE_ENDPOINT, ...ENDPOINTS], timeout: 5000 });
const fetchSimpleIndustry = (type, options) => fetchBoards(type, { ...options, get: async (url, type, period) => (await boardRequest(url, type, period)).payload });

export const SIMPLE_MODULES = [
  ['industry', '行业当日资金'], ['limits', '涨跌停、炸板与连板'],
  ['breadth', '上涨下跌家数'], ['high', '一年新高名单'],
];

export async function fetchSimpleLimits(date, { pool = fetchPool, get = request } = {}) {
  const url = new URL('https://data.10jqka.com.cn/dataapi/limit_up/continuous_limit_up');
  url.search = new URLSearchParams({ date: date.replaceAll('-', ''), filter: 'HS,GEM2STAR' });
  const [up, down, broken, payload] = await Promise.all([
    pool('limit_up_pool', date), pool('lower_limit_pool', date), pool('open_limit_pool', date), get(url),
  ]);
  const ladder = payload?.data;
  if (payload?.status_code !== 0 || !Array.isArray(ladder)) throw new Error('连板梯队返回异常');
  const upCodes = new Set(up.rows.map(r => r.code));
  if (broken.rows.some(r => upCodes.has(r.code))) throw new Error('涨停与炸板名单不应重叠');
  const ladderCodes = new Set();
  for (const group of ladder) {
    if (!Number.isSafeInteger(group.height) || group.height < 1 || !Array.isArray(group.code_list) || group.number !== group.code_list.length ||
        group.code_list.some(r => r.continue_num !== group.height || !upCodes.has(r.code) || ladderCodes.has(r.code))) throw new Error('连板梯队与当日涨停名单不一致');
    for (const row of group.code_list) {
      if (ladderCodes.has(row.code)) throw new Error('连板梯队代码重复');
      ladderCodes.add(row.code);
    }
  }
  const board = calculateBoardStats(up.total, broken.total, ladder, down.total), official = up.metadata;
  if (official.limit_up_count?.today?.num !== board.limitUp || official.limit_up_count.today.open_num !== board.broken ||
      official.limit_down_count?.today?.num !== board.limitDown ||
      board.sealRatePercent !== null && (!Number.isFinite(official.limit_up_count.today.rate) || Math.abs(official.limit_up_count.today.rate * 100 - board.sealRatePercent) > 0.001)) throw new Error('自算统计与源站汇总不一致');
  return { board: { ...board, date }, ladder };
}

// Only collect intraday fields rendered by the simple page. Daily financing/ETF
// figures come from the full snapshot, retaining their actual disclosure dates.
export async function collectSimple({ baseline, previous, modules, now = new Date(), sources = {} }) {
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const patch = previous?.baseBuiltAt === baseline.builtAt ? structuredClone(previous) : { baseBuiltAt: baseline.builtAt };
  const jobs = [
    async () => {
      let result;
      if (sources.boards) result = await sources.boards('industry', { period: 'today' });
      else {
        try { result = await fetchIndustrySummary(patch.industry || baseline.boards.industry.today, date); }
        catch { result = await fetchSimpleIndustry('industry', { period: 'today' }); }
      }
      const board = normalizeBoard(result);
      if (board.dates.length !== 1 || board.dates[0] !== date) throw new Error(`行业资金日期不符: ${board.dates.join('/')}`);
      patch.industry = { ...board, source: result.source, universeDates: result.universeDates };
    },
    async () => { patch.limits = await (sources.limits || fetchSimpleLimits)(date); },
    async () => {
      let result;
      if (sources.breadth) result = await sources.breadth(date);
      else {
        try { result = await fetchMarketBreadth(date); }
        catch { result = await fetchLiveBreadth(date); }
      }
      patch.breadth = { ...(result.counts || calculateBreadth(result.rows)), total: result.total, date, scope: result.source, quoteAt: result.quoteAt, method: result.method };
    },
    async () => {
      const result = await (sources.high || fetchExtremes)('cxg', date, { allowPreviousDate: true });
      patch.high = { rows: result.rows, date: result.date };
      return `最新披露 ${result.date}（日度榜单，非盘中新高统计）`;
    },
  ];
  // Keep unrelated providers independent: one stale/failing source cannot block
  // successful cards. Promise.allSettled waits for every collection to finish.
  await Promise.allSettled(jobs.map(async (job, index) => {
    const module = modules[index]; module.status = 'running'; module.message = '正在采集简易版所需数据';
    try { const message = await job(); module.status = 'succeeded'; module.message = message || '已更新'; }
    catch (error) {
      module.status = 'failed'; module.detail = error.detail || error.message;
      module.message = /fetch failed|UND_ERR|ECONN|连接|接口请求失败/.test(module.detail)
        ? '行情连接暂时中断；保留上次成功数据，下次采集时重试'
        : `${error.message.slice(0, 120)}；保留该项上次数据`;
    }
  }));
  if (!modules.some(module => module.status === 'succeeded')) throw new Error('简易版来源均未更新，保留上次快照');
  patch.builtAt = now.toISOString();
  patch.collection = Object.fromEntries(modules.map(module => [module.key, { status: module.status, message: module.message }]));
  return patch;
}
