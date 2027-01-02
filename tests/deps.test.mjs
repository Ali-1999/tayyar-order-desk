import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('the developer tools never fall back to a ws version with known faults', async () => {
  const { packages } = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url)));
  const found = Object.entries(packages).filter(([path]) => path.endsWith('node_modules/ws')).map(([, p]) => p.version);
  for (const v of found) {
    const [major, minor, patch] = v.split('.').map(Number);
    assert.ok(major > 8 || (major === 8 && (minor > 23 || (minor === 23 && patch >= 4))), `ws ${v} is older than 8.23.4`);
  }
});
