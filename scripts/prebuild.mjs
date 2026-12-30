// Runs before every deploy. If a test fails, the deploy stops and the live version stays as it is.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const sha = process.env.WORKERS_CI_COMMIT_SHA || process.env.GITHUB_SHA;
if (sha && process.env.CI) {
  const r = spawnSync('npm', ['test'], { stdio: 'inherit', shell: true });
  if (r.status !== 0) { console.error('Tests failed. Nothing was deployed.'); process.exit(1); }
  if (/^[0-9a-f]{7,40}$/.test(sha)) writeFileSync(new URL('../src/build.mjs', import.meta.url), `export const BUILD = '${sha}';\n`);
}
