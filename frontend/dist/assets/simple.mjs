import { simpleSummary, collectionIntervalMs, mergeSimpleSnapshot } from './simple-model.mjs';
import { attachDashboardUpdate } from './dashboard-update.mjs';
import { format } from './margin-model.mjs';

const $ = selector => document.querySelector(selector);
const value = (n, suffix = '') => typeof n === 'number' && Number.isFinite(n) ? `${n.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}${suffix}` : '—';
const sign = n => n > 0 ? 'positive' : n < 0 ? 'negative' : 'neutral';
const signedAmount = n => `${n > 0 ? '+' : ''}${format(n)}`;
const dateTime = date => new Date(date).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
let snapshot, loading;
function node(tag, text, className) { const el = document.createElement(tag); el.textContent = text; if (className) el.className = className; return el; }
function ranking(id, rows, name, code, number, display, empty = '当前没有符合条件的记录') {
  const target = $(id);
  if (!rows.length) { target.replaceChildren(node('li', empty, 'empty')); return; }
  target.replaceChildren(...rows.map((row, i) => {
    const li = document.createElement('li');
    const label = node('span', name(row), 'rank-name'); label.title = `${name(row)} ${code(row)}`;
    li.append(node('span', i + 1, 'rank-index'), label, node('span', code(row), 'rank-code'), node('span', display(number(row)), `rank-value ${sign(number(row))}`));
    return li;
  }));
}
function render(data) {
  const model = simpleSummary(data), s = model.sentiment;
  const sourceNote = (id, text, key) => {
    const stale = data.simpleCollection?.[key]?.status === 'failed', el = $(id);
    el.textContent = `${text}${stale ? ' · 本次更新失败，显示上次成功数据' : ''}`;
    el.classList.toggle('stale', stale);
  };
  const limitDate = s.board.date || s.date, breadthDate = s.breadth.date || s.date, highDate = s.extremes.highDate || s.date;
  $('#snapshot-time').textContent = `涨跌停 ${limitDate} · 快照 ${dateTime(data.builtAt)}`;
  $('#margin-balance').textContent = format(model.margin.RZYE);
  $('#margin-date').textContent = `披露 ${model.margin.DIM_DATE.slice(0, 10)}`;
  $('#buy-ratio').textContent = value(model.ratio.value, '%');
  $('#ratio-date').textContent = model.ratio.value === null ? '缺同日成交额' : `${model.ratio.date} · 沪深京`;
  $('#buy-ratio').title = model.ratio.method || model.ratio.reason;
  $('#etf-flow').textContent = format(model.flow?.value);
  $('#etf-flow').className = sign(model.flow?.value);
  $('#flow-coverage').textContent = model.flow ? `${model.flowDate} · ${model.flow.covered}/${model.flow.total}只${model.flow.complete ? '' : ' · 部分合计'}` : '等待同日净值匹配';
  for (const [id, n] of [['limit-up', s.board.limitUp], ['limit-down', s.board.limitDown], ['up-count', s.breadth.up], ['down-count', s.breadth.down]]) $(`#${id}`).textContent = value(n);
  sourceNote('#limit-scope', `${limitDate} · 默认沪深股池，不含北交所`, 'limits');
  const quoteTime = s.breadth.quoteAt ? new Date(s.breadth.quoteAt).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '';
  sourceNote('#breadth-note', `${breadthDate}${quoteTime ? ` ${quoteTime}` : ''} · 沪深京A股，含ST · 平盘 ${value(s.breadth.flat)} 家${s.breadth.method === 'market-summary' ? ' · 市场汇总' : ` · 未纳入 ${value(s.breadth.excluded)} 家`}`, 'breadth');
  $('#breadth-note').title = s.breadth.scope || '';
  $('#break-rate').textContent = value(s.board.breakRatePercent, '%');
  $('#break-detail').textContent = `${limitDate} · 炸板 ${s.board.broken} 只 / 触板 ${s.board.touched} 只`;
  ranking('#etf-leaders', model.leaders, r => r.name, r => r.code, r => r.amount, signedAmount, data.etfFlow ? '当日已匹配样本无正向估算净流入' : '暂无可计算的同日基金净值');
  $('#etf-leaders-note').textContent = `${model.flowDate} · 单日估算，已匹配净值样本`;
  ranking('#board-leaders', model.boardLeaders, r => r.name, r => r.code, r => r.mainFlow, signedAmount);
  const industry = data.boards.industry.today;
  const industryTime = Math.max(...industry.rows.map(row => row.updatedAt || 0));
  sourceNote('#board-leaders-note', `${model.boardDates.join(' / ') || '日期缺失'}${industryTime ? ` ${new Date(industryTime * 1000).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}` : ''} · 行业主力净流入${industry.source ? `（已知${industry.rows.length}行业）` : ''}`, 'industry');
  $('#board-leaders-note').title = industry.source || '';
  ranking('#continuous-etf', model.continuous, r => r.name, r => r.code, r => r.amount, signedAmount, '暂无连续5日均为正的完整估算样本');
  $('#continuous-note').textContent = `截至 ${model.flowDate} · 连续5个披露日为正，按5日合计排序`;
  const ladder = $('#ladder');
  ladder.replaceChildren(...model.ladder.map(group => {
    const row = node('div', '', 'ladder-row'), stocks = node('div', '', 'ladder-stocks');
    for (const stock of group.code_list.slice(0, 4)) { const chip = node('span', stock.name, 'stock-chip'); chip.append(node('small', stock.code)); stocks.append(chip); }
    if (group.code_list.length > 4) stocks.append(node('span', `等${group.number}家`, 'ladder-more'));
    row.append(node('span', `${group.height}板`, 'ladder-label'), stocks); return row;
  }));
  if (!model.ladder.length) ladder.append(node('p', '当日没有3板及以上梯队', 'empty'));
  const maxCount = Math.max(1, ...model.distribution.map(g => g.count));
  $('#distribution').replaceChildren(...model.distribution.map(group => {
    const row = node('div', '', 'distribution-row'), track = node('div', '', 'bar-track'), fill = node('div', '', 'bar-fill'), count = node('span', value(group.count), 'distribution-count');
    fill.style.width = `${group.count / maxCount * 100}%`; track.append(fill); count.append(node('small', '只'));
    row.append(node('span', group.height === 1 ? '首板' : `${group.height}板`, 'distribution-label'), track, count); return row;
  }));
  ranking('#year-highs', model.highs, r => r.name, r => r.code, r => r.rate, n => `${n > 0 ? '+' : ''}${value(n, '%')}`, '当日一年新高榜无记录');
  $('#dates-note').textContent = `数据日期：涨跌停/连板 ${limitDate} · 涨跌家数 ${breadthDate} · 一年新高 ${highDate} · 板块 ${model.boardDates.join('/')} · 两融 ${model.margin.DIM_DATE.slice(0, 10)} · ETF ${model.flowDate}`;
  $('#year-highs-note').textContent = `${highDate} · 最新披露日度榜单（非盘中统计），按该日涨幅排序，含ST`;
}
async function load() {
  if (loading) return loading;
  loading = (async () => {
    try {
      const options = () => ({ cache: 'no-store', signal: AbortSignal.timeout(15000) });
      const [response, patch] = await Promise.all([
        fetch('data/dashboard.json', options()),
        fetch('data/simple-dashboard.json', options()).then(response => response.ok ? response.json() : null).catch(() => null),
      ]);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = mergeSimpleSnapshot(await response.json(), patch);
      if (!data.sentiment?.details || !data.boards?.industry?.today || !data.marginOverview?.rows?.all) throw new Error('快照数据不完整');
      render(data); snapshot = data;
      $('#load-status').textContent = '自动采集仅更新本页盘中数据；融资及ETF日度指标沿用最近一次全量快照，手动刷新可更新。各项保留实际日期。';
      $('#load-status').classList.remove('error'); return true;
    } catch (error) {
      $('#load-status').textContent = `加载失败：${error.message}。${snapshot ? '继续显示上次数据。' : '请通过本地看板服务打开。'}`;
      $('#load-status').classList.add('error'); return false;
    }
  })();
  try { return await loading; } finally { loading = null; }
}

