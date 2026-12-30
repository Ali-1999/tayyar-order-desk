// After a push: waits for the new version, checks it, and goes back to the previous one if it is unhealthy.
import { spawnSync } from 'node:child_process';
const { APP_URL, GITHUB_SHA, CLOUDFLARE_API_TOKEN } = process.env, wait = s => new Promise(r => setTimeout(r, s * 1000));
const probe = async () => { try { const r = await fetch(`${APP_URL.replace(/\/$/, '')}/health`, { signal: AbortSignal.timeout(10000) }); return { ok: r.ok, ...(await r.json().catch(() => ({}))) }; } catch { return { ok: false }; } };
const limit = Number(process.env.WAIT_MINUTES || 8) * 60000, start = Date.now(); let seen = false, bad = 0;
while (Date.now() - start < limit) {
  const p = await probe();
  if (p.build === GITHUB_SHA) { seen = true; break; }
  bad = p.ok ? 0 : bad + 1;
  if (bad >= 6) break;
  await wait(10);
}
let fails = 0;
for (let i = 0; i < 6; i++) { if (!(await probe()).ok) fails++; await wait(5); }
if (fails < 3) { console.log(seen ? 'New version is healthy.' : 'The site is healthy, but the new version was not seen. Check the build in Cloudflare.'); process.exit(seen ? 0 : 1); }
if (!CLOUDFLARE_API_TOKEN) { console.error('The site is unhealthy, and CLOUDFLARE_API_TOKEN is not set, so it was not rolled back.'); process.exit(1); }
console.error('The site is unhealthy. Going back to the previous version.');
spawnSync('npx', ['wrangler', 'rollback', '--yes', '--message', `Automatic rollback of ${GITHUB_SHA}`], { stdio: 'inherit' });
await wait(15); console.log((await probe()).ok ? 'Rolled back; the site is healthy again.' : 'Rolled back, but the site is still unhealthy.'); process.exit(1);
