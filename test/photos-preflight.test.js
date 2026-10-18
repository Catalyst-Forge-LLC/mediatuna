import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preflight, isInside } from '../lib/photos/preflight.js';

test('preflight counts photos, validates folders, never writes into the photo tree', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mt-pf-'));
  mkdirSync(join(root, '2020'));
  for (const f of ['2020/a.jpg', '2020/b.JPG', 'c.txt']) writeFileSync(join(root, f), 'x');
  writeFileSync(join(root, '2020/b.JPG.yaml'), 'mine');
  const out = root + '-index';
  const r = await preflight({ root, out, noOllama: true });
  assert.equal(r.photos, 2); assert.equal(r.withSidecar, 1); assert.equal(r.todo, 1);
  assert.equal(r.index.ok, true); assert.equal(r.index.willCreate, true); assert.ok(!existsSync(out), 'preflight must not create the index folder');
  assert.equal(r.ollama.checked, false); assert.equal(r.estimate.ollamaPhotos, 0);
  assert.deepEqual(readdirSync(join(root, '2020')).sort(), ['a.jpg', 'b.JPG', 'b.JPG.yaml']);
  assert.ok(r.categories.names.includes('family'));

  const nested = await preflight({ root, out: join(root, 'idx'), noOllama: true });
  assert.ok(nested.warnings.some(w => /inside the photos folder/.test(w)));

  const missing = await preflight({ root: join(root, 'nope'), out, noOllama: true });
  assert.equal(missing.ok, false); assert.ok(missing.errors.some(e => /not found/.test(e)));
  const none = await preflight({ root: '', out: '', noOllama: true });
  assert.equal(none.ok, false); assert.equal(none.errors.length >= 2, true);
  const empty = mkdtempSync(join(tmpdir(), 'mt-pf-empty-'));
  assert.ok((await preflight({ root: empty, out, noOllama: true })).errors.some(e => /No photos/.test(e)));
  const offline = await preflight({ root, out, ollamaUrl: 'http://127.0.0.1:9' });
  assert.equal(offline.ok, false); assert.ok(offline.errors.some(e => /not reachable/.test(e)));
  const remote = await preflight({ root, out, ollamaUrl: 'http://example.com' }); assert.equal(remote.ollama.ok, false);
  assert.ok(isInside('C:/a/b', 'C:/a')); assert.ok(!isInside('C:/ab', 'C:/a'));
});