await load();
const updater = attachDashboardUpdate({ onComplete: load });
const auto = $('#auto-update');
let next = 0, activeInterval = null;
try { auto.checked = localStorage.getItem('simple-dashboard-auto') === 'true'; } catch {}
auto.onchange = () => { activeInterval = null; try { localStorage.setItem('simple-dashboard-auto', String(auto.checked)); } catch {} tick(); };
function tick() {
  if (!auto.checked) { $('#auto-status').textContent = '自动已关闭'; activeInterval = null; return; }
  const now = new Date(), interval = collectionIntervalMs(now);
  if (interval === null) { $('#auto-status').textContent = '非采集时段，暂停'; activeInterval = null; return; }
  if (interval !== activeInterval) { activeInterval = interval; next = now.getTime() + interval; }
  if (updater.isBusy()) { $('#auto-status').textContent = `每${interval / 1000}秒 · 采集中，等待完成`; return; }
  const seconds = Math.max(0, Math.ceil((next - now.getTime()) / 1000));
  $('#auto-status').textContent = `每${interval / 1000}秒 · 下次 ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  if (seconds === 0) { next = now.getTime() + interval; void updater.start('simple'); }
}
tick();
let clock = setInterval(tick, 1000);
window.addEventListener('pagehide', () => clearInterval(clock));
window.addEventListener('pageshow', event => { if (event.persisted) { clock = setInterval(tick, 1000); void load(); } });
