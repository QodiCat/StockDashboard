import { finite, sortedRows } from './dashboard-model.mjs';

export function mergeSimpleSnapshot(baseline, patch) {
  if (!patch || patch.baseBuiltAt !== baseline.builtAt) return baseline;
  const s = baseline.sentiment;
  return { ...baseline, builtAt: patch.builtAt, simpleCollection: patch.collection,
    boards: { ...baseline.boards, industry: { ...baseline.boards.industry, today: patch.industry || baseline.boards.industry.today } },
    sentiment: { ...s,
      board: patch.limits ? { ...s.board, ...patch.limits.board } : s.board,
      breadth: patch.breadth ? { ...s.breadth, ...patch.breadth } : s.breadth,
      extremes: { ...s.extremes, highDate: patch.high?.date || s.date },
      details: { ...s.details, ladder: patch.limits?.ladder || s.details.ladder, high: patch.high?.rows || s.details.high },
    },
  };
}

export function simpleSummary(data) {
  const s = data.sentiment;
  const flows = (data.etfFlow?.rows || []).map(row => ({ ...row, amount: row.periods?.[1]?.amount ?? null }));
  const leaders = sortedRows(flows, 'amount').filter(row => row.amount > 0).slice(0, 3);
  const continuous = flows.filter(row => row.daily?.length >= 5 && row.daily.slice(0, 5).every(day => finite(day.amount) !== null && day.amount > 0))
    .map(row => ({ ...row, amount: row.daily.slice(0, 5).reduce((sum, day) => sum + day.amount, 0) }))
    .sort((a, b) => b.amount - a.amount || a.code.localeCompare(b.code)).slice(0, 3);
  const ladder = [...s.details.ladder].sort((a, b) => b.height - a.height);
  const distribution = ladder.map(group => ({ height: group.height, count: group.number }));
  const firstBoards = s.board.limitUp - distribution.reduce((sum, group) => sum + group.count, 0);
  if (firstBoards >= 0 && !distribution.some(group => group.height === 1)) distribution.push({ height: 1, count: firstBoards });
  const highs = s.details.high.map(row => ({ ...row, rate: Number.parseFloat(row.changeRate) }))
    .filter(row => Number.isFinite(row.rate)).sort((a, b) => b.rate - a.rate || a.code.localeCompare(b.code)).slice(0, 8);
  const boards = data.boards.industry.today;
  return { sentiment: s, leaders, continuous, ladder: ladder.filter(group => group.height >= 3), distribution,
    boardLeaders: sortedRows(boards.rows, 'mainFlow').filter(row => row.mainFlow > 0).slice(0, 3),
    boardDates: boards.dates, highs, flow: data.etfFlow?.periods?.[1], flowDate: data.etfFlow?.date || data.etf.latestDate,
    ratio: data.availability.financingBuyRatio, margin: data.marginOverview.rows.all };
}

// Explicitly a weekday time window, not an exchange holiday calendar.
export function collectionIntervalMs(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now).map(p => [p.type, p.value]));
  const minute = Number(parts.hour) * 60 + Number(parts.minute);
  if (['Sat', 'Sun'].includes(parts.weekday)) return null;
  if (minute >= 570 && minute < 600 || minute >= 855 && minute < 900) return 30_000;
  if (minute >= 600 && minute < 660 || minute >= 780 && minute < 855) return 60_000;
  return null;
}

export function inCollectionWindow(now = new Date()) {
  return collectionIntervalMs(now) !== null;
}
