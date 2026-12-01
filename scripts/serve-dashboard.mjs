import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, relative, isAbsolute, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createUpdateManager } from './update-dashboard.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.csv': 'text/csv; charset=utf-8' };
export function createDashboardServer({ root = projectRoot, updates = createUpdateManager({ root }) } = {}) {
const frontend = resolve(root, 'frontend/dist');
return createServer(async (req, res) => {
  const json = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
  try {
    // The API controls local processes; reject foreign origins and DNS rebinding.
    const host = req.headers.host || '';
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) { json(403, { error: '仅允许本机访问' }); return; }
    const url = new URL(req.url, `http://${host}`), pathname = decodeURIComponent(url.pathname);
    if (pathname.startsWith('/api/')) {
      if (req.headers.origin && req.headers.origin !== url.origin) { json(403, { error: '不允许跨站访问更新接口' }); return; }
      if (pathname === '/api/update/status' && req.method === 'GET') { json(200, updates.status()); return; }
      if (['/api/update', '/api/update/simple'].includes(pathname) && req.method === 'POST') {
        if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') { json(415, { error: '请使用 application/json' }); return; }
        req.resume();
        const result = updates.start(pathname === '/api/update/simple' ? 'simple' : 'full'); json(result.started ? 202 : 200, result.task); return;
      }
      json(['/api/update', '/api/update/simple', '/api/update/status'].includes(pathname) ? 405 : 404, { error: '接口或请求方法不支持' }); return;
    }
    if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405); res.end(); return; }
    const path = resolve(frontend, `.${pathname === '/' ? '/index.html' : pathname}`);
    const rel = relative(frontend, path);
    if (rel.startsWith('..') || isAbsolute(rel) || path.endsWith('.tmp')) { res.writeHead(403); res.end(); return; }
    const body = await readFile(path);
    res.writeHead(200, { 'Content-Type': mime[extname(path)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (error) { res.writeHead(error instanceof URIError ? 400 : 404); res.end('Not found'); }
});
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT ?? 5173);
  createDashboardServer().listen(port, '127.0.0.1', () => console.log(`股票数据看板：http://127.0.0.1:${port}`));
}
