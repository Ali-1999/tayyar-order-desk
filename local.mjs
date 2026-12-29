// Demo server: no install, no WhatsApp account, no internet needed.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { openDb, seed } from './localdb.mjs';
import app from './src/index.mjs';
import { escalate } from './src/orders.mjs';
const env = { DB: openDb(process.env.DB_FILE || 'tayyar-demo.db'), DEMO_MODE: 'true', ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || '', MASTER_KEY: process.env.MASTER_KEY || 'demo-only-key-never-use-this-live-000' };
await seed(env.DB);
const files = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'], '/qrcode.js': ['qrcode.js', 'text/javascript'] };
const port = Number(process.env.PORT || 8787);
http.createServer(async (q, r) => {
  const f = files[q.url.split('?')[0]];
  if (f) { r.writeHead(200, { 'content-type': f[1] + '; charset=utf-8' }); return r.end(await readFile(new URL('./public/' + f[0], import.meta.url))); }
  const chunks = []; for await (const c of q) chunks.push(c);
  const res = await app.fetch(new Request(`http://localhost:${port}${q.url}`, { method: q.method, headers: q.headers, body: chunks.length ? Buffer.concat(chunks) : undefined }), env);
  r.writeHead(res.status, Object.fromEntries(res.headers)); r.end(Buffer.from(await res.arrayBuffer()));
}).listen(port, '127.0.0.1', () => console.log(`Tayyar demo: http://localhost:${port}`));
setInterval(() => escalate(env).catch(console.error), 15000);
