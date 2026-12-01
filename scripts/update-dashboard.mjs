import { spawn } from 'node:child_process';
import { cp, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { syncDashboard } from './sync-dashboard-data.mjs';
import { collectSimple, SIMPLE_MODULES } from './fetch-simple-dashboard.mjs';

const scripts = dirname(fileURLToPath(import.meta.url));
const jobs = [
  ['boards', '板块资金', 'fetch-eastmoney.mjs'],
  ['margin', '融资融券', 'fetch-margin.mjs'],
  ['etf', 'ETF份额', 'fetch-sse-etf.mjs'],
  ['sentiment', '市场情绪', 'fetch-sentiment.mjs'],
];

// Fixed executable and script names: request input never becomes a shell command.
export function runScript(script, cwd, onLog, timeoutMs = 15 * 60 * 1000) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, [join(scripts, script)], { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '', timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
    const log = chunk => { tail = (tail + chunk.toString()).slice(-3000); onLog(tail.trim().split(/\r?\n/).at(-1)?.slice(0, 300) || '正在请求数据源'); };
    child.stdout.on('data', log); child.stderr.on('data', log);
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      if (timedOut) reject(new Error('采集超时，已终止；请检查网络或代理设置'));
      else if (code !== 0) reject(new Error(tail.trim().split(/\r?\n/).at(-1) || `采集退出码 ${code}`));
      else resolveRun();
    });
  });
}

async function validate(dataDir) {
  const dashboard = JSON.parse(await readFile(join(dataDir, 'dashboard.json'), 'utf8'));
  const margin = JSON.parse(await readFile(join(dataDir, 'latest.json'), 'utf8'));
  for (const type of ['industry', 'concept', 'region']) for (const period of ['today', '5d', '10d']) {
    const group = dashboard.boards?.[type]?.[period];
    if (!group?.rows?.length || group.rows.length !== group.total) throw new Error('板块数据不完整');
  }
  for (const market of ['all', 'sh', 'sz', 'bj']) {
    const row = margin.markets?.[market]?.rows?.[0];
    if (!row || row.DIM_DATE !== dashboard.marginOverview?.rows?.[market]?.DIM_DATE) throw new Error('两融快照与概况不一致');
  }
  const s = dashboard.sentiment;
  if (!dashboard.etf?.rows?.length || !s?.date || !s.details ||
      s.details.limitUp?.length !== s.board.limitUp || s.details.limitDown?.length !== s.board.limitDown ||
      s.details.high?.length !== s.extremes.high || s.details.low?.length !== s.extremes.low) throw new Error('ETF或情绪数据不完整');
}

async function filesUnder(dir, prefix = '') {
  const files = [];
  for (const entry of await readdir(join(dir, prefix), { withFileTypes: true })) {
    const name = join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...await filesUnder(dir, name));
    else if (!name.endsWith('.tmp')) files.push(name);
  }
  return files;
}

async function publish(source, target, id) {
  const files = (await filesUnder(source)).sort((a, b) => Number(a === 'dashboard.json') - Number(b === 'dashboard.json'));
  const backups = new Map(), installed = [];
  // Stage every file before replacing any public file. Readers never see truncated JSON/CSV.
  for (const name of files) {
    const dest = join(target, name);
    backups.set(name, await readFile(dest).catch(error => { if (error.code === 'ENOENT') return null; throw error; }));
    await mkdir(dirname(dest), { recursive: true });
    await cp(join(source, name), `${dest}.${id}.tmp`);
  }
  try {
    for (const name of files) { await rename(`${join(target, name)}.${id}.tmp`, join(target, name)); installed.push(name); }
  } catch (error) {
    for (const name of installed.reverse()) if (backups.get(name) !== null) {
      const dest = join(target, name);
      await writeFile(`${dest}.${id}.tmp`, backups.get(name));
      await rename(`${dest}.${id}.tmp`, dest);
    }
    throw error;
  }
}

