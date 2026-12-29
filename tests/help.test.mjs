import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { HELP } from '../public/help.js';
test('help buttons lead to real screens', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  for (const t of Object.values(HELP)) for (const p of t.parts) {
    assert.ok(p.h && (p.steps || p.notes));
    if (p.go) { assert.ok(app.includes(`\n  ${p.go[0]}() {`), p.go[0]); if (p.go[2]) assert.ok(app.includes(`data-secbox="${p.go[2]}"`), p.go[2]); }
  }
});
