// Demo server: no install, no WhatsApp account, no internet needed.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { openDb, seed } from './localdb.mjs';
import app, { HANDLERS } from './src/index.mjs';
import { runJobs } from './src/jobs.mjs';
import { escalate } from './src/orders.mjs';
const env = { DB: openDb(process.env.DB_FILE || 'tayyar-demo.db'), DEMO_MODE: 'true', ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || '', MASTER_KEY: process.env.MASTER_KEY || 'demo-only-key-never-use-this-live-000' };
await seed(env.DB);
const types = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml', woff2: 'font/woff2' };
const port = Number(process.env.PORT || 8787);
http.createServer(async (q, r) => {
  const path = q.url.split('?')[0], f = path === '/' ? 'index.html' : /^\/((?:fonts\/)?[\w-]+\.(?:js|css|svg|woff2))$/.exec(path)?.[1];
  if (f) try { const body = await readFile(new URL('./public/' + f, import.meta.url)); r.writeHead(200, { 'content-type': types[f.split('.').pop()] }); return r.end(body); } catch { r.writeHead(404); return r.end(); }
  const chunks = []; for await (const c of q) chunks.push(c);
  const res = await app.fetch(new Request(`http://localhost:${port}${q.url}`, { method: q.method, headers: q.headers, body: chunks.length ? Buffer.concat(chunks) : undefined }), env);
  r.writeHead(res.status, Object.fromEntries(res.headers)); r.end(Buffer.from(await res.arrayBuffer()));
}).listen(port, '127.0.0.1', () => console.log(`Tayyar demo: http://localhost:${port}`));
setInterval(() => runJobs(env, HANDLERS).then(() => escalate(env)).catch(console.error), 15000);
