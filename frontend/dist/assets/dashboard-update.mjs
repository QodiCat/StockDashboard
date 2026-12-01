const labels = { pending: '等待', running: '处理中', succeeded: '成功', partial: '部分完成', failed: '失败' };

export function attachDashboardUpdate({ onComplete, fetcher = fetch, pollMs = 1500 }) {
  const button = document.querySelector('#update-dashboard');
  const panel = document.querySelector('#update-panel');
  const message = document.querySelector('#update-message');
  const list = document.querySelector('#update-modules');
  const idleLabel = button.dataset?.idleLabel || '一键更新全部数据';
  let timer, busy = false, completedId, lastTask, operation = 0;
  async function request(path, options = {}) {
    const response = await fetcher(path, { cache: 'no-store', signal: AbortSignal.timeout(10000), ...options });
    if (response.status === 404 || response.status === 405) throw new Error(path === '/api/update/simple'
      ? '简易采集接口尚未加载。请重启本地看板服务（node scripts/serve-dashboard.mjs）后刷新页面。'
      : '当前站点未提供更新接口。请在项目目录运行 node scripts/serve-dashboard.mjs，并打开本地看板。');
    if (!response.ok) throw new Error(`更新服务返回 HTTP ${response.status}`);
    const data = await response.json();
    if (!['idle', 'running', 'succeeded', 'partial', 'failed'].includes(data.status) || !Array.isArray(data.modules)) throw new Error('更新服务响应异常');
    return data;
  }
  function schedule() { clearTimeout(timer); timer = setTimeout(check, pollMs); }
  async function show(task) {
    lastTask = task;
    busy = task.status === 'running';
    button.disabled = busy;
    button.textContent = busy ? '正在更新…' : idleLabel;
    if (task.status === 'idle') return;
    panel.hidden = false;
    panel.setAttribute('aria-busy', String(busy));
    message.textContent = task.message || '正在采集，请稍候；可以继续浏览已有数据。';
    list.replaceChildren(...task.modules.map(module => {
      const item = document.createElement('li');
      item.dataset.status = module.status;
      if (module.detail) item.title = module.detail;
      item.textContent = `${module.name} · ${labels[module.status] || module.status}：${module.message}`;
      return item;
    }));
    if (busy) { schedule(); return; }
    if (task.finishedAt) message.textContent += ` · ${new Date(task.finishedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}（北京时间）`;
    if (['succeeded', 'partial'].includes(task.status) && completedId !== task.id) {
      completedId = task.id;
      const loaded = await onComplete();
      if (loaded === false) { completedId = undefined; message.textContent += '。数据已保存，页面加载失败，请点击“重新加载快照”。'; }
    }
  }
  function failed(error, retry) {
    panel.hidden = false;
    if (!retry) list.replaceChildren();
    message.textContent = `${error.message}${retry ? ' 正在重试查询，后台采集可能仍在运行。' : ''}`;
    panel.setAttribute('aria-busy', String(retry));
    button.disabled = retry;
    button.textContent = retry ? '正在查询更新进度…' : idleLabel;
    busy = retry;
    if (retry) schedule();
  }
  async function check() {
    const version = operation;
    try {
      const task = await request('/api/update/status');
      if (version === operation) await show(task);
    } catch (error) { if (version === operation) failed(error, busy); }
  }
  async function start(mode = 'full') {
    if (busy) return;
    operation++;
    clearTimeout(timer); busy = true; button.disabled = true;
    button.textContent = '正在启动更新…'; panel.hidden = false;
    message.textContent = '正在启动采集任务…';
    try { await show(await request(mode === 'simple' ? '/api/update/simple' : '/api/update', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })); }
    catch (error) {
      // A lost POST response may still have started a task. Query before allowing another start.
      busy = false;
      try {
        const task = await request('/api/update/status');
        if (task.status === 'running' || task.id !== lastTask?.id && task.status !== 'idle') await show(task);
        else failed(error, false);
      } catch { failed(error, false); }
    }
  }
  button.onclick = () => start();
  // Restore progress after a page reload; a static deployment remains usable for snapshots.
  void check();
  window.addEventListener('pagehide', () => clearTimeout(timer), { once: true });
  window.addEventListener('pageshow', event => { if (event.persisted) void check(); });
  return { start, isBusy: () => busy };
}
