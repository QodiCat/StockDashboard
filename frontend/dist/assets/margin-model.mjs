export const MARKETS = {
  all: { name: '全部', index: '沪深300', report: 'RPTA_RZRQ_LSHJ', filter: '' },
  sh: { name: '沪市', index: '上证指数', report: 'RPTA_WEB_RZRQ_LSSH', filter: '(SCDM=007)' },
  sz: { name: '深市', index: '深证成指', report: 'RPTA_WEB_RZRQ_LSSH', filter: '(SCDM=001)' },
  bj: { name: '京市', index: '北证50', report: 'RPTA_WEB_RZRQ_LSSH', filter: '(SCDM=002)' },
};
export function buildMarginUrl(market, page = 1, size = 240) {
  if (!Object.hasOwn(MARKETS, market)) throw new Error(`未知市场: ${market}`);
  const config = MARKETS[market];
  const url = new URL('https://datacenter-web.eastmoney.com/api/data/v1/get');
  url.search = new URLSearchParams({ reportName: config.report, columns: 'ALL', source: 'WEB',
    sortColumns: 'DIM_DATE', sortTypes: '-1', pageNumber: String(page), pageSize: String(size), filter: config.filter });
  return url;
}
export function parseMarginPage(payload) {
  const result = payload?.result;
  if (payload?.success !== true || !result || !Number.isSafeInteger(result.count) || result.count < 0 ||
      !Number.isSafeInteger(result.pages) || result.pages < 0 || !Array.isArray(result.data)) {
    throw new Error('融资融券接口返回异常');
  }
  for (const row of result.data) {
    if (!/^\d{4}-\d{2}-\d{2}/.test(row?.DIM_DATE) || !Object.hasOwn(row, 'RZYE') || !Object.hasOwn(row, 'RZRQYE')) {
      throw new Error('融资融券字段结构发生变化');
    }
  }
  return { rows: result.data, total: result.count, pages: result.pages };
}
export function metrics(period, market) {
  const p = Number(period);
  if (![1, 3, 5, 10].includes(p)) throw new Error('未知区间');
  const index = MARKETS[market].index;
  const item = (key, label, unit = '元') => ({ key, label, unit });
  if (p === 1) return [
    item('RZRQYE', '融资融券余额'), item('RZYE', '融资余额'), item('RZJME', '融资净买入'),
    item('RZYEZB', '融资余额占流通市值比', '%'), item('RZRQYECZ', '融资融券余额差值'),
    item('RQYE', '融券余额'), item('RQJMG', '融券净卖出', '股'), item('NEW', `收盘-${index}`, '点'),
  ];
  return [item(`RQJMG${p}D`, `${p}日融券净卖出`, '股'), item(`RZMRE${p}D`, `${p}日融资买入额`),
    item(`RZCHE${p}D`, `${p}日融资偿还额`), item(`RZJME${p}D`, `${p}日融资净买入`),
    item(`RQMCL${p}D`, `${p}日融券卖出量`, '股'), item(`RQCHL${p}D`, `${p}日融券偿还量`, '股'),
    item('NEW', `收盘-${index}`, '点'), item(`ZDF${p}D`, `${p}日涨跌幅-${index}`, '%')];
}
export function number(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
export function format(value, unit = '元') {
  const n = number(value);
  if (n === null) return '—';
  if (unit === '%' || unit === '点') return `${n.toLocaleString('zh-CN', {maximumFractionDigits: 2, minimumFractionDigits: 2})}${unit === '%' ? '%' : ' 点'}`;
  const scale = Math.abs(n) >= 1e8 ? 1e8 : Math.abs(n) >= 1e4 ? 1e4 : 1;
  return `${(n / scale).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}${scale === 1e8 ? '亿' : scale === 1e4 ? '万' : ''}${unit}`;
}
export function toMarginCsv(rows, market, period) {
  const fields = metrics(period, market);
  const cell = value => {
    let text = value == null ? '' : String(value);
    if (typeof value === 'string' && /^\s*[=+\-@]/.test(text)) text = `'${text}`;
    return `"${text.replaceAll('"', '""')}"`;
  };
  const lines = [['日期', '市场', '区间', ...fields.map(m => `${m.label}(${m.unit})`)],
    ...rows.map(row => [row.DIM_DATE.slice(0, 10), MARKETS[market].name, `${period}日`, ...fields.map(m => row[m.key])])];
  return '\uFEFF' + lines.map(line => line.map(cell).join(',')).join('\r\n') + '\r\n';
}
