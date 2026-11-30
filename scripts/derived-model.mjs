export const decimal = value => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(value)) return null;
  const n = Number(value); return Number.isFinite(n) ? n : null;
};

export function financingRatio(row, turnover, market) {
  const date = row?.DIM_DATE?.slice(0, 10), buy = decimal(row?.RZMRE);
  const valid = turnover?.date === date && turnover.market === market && decimal(turnover.amount) > 0 && buy !== null && buy >= 0;
  return { value: valid ? buy / turnover.amount * 100 : null, date, market, buyAmount: buy,
    turnoverAmount: valid ? turnover.amount : null, source: turnover?.source,
    method: '同日市场融资买入额 ÷ 同市场A股成交额 × 100%；融资买入额沿用来源汇总（含可融资ETF等），分母为A股成交额，非融资标的证券内部成交占比。',
    reason: valid ? '' : `缺少${date}同市场有效A股成交额，或融资买入额无效` };
}

export function turnoverFromBreadth(breadth) {
  if (!breadth?.rows?.length || breadth.rows.length !== breadth.total) throw new Error('成交额行情快照不完整');
  const dates = new Set(), codes = new Set(), amounts = { sh: 0, sz: 0, bj: 0 }, invalid = new Set();
  for (const row of breadth.rows) {
    if (codes.has(row.SECUCODE)) throw new Error('成交额行情存在重复证券');
    codes.add(row.SECUCODE);
    const market = row.SECUCODE?.split('.')[1]?.toLowerCase();
    if (!Object.hasOwn(amounts, market) || !/^\d{4}-\d{2}-\d{2}$/.test(row.MAX_TRADE_DATE)) throw new Error('成交额行情日期或市场缺失');
    dates.add(row.MAX_TRADE_DATE);
    const amount = decimal(row.DEAL_AMOUNT);
    if (amount === null || amount < 0) invalid.add(market);
    else amounts[market] += amount;
  }
  if (dates.size !== 1 || Object.values(amounts).some(n => n <= 0)) throw new Error('成交额行情混合日期或缺少市场');
  const date = [...dates][0];
  return Object.fromEntries(Object.entries(amounts).filter(([market]) => !invalid.has(market)).map(([market, amount]) => [market,
    { date, market, amount, source: '东方财富条件选股完整沪深京A股行情，逐证券成交额合计' }]));
}

export function parseNav(payload, code) {
  if (payload?.ErrCode !== 0 || !Array.isArray(payload.Data?.LSJZList) || payload.TotalCount > payload.Data.LSJZList.length) throw new Error(`${code}净值响应异常或分页不完整`);
  const dates = new Set();
  return payload.Data.LSJZList.map(row => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.FSRQ) || dates.has(row.FSRQ)) throw new Error(`${code}净值日期重复或缺失`);
    dates.add(row.FSRQ);
    return { date: row.FSRQ, nav: decimal(row.DWJZ), growth: decimal(row.JZZZL),
      event: [row.FHFCZ, row.FHFCZ10, row.FHFCBZ, row.FHSP].filter(Boolean).join('；') };
  });
}

export function estimateEtf(rows, snapshots, navByCode) {
  // Snapshots must contain all 11 consecutive disclosed trading dates, newest first.
  if (snapshots.length !== 11 || snapshots.some((s, i) => !s.rows.length || i && s.date >= snapshots[i - 1].date)) throw new Error('ETF缺少11个连续披露日');
  const shares = snapshots.map(s => new Map(s.rows.map(r => [r.SEC_CODE, decimal(r.TOT_VOL)])));
  const details = rows.map(row => {
    const navs = new Map((navByCode[row.code] || []).map(n => [n.date, n]));
    const daily = snapshots.slice(0, 10).map((s, i) => {
      const now = shares[i].get(row.code), before = shares[i + 1].get(row.code), nav = navs.get(s.date), previousNav = navs.get(snapshots[i + 1].date);
      let reason = '';
      if (now == null || before == null) reason = '缺少当日或基期份额';
      else if (!nav || !(nav.nav > 0)) reason = '缺少同日有效单位净值';
      else if (nav.event) reason = `分红/折算事件：${nav.event}`;
      else if (!previousNav || !(previousNav.nav > 0) || nav.growth === null) reason = '缺少净值连续性校验数据';
      else if (Math.abs((nav.nav / previousNav.nav - 1) * 100 - nav.growth) > 0.25) reason = '净值跳变，疑似分红或份额折算，未估算';
      return { date: s.date, baseDate: snapshots[i + 1].date, nav: nav?.nav ?? null,
        shareChange10k: now == null || before == null ? null : Math.round((now - before) * 100) / 100,
        amount: reason ? null : (Math.round((now - before) * 100) / 100) * 10000 * nav.nav, reason };
    });
    const periods = Object.fromEntries([1, 5, 10].map(period => {
      const days = daily.slice(0, period), missing = days.find(d => d.amount === null);
      return [period, { amount: missing ? null : days.reduce((sum, d) => sum + d.amount, 0), reason: missing ? `${missing.date} ${missing.reason}` : '' }];
    }));
    return { code: row.code, name: row.expandedName || row.name, nav: daily[0].nav, periods, daily };
  });
  const periods = Object.fromEntries([1, 5, 10].map(period => {
    const matched = details.filter(row => row.periods[period].amount !== null);
    return [period, { value: matched.length ? matched.reduce((sum, row) => sum + row.periods[period].amount, 0) : null,
      covered: matched.length, total: rows.length, complete: matched.length === rows.length }];
  }));
  return { date: snapshots[0].date, periods, rows: details,
    method: '每日(期末份额－前一披露日份额)×10000×当日单位净值；5/10日逐日相加。仅合计全部所需日期均匹配的基金，缺失不补0；剔除已识别分红/折算及净值跳变。属于资金净流入估算，非实际申赎现金流。' };
}

export function applyDerived(snapshot, derived) {
  const marginMatched = derived?.marginFetchedAt === snapshot.marginOverview.fetchedAt;
  const etfMatched = derived?.etfFetchedAt === snapshot.etf.fetchedAt && derived?.etf?.date === snapshot.etf.latestDate;
  snapshot.availability = {
    financingBuyRatio: marginMatched ? derived.financing.all : { value: null, reason: '尚未取得同日A股成交额，请运行一键更新。' },
    etfNetInflowAmount: etfMatched ? { ...derived.etf.periods[1], date: derived.etf.date, reason: derived.etf.method } : { value: null, reason: '尚未匹配同日单位净值，请运行一键更新。' },
  };
  snapshot.financingRatios = marginMatched ? derived.financing : null;
  snapshot.etfFlow = etfMatched ? derived.etf : null;
  return snapshot;
}