export function createUpdateManager({ root = resolve(scripts, '..'), run = runScript, simpleCollect = collectSimple } = {}) {
  let task = { status: 'idle', modules: [] };
  let pending = Promise.resolve();
  async function executeSimple(current) {
    const dataDir = join(root, 'frontend/dist/data'), path = join(dataDir, 'simple-dashboard.json');
    try {
      const baseline = JSON.parse(await readFile(join(dataDir, 'dashboard.json'), 'utf8'));
      let previous;
      try { previous = JSON.parse(await readFile(path, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      const patch = await simpleCollect({ baseline, previous, modules: current.modules });
      await writeFile(`${path}.tmp`, JSON.stringify(patch));
      await rename(`${path}.tmp`, path);
      current.status = current.modules.every(module => module.status === 'succeeded') ? 'succeeded' : 'partial';
      const failedNames = current.modules.filter(module => module.status !== 'succeeded').map(module => module.name).join('、');
      current.message = current.status === 'partial'
        ? `${failedNames}暂未更新，保留上次成功数据；其余项已更新。各项数据时间见卡片。`
        : '简易采集完成；各项数据时间见卡片，日度指标沿用已披露快照。';
    } catch (error) { current.status = 'failed'; current.message = error.message.slice(0, 500); }
    finally { current.finishedAt = new Date().toISOString(); }
  }
  async function execute(current) {
    const workspace = join(root, 'data/update-runs', current.id);
    const stagedData = join(workspace, 'frontend/dist/data'), liveData = join(root, 'frontend/dist/data');
    try {
      await mkdir(workspace, { recursive: true });
      await cp(liveData, stagedData, { recursive: true });
      for (const [index, [, , script]] of jobs.entries()) {
        const module = current.modules[index]; module.status = 'running';
        try {
          await run(script, workspace, message => { module.message = message; });
          module.status = 'succeeded'; module.message = '采集完成，等待校验';
        } catch (error) { module.status = 'failed'; module.message = error.message.slice(0, 500); }
      }
      const succeeded = current.modules.filter(m => m.status === 'succeeded').map(m => m.key);
      if (!succeeded.length) throw new Error('全部来源采集失败，保留上次数据。请检查网络或代理设置。');
      current.message = '正在校验并发布数据';
      await syncDashboard({ root: workspace, modules: succeeded });
      const metrics = { key: 'metrics', name: '成交额与ETF净值计算', status: 'running', message: '正在匹配同日成交额及基金净值' };
      current.modules.push(metrics);
      try {
        await run('fetch-derived-metrics.mjs', workspace, message => { metrics.message = message; });
        metrics.status = 'succeeded';
        const calculated = JSON.parse(await readFile(join(stagedData, 'dashboard.json'), 'utf8'));
        if (calculated.availability.financingBuyRatio.value === null || !calculated.etfFlow?.periods?.[1]?.complete) {
          metrics.status = 'partial'; metrics.message = '部分指标缺失，详见页面覆盖数量与原因';
        }
      } catch (error) { metrics.status = 'failed'; metrics.message = error.message.slice(0, 500); }
      await validate(stagedData);
      await publish(stagedData, liveData, current.id);
      for (const module of current.modules) if (module.status === 'succeeded') module.message = '已更新';
      current.status = succeeded.length === jobs.length && metrics.status === 'succeeded' ? 'succeeded' : 'partial';
      current.message = current.status === 'succeeded' ? '源站最新披露数据采集及指标计算完成（数据日期见各模块）' : '采集完成，部分来源或指标不完整，详情见下方及各模块';
    } catch (error) { current.status = 'failed'; current.message = error.message.slice(0, 500); }
    finally { current.finishedAt = new Date().toISOString(); }
  }
  return {
    status: () => structuredClone(task),
    start(mode = 'full') {
      if (!['full', 'simple'].includes(mode)) throw new Error('未知采集模式');
      if (task.status === 'running') return { started: false, task: this.status() };
      task = { id: randomUUID(), mode, status: 'running', startedAt: new Date().toISOString(), message: '正在准备更新',
        modules: (mode === 'simple' ? SIMPLE_MODULES : jobs).map(([key, name]) => ({ key, name, status: 'pending', message: '等待采集' })) };
      pending = mode === 'simple' ? executeSimple(task) : execute(task);
      return { started: true, task: this.status() };
    },
    wait: () => pending,
  };
}
