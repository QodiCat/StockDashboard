import { format } from './margin-model.mjs';
import { finite, signedClass, sortedRows, etfRows, sentimentCards } from './dashboard-model.mjs';
import { attachDashboardUpdate } from './dashboard-update.mjs';
const $ = s => document.querySelector(s);
const state = { data: null, view: location.hash === '#sentiment' ? 'sentiment' : 'funding', board: 'industry', boardPeriod: 'today', boardPage: 0, boardSort: -1, etfPeriod: 1, etfPage: 0, etfSort: -1, emotion: 'limitUp', emotionPage: 0 };
const charts = new Map();
const periods = { today: '今日', '5d': '5日', '10d': '10日' };
const emotionNames = { limitUp: '涨停', limitDown: '跌停', broken: '炸板', high: '一年新高', low: '一年新低' };
const emotionFiles = { limitUp: 'limit_up_pool', limitDown: 'lower_limit_pool', broken: 'open_limit_pool', high: 'year_high', low: 'year_low' };
const numeric = (value, suffix = '') => finite(value) === null ? '—' : `${value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}${suffix}`;
const escapeHtml = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
function textNode(tag, text, cls) { const node = document.createElement(tag); node.textContent = text; if (cls) node.className = cls; return node; }
function cards(target, definitions) {
  $(target).replaceChildren(...definitions.map(d => { const card = document.createElement('div'); card.className = 'stat';
    card.append(textNode('div', d.label, 'stat-label'), textNode('div', d.value, `stat-value ${d.pending ? 'pending' : ''}`), textNode('div', d.foot, 'stat-foot')); return card; }));
}
function table(target, rows, columns, emptyMessage = '没有匹配的记录') {
  if (!rows.length) { const tr = document.createElement('tr'), td = textNode('td', emptyMessage, 'empty-row'); td.colSpan = columns.length; tr.append(td); $(target).replaceChildren(tr); return; }
  $(target).replaceChildren(...rows.map(row => { const tr = document.createElement('tr');
    columns.forEach(column => { const td = textNode('td', column.text(row)); if (column.sign) td.className = signedClass(column.sign(row)); tr.append(td); }); return tr; }));
}
function page(prefix, rows, pageNumber) {
  const pages = Math.max(1, Math.ceil(rows.length / 15));
  $(`#${prefix}-page-info`).textContent = `第 ${pageNumber + 1} / ${pages} 页 · 共 ${rows.length.toLocaleString()} 条`;
  $(`#${prefix}-prev`).disabled = pageNumber === 0; $(`#${prefix}-next`).disabled = pageNumber + 1 >= pages;
  return rows.slice(pageNumber * 15, pageNumber * 15 + 15);
}
function active(selector, key, value) { document.querySelectorAll(selector).forEach(b => { const selected = b.dataset[key] === String(value); b.classList.toggle('active', selected); b.setAttribute('aria-pressed', selected); }); }
function chart(id, option) { const node = $(`#${id}`); if (!node.getBoundingClientRect().width) return;
  const instance = charts.get(id) ?? echarts.init(node); charts.set(id, instance); instance.resize(); instance.setOption({ animation: false, textStyle: { fontFamily: 'Microsoft YaHei, sans-serif', color: '#65768e' }, ...option }, true); }
