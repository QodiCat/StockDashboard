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
