import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attachDashboardUpdate } from '../frontend/dist/assets/dashboard-update.mjs';

function dom(t) {
  const originalDocument = globalThis.document, originalWindow = globalThis.window;
  const element = () => ({ textContent: '', disabled: false, hidden: true, dataset: {}, children: [],
    setAttribute(key, value) { this[key] = value; }, replaceChildren(...children) { this.children = children; } });
  const elements = Object.fromEntries(['update-dashboard', 'update-panel', 'update-message', 'update-modules'].map(id => [`#${id}`, element()]));
  const listeners = new Map();
  globalThis.document = { querySelector: id => elements[id], createElement: element };
  globalThis.window = { addEventListener: (name, callback) => listeners.set(name, callback) };
  t.after(() => { listeners.get('pagehide')?.(); globalThis.document = originalDocument; globalThis.window = originalWindow; });
  return elements;
}
const response = (data, status = 200) => ({ status, ok: status >= 200 && status < 300, json: async () => data });
const running = { id: 'task-1', status: 'running', message: '正在采集', modules: [{ name: 'ETF份额', status: 'running', message: '请求中' }] };
const finished = { ...running, status: 'partial', message: '部分模块更新完成，失败模块保留上次数据', finishedAt: '2026-11-30T06:00:00Z', modules: [{ name: 'ETF份额', status: 'failed', message: '网络超时' }] };
async function until(predicate) {
  const deadline = Date.now() + 3000;
  while (!predicate()) { if (Date.now() > deadline) assert.fail('UI condition timed out'); await new Promise(resolve => setTimeout(resolve, 5)); }
}

test('restores running task after reload, disables update, and refreshes charts on partial completion', async t => {
  const ui = dom(t); let reads = 0, reloads = 0;
  attachDashboardUpdate({ pollMs: 10, fetcher: async () => response(++reads === 1 ? running : finished), onComplete: async () => { reloads++; return true; } });
  await until(() => ui['#update-dashboard'].disabled);
  assert.equal(ui['#update-panel'].hidden, false);
  await until(() => reloads === 1);
  assert.equal(ui['#update-dashboard'].disabled, false);
  assert.match(ui['#update-message'].textContent, /失败模块保留上次数据/);
  assert.match(ui['#update-modules'].children[0].textContent, /网络超时/);
});

test('static hosting explains how to start local backend without breaking snapshot controls', async t => {
  const ui = dom(t);
  attachDashboardUpdate({ fetcher: async () => response({}, 404), onComplete: () => assert.fail('No data updated') });
  await until(() => ui['#update-message'].textContent.includes('serve-dashboard.mjs'));
  assert.equal(ui['#update-dashboard'].disabled, false);
});

test('lost POST response resumes accepted job by querying status and refreshes once', async t => {
  const ui = dom(t); let accepted = false, reads = 0, reloads = 0, posts = 0;
  attachDashboardUpdate({ pollMs: 10, fetcher: async (path, options) => {
    if (options.method === 'POST') { posts++; accepted = true; throw new Error('连接中断'); }
    return response(!accepted ? { status: 'idle', modules: [] } : ++reads === 1 ? running : { ...finished, status: 'succeeded' });
  }, onComplete: async () => { reloads++; } });
  await new Promise(resolve => setTimeout(resolve, 5));
  await ui['#update-dashboard'].onclick();
  assert.equal(ui['#update-dashboard'].disabled, true);
  await until(() => reloads === 1);
  assert.equal(posts, 1);
});

test('automatic simple start uses its dedicated endpoint while a manual click still uses full update', async t => {
  const ui = dom(t), paths = [];
  const updater = attachDashboardUpdate({ fetcher: async (path, options) => {
    if (options.method === 'POST') paths.push(path);
    return response({ status: 'idle', modules: [] });
  }, onComplete: async () => true });
  await new Promise(resolve => setTimeout(resolve, 5));
  await updater.start('simple');
  await ui['#update-dashboard'].onclick();
  assert.deepEqual(paths, ['/api/update/simple', '/api/update']);
});

test('an old local server shows restart guidance and clears unrelated previous module errors', async t => {
  const ui = dom(t);
  const updater = attachDashboardUpdate({ fetcher: async (path, options) =>
    options.method === 'POST' ? response({}, 404) : response(finished), onComplete: async () => true });
  await until(() => ui['#update-modules'].children.length === 1);
  await updater.start('simple');
  assert.match(ui['#update-message'].textContent, /重启本地看板服务/);
  assert.equal(ui['#update-modules'].children.length, 0);
  assert.equal(ui['#update-dashboard'].disabled, false);
});
