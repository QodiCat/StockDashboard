import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildUrl, parsePage, fetchBoards, toCsv, createRequester, ENDPOINTS } from '../scripts/fetch-eastmoney.mjs';

const row = code => ({ f12: code, f14: '模拟板块,"示例"', f62: -123, f124: 1735689600 });
test('three board filters match the source page', () => {
  for (const [type, fs] of [['industry', 'm:90 s:4'], ['concept', 'm:90 t:3'], ['region', 'm:90 t:1']]) {
    assert.equal(buildUrl(type, 2).searchParams.get('fs'), fs);
    assert.equal(buildUrl(type, 2).searchParams.get('pn'), '2');
  }
});
test('pagination handles capped page sizes and object diff; CSV keeps amounts and quotes', async () => {
  let calls = 0;
  const result = await fetchBoards('concept', { delay: 0, get: async url => {
    assert.equal(url.searchParams.get('pn'), String(++calls));
    return { rc: 0, data: { total: 3, diff: calls === 1 ? [row('BK001'), row('BK002')] : { 0: row('BK003') } } };
  } });
  assert.equal(calls, 2);
  assert.equal(result.rows.length, 3);
  const csv = toCsv(result);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes('"-123"'));
  assert.ok(csv.includes('"模拟板块,""示例"""'));
  assert.ok(csv.includes('2025-01-01 08:00:00'));
});
test('limit truncates output without extra requests', async () => {
  const result = await fetchBoards('region', { limit: 1, get: async () => ({ rc: 0, data: { total: 2, diff: [row('BK1'), row('BK2')] } }) });
  assert.equal(result.rows.length, 1);
  assert.equal(result.total, 2);
});
test('rejects unavailable responses, truncated pages, and repeated pages', async () => {
  assert.throws(() => parsePage({ rc: 1, data: null }));
  let count = 0;
  await assert.rejects(fetchBoards('industry', { delay: 0, get: async () => ({ rc: 0, data: { total: 2, diff: count++ ? [] : [row('BK1')] } }) }), /分页提前结束/);
  await assert.rejects(fetchBoards('industry', { delay: 0, get: async () => ({ rc: 0, data: { total: 2, diff: [row('BK1')] } }) }), /重复板块/);
});

test('connection timeout switches nodes and reuses the working node across board types', async () => {
  const calls = [], warnings = [];
  const request = createRequester({ retryDelay: 0, onRetry: message => warnings.push(message),
    fetchImpl: async (url, options) => {
      calls.push(new URL(url));
      assert.ok(options.signal instanceof AbortSignal);
      if (url.origin === ENDPOINTS[0]) {
        throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } });
      }
      return { ok: true, json: async () => ({ rc: 0, data: { total: 1, diff: [row('BK1')] } }) };
    },
  });
  const firstUrl = buildUrl('industry', 1);
  const first = await request(firstUrl, 'industry');
  await request(buildUrl('industry', 2), 'industry');
  await request(buildUrl('concept', 1), 'concept');
  assert.deepEqual(calls.map(url => url.origin), [ENDPOINTS[0], ENDPOINTS[1], ENDPOINTS[1], ENDPOINTS[1]]);
  assert.equal(calls[1].search, firstUrl.search);
  assert.equal(calls[1].pathname, firstUrl.pathname);
  assert.equal(new URL(first.url).origin, ENDPOINTS[1]);
  assert.equal(first.payload.data.diff[0].f12, 'BK1');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /UND_ERR_CONNECT_TIMEOUT/);
});

test('invalid node responses fall back without being accepted as board data', async () => {
  for (const failure of ['http', 'json', 'schema']) {
    let calls = 0;
    const request = createRequester({ retryDelay: 0, onRetry: () => {}, fetchImpl: async () => {
      if (++calls === 1) {
        if (failure === 'http') return { ok: false, status: 503 };
        if (failure === 'json') return { ok: true, json: async () => { throw new SyntaxError('bad JSON'); } };
        return { ok: true, json: async () => ({ rc: 1, data: null }) };
      }
      return { ok: true, json: async () => ({ rc: 0, data: { total: 1, diff: [row('BK1')] } }) };
    } });
    assert.equal(new URL((await request(buildUrl('region', 1), 'region')).url).origin, ENDPOINTS[1]);
    assert.equal(calls, 2);
  }
});

