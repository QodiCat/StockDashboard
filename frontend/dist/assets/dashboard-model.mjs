export function finite(value) { return typeof value === 'number' && Number.isFinite(value) ? value : null; }
export function signedClass(value) { const n = finite(value); return n === null || n === 0 ? '' : n > 0 ? 'up' : 'down'; }
export function sortedRows(rows, key, direction = -1, query = '') {
  const q = query.trim().toLowerCase();
  return rows.filter(r => !q || `${r.code} ${r.name} ${r.expandedName ?? ''}`.toLowerCase().includes(q)).slice().sort((a, b) => {
    const av = finite(a[key]), bv = finite(b[key]);
    if (av === null) return bv === null ? a.code.localeCompare(b.code) : 1;
    if (bv === null) return -1;
    return direction * (av - bv) || a.code.localeCompare(b.code);
  });
}
export function etfRows(rows, period, flow = null) {
  const flows = new Map((flow?.rows || []).map(row => [row.code, row]));
  return rows.map(row => ({ ...row, change: row[`shareChange${period}d10k`] == null ? null : Number(row[`shareChange${period}d10k`]), baseDate: row[`baseDate${period}d`],
    amount: flows.get(row.code)?.periods?.[period]?.amount ?? null, nav: flows.get(row.code)?.nav ?? null,
    flowReason: flows.get(row.code)?.periods?.[period]?.reason || (flow ? '' : '尚未计算同日净值估算') }));
}
export function sentimentCards(summary) {
  const { board: b, breadth: a, extremes: e } = summary;
  return [
    { label: '涨停 / 跌停家数', value: `${b.limitUp} / ${b.limitDown}`, foot: '家 · 同花顺默认沪深股池' },
    { label: '封板率', value: b.sealRatePercent == null ? '—' : `${b.sealRatePercent.toFixed(2)}%`, foot: `${b.limitUp} / ${b.touched} 家触板` },
    { label: '炸板率', value: b.breakRatePercent == null ? '—' : `${b.breakRatePercent.toFixed(2)}%`, foot: `${b.broken} 家炸板 / ${b.touched} 家触板` },
    { label: '连板高度', value: `${b.consecutiveHeight} 板`, foot: b.leaders.map(r => `${r.name} ${r.code}`).join('、') || '当日无连板龙头' },
    { label: '涨跌家数比', value: a.ratio == null ? '—' : a.ratio.toFixed(2), foot: `${a.up.toLocaleString()} 上涨 / ${a.down.toLocaleString()} 下跌` },
    { label: '平盘 / 未纳入统计', value: `${a.flat} / ${a.excluded}`, foot: `家 · 原始行情 ${a.total.toLocaleString()} 只` },
    { label: '一年新高家数', value: String(e.high), foot: '家 · 同花顺一年榜，含 ST' },
    { label: '一年新低家数', value: String(e.low), foot: '家 · 原站一年口径，非严格52周复算' },
  ];
}
