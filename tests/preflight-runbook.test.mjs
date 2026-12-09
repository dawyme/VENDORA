import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const text = readFileSync('docs/vendora-dev-preflight.md', 'utf8');
const blocks = [...text.matchAll(/```sh\n([\s\S]*?)```/g)].map(x => x[1]);
test('runbook remote commands are guarded and pinned to the development ref', () => {
  const commands = blocks.flatMap(block => block.split('\n')).map(line => line.trim()).filter(line => line.includes('npx --yes supabase@3.5.0'));
  for (const line of commands) {
    if (/\b(link)\b/.test(line) && line.includes('supabase@3.5.0 link')) assert.match(line, /--project-ref iuqucirynsvrbhnxzhyi(?:\s|$)/);
    if (/supabase@3\.5\.0 (db|migration) /.test(line)) {
      assert.match(line, /^verify_dev_link && /);
      assert.match(line, /--remote=iuqucirynsvrbhnxzhyi(?:\s|$)/);
      if (line.includes('db push')) assert.match(line, /--dry-run/);
    }
  }
  assert.match(text, /Stage 1 — read-only preflight inspection \(separate approval required\)/);
  assert.match(text, /Stage 2 — hosted dry run \(separate approval required\)/);
  assert.match(text, /Stage 3 — live development migration \(separate approval required\)/);
});
test('local guard rejects missing and mismatched refs', () => {
  const fn = text.match(/verify_dev_link\(\) \{[\s\S]*?\n\}/)?.[0]; assert.ok(fn);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vendora-guard-'));
  try {
    const check = () => spawnSync('sh', ['-c', `${fn}\nverify_dev_link`], { cwd: dir }).status;
    assert.equal(check(), 1);
    const target = path.join(dir, 'supabase', '.temp'); mkdirSync(target, { recursive: true });
    writeFileSync(path.join(target, 'project-ref'), 'not-vendora\n'); assert.equal(check(), 1);
    writeFileSync(path.join(target, 'project-ref'), 'iuqucirynsvrbhnxzhyi\n'); assert.equal(check(), 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