test('all nodes failing reports attempted hosts and stops after three attempts', async () => {
  let calls = 0;
  const request = createRequester({ retryDelay: 0, onRetry: () => {}, fetchImpl: async () => {
    calls++;
    throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } });
  } });
  await assert.rejects(request(buildUrl('region', 1), 'region'), error => {
    assert.match(error.message, /push2\.eastmoney\.com/);
    assert.match(error.message, /82\.push2\.eastmoney\.com/);
    assert.match(error.message, /网络、防火墙或代理/);
    return true;
  });
  assert.equal(calls, 3);
});

test('rolling periods request their own fields, paginate, and export the matching values', async () => {
  const cases = [
    { period: '5d', stat: '5', fid: 'f164', change: 'f109', stock: 'f257', label: '5日',
      flow: ['f164', 'f165', 'f166', 'f167', 'f168', 'f169', 'f170', 'f171', 'f172', 'f173'] },
    { period: '10d', stat: '10', fid: 'f174', change: 'f160', stock: 'f260', label: '10日',
      flow: ['f174', 'f175', 'f176', 'f177', 'f178', 'f179', 'f180', 'f181', 'f182', 'f183'] },
  ];
  for (const { period, stat, fid, change, stock, label, flow } of cases) {
    for (const type of ['industry', 'concept', 'region']) {
      let calls = 0;
      const result = await fetchBoards(type, { period, delay: 0, get: async (url, requestedType, requestedPeriod) => {
        assert.equal(requestedType, type);
        assert.equal(requestedPeriod, period);
        assert.equal(url.searchParams.get('stat'), stat);
        assert.equal(url.searchParams.get('fid'), fid);
        assert.equal(url.searchParams.get('pn'), String(++calls));
        assert.deepEqual(url.searchParams.get('fields').split(','),
          ['f12', 'f14', change, ...flow, stock, 'f124', 'f1', 'f13']);
        return { rc: 0, data: { total: 2, diff: [{
          ...row(`BK${calls}`), f62: 999999, [change]: 12.34, [stock]: '周期最大股',
          ...Object.fromEntries(flow.map((key, i) => [key, i === 0 ? -987654 : i])),
        }] } };
      } });
      assert.equal(calls, 2);
      assert.equal(result.period, period);
      assert.equal(result.rows.length, 2);
      assert.ok(result.pages.every(p => new URL(p.url).searchParams.get('stat') === stat));
      const csv = toCsv(result);
      assert.ok(csv.includes(`"统计周期"`));
      assert.ok(csv.includes(`"${label}涨跌幅(%)"`));
      assert.ok(csv.includes(`"${label}"`));
      assert.ok(csv.includes('"-987654","1","2","3","4","5","6","7","8","9","周期最大股"'));
      assert.ok(!csv.includes('999999'));
      assert.ok(!csv.includes('今日涨跌幅'));
    }
  }
});

test('rolling periods reject today-only data, including during node validation', async () => {
  const payload = { rc: 0, data: { total: 1, diff: [row('BK1')] } };
  for (const period of ['5d', '10d']) {
    assert.throws(() => parsePage(payload, period), /缺少/);
    await assert.rejects(fetchBoards('industry', { period, get: async () => payload }), /缺少/);
    const request = createRequester({ attempts: 1, fetchImpl: async () => ({ ok: true, json: async () => payload }) });
    await assert.rejects(request(buildUrl('industry', 1, period), 'industry', period), /缺少/);
  }
  assert.throws(() => buildUrl('industry', 1, 'bad-period'), /未知统计周期/);
  await assert.rejects(fetchBoards('industry', { period: 'bad-period' }), /未知统计周期/);
});
