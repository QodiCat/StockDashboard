import { MARKETS, buildMarginUrl, parseMarginPage, metrics, number, format, toMarginCsv } from './margin-model.mjs';
const $ = selector => document.querySelector(selector);
const state = { market: 'sh', period: 3, range: 60, selected: null, close: true, returns: true, page: 0, data: null };
let chart;
const date = row => row.DIM_DATE.slice(0, 10);
const visibleRows = () => state.data.markets[state.market].rows.slice(0, state.range);
const signClass = value => number(value) === null ? '' : value > 0 ? 'up' : value < 0 ? 'down' : '';
function render() {
  if (!state.data) return;
  const rows = visibleRows();
  const latest = rows[0];
  const config = MARKETS[state.market];
  document.querySelectorAll('[data-market]').forEach(b => { b.classList.toggle('active', b.dataset.market === state.market); b.setAttribute('aria-pressed', b.dataset.market === state.market); });
  document.querySelectorAll('[data-period]').forEach(b => { b.classList.toggle('active', +b.dataset.period === state.period); b.setAttribute('aria-pressed', +b.dataset.period === state.period); });
  $('#chart-title').textContent = `${config.name} · ${state.period}日${state.period === 1 ? '交易' : '区间'}趋势`;
  $('#chart-range').textContent = `${date(rows.at(-1))} 至 ${date(latest)}`;
  $('#stats').replaceChildren(...[
    ['融资融券余额', latest.RZRQYE, '元', false], ['融资余额', latest.RZYE, '元', false],
    [`${state.period}日融资净买入`, latest[state.period === 1 ? 'RZJME' : `RZJME${state.period}D`], '元', true],
    ['融券余额', latest.RQYE, '元', false],
  ].map(([label, value, unit, signed]) => {
    const div = document.createElement('div'); div.className = 'stat';
    div.innerHTML = `<div class="stat-label"></div><div class="stat-value ${signed ? signClass(value) : ''}"></div><div class="stat-foot"></div>`;
    div.children[0].textContent = label; div.children[1].textContent = format(value, unit); div.children[2].textContent = `${config.name} · ${date(latest)}`;
    return div;
  }));
  renderChart(rows); renderLegend(); renderTable(rows);
}
function renderChart(rows) {
  if ($('#funding-view')?.hidden) return;
  chart ??= echarts.init($('#chart'));
  const data = [...rows].reverse();
  const definitions = metrics(state.period, state.market);
  const selected = definitions.find(m => m.key === state.selected);
  const base = state.period === 1 ? (selected ?? definitions[0]) : definitions.at(-1);
  const close = definitions.find(m => m.key === 'NEW');
  const axisLabel = unit => value => unit === '%' ? `${value.toFixed(1)}%` : unit === '点' ? Math.round(value).toLocaleString() : format(value, unit);
  const series = [];
  if (state.period === 1 || state.returns) series.push({ name: base.label, type: state.period === 1 ? 'line' : 'bar',
    data: data.map(row => number(row[base.key])), yAxisIndex: 0, showSymbol: false, barMaxWidth: 22,
    lineStyle: { width: 2 }, itemStyle: { color: state.period === 1 ? '#3a76b7' : p => p.value > 0 ? '#f32323' : '#008000' } });
  if (state.close) series.push({ name: close.label, type: 'line', data: data.map(row => number(row.NEW)), yAxisIndex: 1,
    showSymbol: false, lineStyle: { width: 1.6 }, itemStyle: { color: '#b348ec' } });
  if (state.period !== 1 && selected) series.push({ name: selected.label, type: 'bar', data: data.map(row => number(row[selected.key])),
    yAxisIndex: 2, barMaxWidth: 15, itemStyle: { color: '#3d7db8' } });
  const small = window.innerWidth < 800;
  const axes = [{ type: 'value', name: base.unit === '%' ? '涨跌幅 (%)' : base.unit, axisLabel: { formatter: axisLabel(base.unit), fontSize: 12 },
    splitLine: { lineStyle: { type: 'dashed', color: '#e1e6ed' } }, axisLine: { show: false }, axisTick: { show: false }, scale: state.period === 1 },
  { type: 'value', name: '指数 (点)', position: 'right', scale: true, show: state.close,
    axisLabel: { formatter: axisLabel('点'), fontSize: 12 }, splitLine: { show: false }, axisLine: { show: false }, axisTick: { show: false } },
  { type: 'value', name: selected?.unit ?? '', position: 'right', offset: state.close ? 80 : 0, show: state.period !== 1 && !!selected,
    axisLabel: { formatter: axisLabel(selected?.unit), fontSize: 12 }, splitLine: { show: false }, axisLine: { show: false }, axisTick: { show: false } }];
  chart.setOption({ animation: false, textStyle: { fontFamily: 'Microsoft YaHei, sans-serif', color: '#64748b' },
    grid: { left: small ? 64 : 90, right: state.period !== 1 && selected && state.close ? (small ? 132 : 180) : (small ? 64 : 92), top: 45, bottom: 67, show: true, borderColor: '#d9e1eb' },
    tooltip: { trigger: 'axis', confine: true, backgroundColor: '#fff', borderColor: '#d6dfe9', borderWidth: 1, textStyle: { color: '#32465f', fontSize: 13 },
      formatter: params => [params[0]?.axisValue ?? '', ...params.map(p => {
        const metric = definitions.find(m => m.label === p.seriesName);
        return `${p.marker}${p.seriesName}：${format(p.value, metric?.unit)}`;
      })].join('<br>') },
    xAxis: { type: 'category', data: data.map(date), axisTick: { show: false }, axisLine: { lineStyle: { color: '#d0d8e4' } },
      axisLabel: { color: '#65768e', fontSize: 12, hideOverlap: true, interval: Math.max(0, Math.ceil(data.length / (small ? 3 : 8)) - 1) } },
    yAxis: axes, dataZoom: [{ type: 'inside', filterMode: 'none' }, { type: 'slider', height: 17, bottom: 13, borderColor: '#e3e9f1',
      backgroundColor: '#f4f7fb', fillerColor: 'rgba(62,112,177,.12)', handleStyle: { color: '#638bbd' }, showDetail: false }], series,
  }, true);
}
function renderLegend() {
  $('#legend').replaceChildren(...metrics(state.period, state.market).map(m => {
    const isClose = m.key === 'NEW', isReturn = m.unit === '%';
    const active = isClose ? state.close : state.period !== 1 && isReturn ? state.returns : (state.selected ?? (state.period === 1 ? 'RZRQYE' : null)) === m.key;
    const button = document.createElement('button'); button.setAttribute('aria-pressed', active);
    const icon = document.createElement('span'); icon.className = `swatch ${isClose ? 'line' : state.period !== 1 && isReturn ? 'bar' : 'money'}`;
    button.append(icon, document.createTextNode(`${m.label}(${m.unit})`));
    button.onclick = () => {
      if (isClose) state.close = !state.close;
      else if (state.period !== 1 && isReturn) state.returns = !state.returns;
      else state.selected = state.selected === m.key && state.period !== 1 ? null : m.key;
      render();
    };
    return button;
  }));
}
function renderTable(rows) {
  const fields = metrics(state.period, state.market);
  $('#period-tag').textContent = state.period === 1 ? '日度数据' : `${state.period}日累计`;
  $('#table-subtitle').textContent = `${MARKETS[state.market].name} · 按日期倒序 · ${rows.length} 条记录`;
  const tr = document.createElement('tr');
  ['日期', ...fields.map(m => `${m.label} (${m.unit})`)].forEach(label => { const th = document.createElement('th'); th.textContent = label; tr.append(th); });
  $('#table-head').replaceChildren(tr);
  const pageRows = rows.slice(state.page * 10, state.page * 10 + 10);
  $('#table-body').replaceChildren(...pageRows.map(row => {
    const tr = document.createElement('tr'); const td = document.createElement('td'); td.textContent = date(row); tr.append(td);
    fields.forEach(m => { const td = document.createElement('td'); td.textContent = format(row[m.key], m.unit);
      td.title = number(row[m.key]) === null ? '缺失数据' : `${row[m.key]} ${m.unit}`;
      if (m.key.startsWith('ZDF') || m.key.startsWith('RZJME')) td.className = signClass(row[m.key]);
      tr.append(td); });
    return tr;
  }));
  $('#page-info').textContent = `第 ${state.page + 1} / ${Math.max(1, Math.ceil(rows.length / 10))} 页 · 共 ${rows.length} 条`;
  $('#prev').disabled = state.page === 0; $('#next').disabled = (state.page + 1) * 10 >= rows.length;
}
document.querySelectorAll('[data-market]').forEach(b => b.onclick = () => { state.market = b.dataset.market; state.page = 0; render(); });
document.querySelectorAll('[data-period]').forEach(b => b.onclick = () => { state.period = +b.dataset.period; state.selected = null; state.returns = true; state.page = 0; render(); });
$('#range').onchange = event => { state.range = +event.target.value; state.page = 0; render(); };
$('#prev').onclick = () => { state.page--; renderTable(visibleRows()); };
$('#next').onclick = () => { state.page++; renderTable(visibleRows()); };
$('#export').onclick = () => {
  if (!state.data) return;
  const blob = new Blob([toMarginCsv(visibleRows(), state.market, state.period)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url;
  a.download = `融资融券-${state.market}-${state.period}日-${date(visibleRows()[0])}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
};
function jsonp(url) {
  return new Promise((resolve, reject) => {
    const cb = `marginCallback${Date.now()}${Math.random().toString(36).slice(2)}`;
    const script = document.createElement('script'); let timer;
    const cleanup = () => { clearTimeout(timer); script.remove(); delete window[cb]; };
    window[cb] = payload => { cleanup(); resolve(payload); };
    script.onerror = () => { cleanup(); reject(new Error('数据节点连接失败')); };
    timer = setTimeout(() => { cleanup(); reject(new Error('数据请求超时')); }, 20000);
    url.searchParams.set('callback', cb); script.src = url.href; document.head.append(script);
  });
}
$('#refresh').onclick = async () => {
  const market = state.market; $('#refresh').disabled = true;
  $('#status').textContent = `正在从东方财富更新${MARKETS[market].name}数据……`;
  try {
    const rows = [], dates = new Set(); let total;
    for (let page = 1; page <= 20; page++) {
      const result = parseMarginPage(await jsonp(buildMarginUrl(market, page, 240)));
      total ??= result.total;
      if (total !== result.total || !result.rows.length) throw new Error('数据分页不完整');
      for (const row of result.rows) { if (dates.has(date(row))) throw new Error('数据分页重复'); dates.add(date(row)); rows.push(row); }
      if (rows.length >= Math.min(240, total)) break;
      if (page >= result.pages) throw new Error('数据分页不完整');
    }
    if (rows.length < Math.min(240, total)) throw new Error('数据分页不完整');
    state.data.markets[market] = { rows: rows.slice(0, 240), total };
    state.page = 0; render();
    $('#status').textContent = `${MARKETS[market].name}已更新 · 最新交易日 ${date(rows[0])} · 当前会话 ${new Date().toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai' })}（北京时间）`;
  } catch (error) { $('#status').textContent = `更新失败：${error.message}。继续显示已抓取数据。`; }
  finally { $('#refresh').disabled = false; }
};
window.addEventListener('resize', () => { if (state.data) renderChart(visibleRows()); chart?.resize(); });
window.addEventListener('dashboard:viewchange', () => { if (state.data && !$('#funding-view').hidden) { renderChart(visibleRows()); chart?.resize(); } });
async function loadMarginSnapshot() { try {
  const response = await fetch('data/latest.json', { cache: 'no-store' }); if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = await response.json();
  for (const market of Object.keys(MARKETS)) { if (!data.markets?.[market]?.rows?.length) throw new Error('缺少市场数据'); }
  state.data = data; render();
  $('#status').textContent = `已加载四个市场真实数据 · 抓取于 ${new Date(data.fetchedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}（北京时间） · 最新交易日 ${date(visibleRows()[0])}`;
} catch (error) { $('#status').textContent = `数据加载失败：${error.message}。请先运行 node scripts/fetch-margin.mjs，再通过 HTTP 服务打开页面。`; } }
window.addEventListener('dashboard:reload', loadMarginSnapshot);
await loadMarginSnapshot();