function fundsOverview() {
  const data = state.data, margin = data.marginOverview.rows.all, board = data.boards.industry.today;
  const ratio = data.availability.financingBuyRatio, flow = data.availability.etfNetInflowAmount;
  const leader = sortedRows(board.rows, 'mainFlow')[0];
  cards('#funding-cards', [
    { label: '主力净流入 · 行业榜首', value: format(leader.mainFlow), foot: `${leader.name} · ${board.dates.join(' / ') || '更新时间缺失'}` },
    { label: '融资余额 · 沪深京合计', value: format(margin.RZYE), foot: `最新披露 ${margin.DIM_DATE.slice(0, 10)} · 融资买入额 ${format(margin.RZMRE)}` },
    { label: '融资买入占A股成交额 · 沪深京', value: numeric(ratio.value, '%'), pending: ratio.value === null,
      foot: ratio.value === null ? ratio.reason : `${ratio.date} · ${format(ratio.buyAmount)} / ${format(ratio.turnoverAmount)}` },
    { label: `ETF 1日估算净流入${flow.value !== null && !flow.complete ? ' · 部分合计' : ''}`, value: format(flow.value), pending: flow.value === null,
      foot: flow.value === null ? flow.reason : `${flow.date} · 已匹配 ${flow.covered}/${flow.total} 只上交所ETF` },
  ]);
  const markets = { all: '沪深京', sh: '沪市', sz: '深市', bj: '京市' };
  $('#financing-ratio-notice').textContent = `${Object.entries(data.financingRatios || {}).map(([key, r]) => `${markets[key]} ${r.date}：${numeric(r.value, '%')}${r.value === null ? `（${r.reason}）` : ''}`).join('；') || ratio.reason}。${ratio.method || ''} 下方“融资余额占流通市值比”使用不同分母。`;
  $('#financing-ratios-download').hidden = !data.financingRatios;
}
function renderBoards() {
  const data = state.data.boards[state.board][state.boardPeriod];
  const rows = sortedRows(data.rows, 'mainFlow', state.boardSort, $('#board-search').value);
  $('#board-date').textContent = `${data.name}板块 · ${periods[state.boardPeriod]}累计 · 数据更新日期 ${data.dates.join(' / ') || '未提供'} · ${data.total} 条`;
  $('#board-download').href = `data/downloads/board-${state.board}${state.boardPeriod === 'today' ? '' : `-${state.boardPeriod}`}.csv`;
  active('[data-board]', 'board', state.board); active('[data-board-period]', 'boardPeriod', state.boardPeriod);
  $('#board-sort').textContent = `主力净流入 · ${state.boardSort === -1 ? '降序' : '升序'}`;
  table('#board-body', page('board', rows, state.boardPage), [
    { text: r => r.name }, { text: r => r.code }, { text: r => numeric(r.changeRate, '%'), sign: r => r.changeRate },
    { text: r => format(r.mainFlow), sign: r => r.mainFlow }, { text: r => numeric(r.mainRatio, '%'), sign: r => r.mainRatio },
    ...['superLargeFlow', 'largeFlow', 'mediumFlow', 'smallFlow'].map(key => ({ text: r => format(r[key]), sign: r => r[key] })),
    { text: r => r.leadingStock || '—' },
  ]);
  if (state.view !== 'funding') return;
  const top = rows.slice(0, 10).reverse();
  chart('board-chart', { grid: { left: 125, right: 40, top: 22, bottom: 30 },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: p => p.length ? `${escapeHtml(p[0].name)}<br>主力净流入：${format(p[0].value)}` : '' },
    xAxis: { type: 'value', axisLabel: { formatter: n => format(n) }, splitLine: { lineStyle: { type: 'dashed', color: '#e8edf4' } } },
    yAxis: { type: 'category', data: top.map(r => r.name), axisTick: { show: false }, axisLine: { show: false } },
    series: [{ type: 'bar', barMaxWidth: 16, data: top.map(r => finite(r.mainFlow)), itemStyle: { color: p => p.value >= 0 ? '#e8464f' : '#168f61' } }] });
}
function renderEtf() {
  const source = state.data.etf;
  const flow = state.data.etfFlow, summary = flow?.periods?.[state.etfPeriod];
  const all = etfRows(source.rows, state.etfPeriod, flow), rows = sortedRows(all, 'amount', state.etfSort, $('#etf-search').value);
  active('[data-etf-period]', 'etfPeriod', state.etfPeriod);
  $('#etf-sort').textContent = `估算净流入 · ${state.etfSort === -1 ? '降序' : '升序'}`;
  $('#etf-date').textContent = `最新披露 ${source.latestDate} · 上交所 ${source.rows.length} 只ETF · ${state.etfPeriod}日变化`;
  $('#etf-flow-notice').textContent = `${flow?.method || '等待同日基金净值匹配。'} ${summary ? `当前${state.etfPeriod}日覆盖 ${summary.covered}/${summary.total} 只；${summary.complete ? '全部合计' : '已匹配基金部分合计'} ${format(summary.value)}。` : ''}`;
  $('#etf-flows-download').hidden = !flow;
  $('#etf-stats').replaceChildren(...[
    [all.filter(r => r.change > 0).length, '只份额增加'], [all.filter(r => r.change < 0).length, '只份额减少'],
    [all.filter(r => r.change === 0).length, '只份额不变'], [all.filter(r => r.change === null).length, '只缺少基期'],
  ].map(([n, label]) => { const node = document.createElement('span'); node.append(textNode('strong', n), document.createTextNode(label)); return node; }));
  table('#etf-body', page('etf', rows, state.etfPage), [
    { text: r => r.expandedName || r.name }, { text: r => r.code }, { text: r => numeric(Number(r.totalShares10k)) },
    { text: r => numeric(r.change), sign: r => r.change }, { text: r => r.baseDate || '—' },
    { text: r => r.nav === null ? '—' : r.nav.toFixed(4) }, { text: r => format(r.amount), sign: r => r.amount },
    { text: r => r.flowReason || '可估算（非实际申赎现金流）' },
  ]);
}
function renderSentiment() {
  const s = state.data.sentiment;
  cards('#sentiment-cards', sentimentCards(s));
  $('#sentiment-date').textContent = `${s.date} · ${s.status?.name || '源站快照'} · 抓取于 ${new Date(s.fetchedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}（北京时间）`;
  $('#ladder').replaceChildren(...s.details.ladder.slice().sort((a, b) => b.height - a.height).map(group => {
    const row = document.createElement('div'); row.className = 'ladder-row'; row.append(textNode('div', `${group.height} 板 · ${group.number}家`, 'ladder-height'));
    const stocks = document.createElement('div'); stocks.className = 'stock-chips';
    stocks.append(...group.code_list.map(stock => { const chip = textNode('span', stock.name, 'stock-chip'); chip.append(textNode('small', stock.code)); return chip; })); row.append(stocks); return row;
  }));
  if (!s.details.ladder.length) $('#ladder').textContent = '当日没有连续涨停梯队。';
  $('#sentiment-method').replaceChildren(...[
    `涨跌停与连板：${s.board.scope}。`, `封板率 = ${s.board.limitUp} ÷ ${s.board.touched}；炸板率 = ${s.board.broken} ÷ ${s.board.touched}。回封后收盘涨停的股票不计入炸板名单。`,
    `涨跌家数比：${s.breadth.scope}。`, `新高 / 新低：${s.extremes.scope}。`,
  ].map(text => textNode('p', text)));
  renderEmotionDetails();
  if (state.view !== 'sentiment') return;
  const doughnut = (id, data, colors) => chart(id, { color: colors, tooltip: { trigger: 'item', formatter: '{b}：{c} 家 ({d}%)' },
    legend: { bottom: 8, textStyle: { fontSize: 14 } }, series: [{ type: 'pie', radius: ['48%', '70%'], center: ['50%', '44%'],
      label: { formatter: '{b}\n{c} 家', fontSize: 14 }, data }] });
  doughnut('seal-chart', [{ name: '封板', value: s.board.limitUp }, { name: '炸板', value: s.board.broken }], ['#3c73ae', '#dca34e']);
  doughnut('breadth-chart', [{ name: '上涨', value: s.breadth.up }, { name: '下跌', value: s.breadth.down }, { name: '平盘', value: s.breadth.flat }], ['#df4a55', '#1b9466', '#a9b5c5']);
}
function renderEmotionDetails() {
  const s = state.data.sentiment, extremes = ['high', 'low'].includes(state.emotion);
  const q = $('#emotion-search').value.trim().toLowerCase();
  const rows = s.details[state.emotion].filter(r => !q || `${r.code} ${r.name}`.toLowerCase().includes(q));
  active('[data-emotion]', 'emotion', state.emotion);
  $('#emotion-detail-count').textContent = `${s.date} · ${emotionNames[state.emotion]} · ${rows.length} 条`;
  $('#emotion-download').href = `data/downloads/sentiment-${emotionFiles[state.emotion]}.csv`;
  const headers = extremes ? ['名称', '代码', '涨跌幅', '最新价', '前期极值', '前期极值日期'] : ['名称', '代码', '涨跌幅', '最新价', '几天几板（非连续高度）'];
  const tr = document.createElement('tr'); tr.append(...headers.map(h => textNode('th', h))); $('#emotion-head').replaceChildren(tr);
  const columns = [{ text: r => r.name }, { text: r => r.code },
    { text: r => extremes ? r.changeRate : numeric(r.change_rate, '%'), sign: r => extremes ? Number.parseFloat(r.changeRate) : r.change_rate },
    { text: r => extremes ? r.price : numeric(r.latest, ' 元') },
    ...(extremes ? [{ text: r => r.priorExtreme }, { text: r => r.priorDate }] : [{ text: r => r.high_days || '—' }])];
  table('#emotion-body', page('emotion', rows, state.emotionPage), columns, $('#emotion-search').value ? '没有匹配的股票' : `当日${emotionNames[state.emotion]}名单为空（0 家）`);
}
function applyView(view, updateHash = true) {
  state.view = view === 'sentiment' ? 'sentiment' : 'funding';
  $('#funding-view').hidden = state.view !== 'funding'; $('#sentiment-view').hidden = state.view !== 'sentiment';
  active('[data-view]', 'view', state.view); $('#view-name').textContent = state.view === 'funding' ? '资金流向' : '市场情绪';
  if (updateHash) history.replaceState(null, '', state.view === 'sentiment' ? '#sentiment' : '#funding');
  if (state.data) { if (state.view === 'funding') { renderBoards(); renderEtf(); } else renderSentiment(); }
  window.dispatchEvent(new Event('dashboard:viewchange'));
}
async function load() {
  $('#reload-snapshots').disabled = true;
  try {
    const response = await fetch('data/dashboard.json', { cache: 'no-store' }); if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (!data.boards?.industry?.today?.rows?.length || !data.etf?.rows?.length || !data.sentiment?.details || !data.marginOverview?.rows?.all) throw new Error('看板数据不完整');
    state.data = data; state.boardPage = state.etfPage = state.emotionPage = 0;
    fundsOverview(); renderBoards(); renderEtf(); renderSentiment();
    $('#dashboard-status').textContent = `资金与情绪已接入 · 板块 ${data.boards.industry.today.dates.join(' / ')} · 两融 ${data.marginOverview.rows.all.DIM_DATE.slice(0, 10)} · ETF ${data.etf.latestDate} · 情绪 ${data.sentiment.date} · 每项均为已抓取数据`;
    window.dispatchEvent(new Event('dashboard:reload'));
    return true;
  } catch (error) { $('#dashboard-status').textContent = `看板加载失败：${error.message}。${state.data ? '保留上次已加载数据。' : '请运行 node scripts/sync-dashboard-data.mjs 后重新加载。'}`; return false; }
  finally { $('#reload-snapshots').disabled = false; }
}
document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => applyView(b.dataset.view));
document.querySelectorAll('[data-board]').forEach(b => b.onclick = () => { state.board = b.dataset.board; state.boardPage = 0; if (state.data) renderBoards(); });
document.querySelectorAll('[data-board-period]').forEach(b => b.onclick = () => { state.boardPeriod = b.dataset.boardPeriod; state.boardPage = 0; if (state.data) renderBoards(); });
document.querySelectorAll('[data-etf-period]').forEach(b => b.onclick = () => { state.etfPeriod = +b.dataset.etfPeriod; state.etfPage = 0; if (state.data) renderEtf(); });
document.querySelectorAll('[data-emotion]').forEach(b => b.onclick = () => { state.emotion = b.dataset.emotion; state.emotionPage = 0; if (state.data) renderEmotionDetails(); });
for (const [prefix, render] of [['board', renderBoards], ['etf', renderEtf], ['emotion', renderEmotionDetails]]) {
  $(`#${prefix}-search`).oninput = () => { state[`${prefix}Page`] = 0; if (state.data) render(); };
  for (const [suffix, step] of [['prev', -1], ['next', 1]]) $(`#${prefix}-${suffix}`).onclick = () => { state[`${prefix}Page`] += step; render(); };
}
$('#board-sort').onclick = () => { state.boardSort *= -1; state.boardPage = 0; if (state.data) renderBoards(); };
$('#etf-sort').onclick = () => { state.etfSort *= -1; state.etfPage = 0; if (state.data) renderEtf(); };
$('#reload-snapshots').onclick = load;
window.addEventListener('hashchange', () => { if (location.hash === '#sentiment') applyView('sentiment', false); else if (location.hash === '#funding') applyView('funding', false); });
window.addEventListener('resize', () => { for (const instance of charts.values()) instance.resize(); });
applyView(state.view, false);
await load();
attachDashboardUpdate({ onComplete: load });
