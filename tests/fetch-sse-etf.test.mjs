import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEtfUrl, parseEtfPage, fetchEtfDate, computeChanges, csv } from '../scripts/fetch-sse-etf.mjs';
const row = (code, date = '2026-11-26', shares = '123.45') => ({ SEC_CODE: code, STAT_DATE: date, SEC_NAME: '模拟ETF', TOT_VOL: shares });
const payload = (rows, total, pages) => ({ result: rows, pageHelp: { total, pageCount: pages } });
test('pins latest date and handles capped pages without duplicates', async () => {
  let calls = 0;
  const data = await fetchEtfDate('', { delay: 0, get: async url => {
    calls++;
    assert.equal(url.searchParams.get('pageHelp.pageNo'), String(calls));
    assert.equal(url.searchParams.get('STAT_DATE'), calls === 1 ? '' : '2026-11-26');
    return payload([row(calls === 1 ? '510050' : '510300')], 2, 2);
  } });
  assert.equal(data.rows.length, 2); assert.equal(data.date, '2026-11-26');
  assert.equal(buildEtfUrl('2026-11-25').searchParams.get('STAT_DATE'), '2026-11-25');
});
test('handles non-trading dates and rejects mixed dates, truncation, and duplicates', async () => {
  const empty = await fetchEtfDate('2026-11-22', { get: async () => payload([], 0, 0) });
  assert.equal(empty.total, 0);
  await assert.rejects(fetchEtfDate('2026-11-25', { get: async () => payload([row('510050')], 1, 1) }), /日期/);
  await assert.rejects(fetchEtfDate('', { get: async () => payload([row('510050')], 2, 1) }), /不完整/);
  await assert.rejects(fetchEtfDate('', { delay: 0, get: async () => payload([row('510050')], 2, 2) }), /重复/);
  assert.throws(() => parseEtfPage(payload([{ ...row('510050'), TOT_VOL: '-' }], 1, 1)), /字段/);
});
test('period share differences use exact decimal subtraction; missing baseline stays unknown', () => {
  const snapshots = Array.from({ length: 11 }, (_, i) => ({ date: `2026-11-${String(26-i).padStart(2, '0')}`,
    rows: [row('510050', '', i === 0 ? '123.45' : i === 1 ? '123.46' : '120.00')] }));
  snapshots[0].rows.push(row('510300'));
  const result = computeChanges(snapshots, { '510050': '上证50ETF' });
  assert.equal(result[0].shareChange1d10k, '-0.01');
  assert.equal(result[0].shareChange5d10k, '3.45');
  assert.equal(result[0].shareChange10d10k, '3.45');
  assert.equal(result[0].expandedName, '上证50ETF');
  assert.equal(result[1].shareChange1d10k, null);
  assert.match(result[1].note1d, /未按0处理/);
  assert.ok(!Object.hasOwn(result[0], 'netFlowAmount'));
});
test('CSV keeps source units, zero, negative decimals, and escaped names', () => {
  const output = csv(['代码', '份额(万份)'], [['510050', '-0.01'], ['510300', 0], ['=1+1', 'ETF,"示例"']]);
  assert.ok(output.startsWith('\uFEFF')); assert.ok(output.includes('"-0.01"'));
  assert.ok(output.includes('"0"')); assert.ok(output.includes('"\'=1+1"'));
  assert.ok(output.includes('"ETF,""示例"""'));
});
