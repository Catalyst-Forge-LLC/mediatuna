import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preflight } from '../lib/photos/preflight.js';
import { walkPhotos, indexDirFor, ensureIndexDir, entryFromSidecar } from '../lib/photos/photos.js';

test('preflight counts photos, uses <dir>/.index, never writes into the photo tree', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mt-pf-'));
  mkdirSync(join(root, '2020'));
  for (const f of ['2020/a.jpg', '2020/b.JPG', 'c.txt']) writeFileSync(join(root, f), 'x');
  writeFileSync(join(root, '2020/b.JPG.yaml'), 'mine');
  const r = await preflight({ root, noOllama: true });
  assert.equal(r.photos, 2); assert.equal(r.withSidecar, 1); assert.equal(r.todo, 1);
  assert.equal(r.out, join(root, '.index'));
  assert.equal(r.index.ok, true); assert.equal(r.index.willCreate, true); assert.ok(!existsSync(join(root, '.index')), 'preflight must not create .index');
  assert.equal(r.ollama.checked, false); assert.equal(r.estimate.ollamaPhotos, 0); assert.equal(r.estimate.photos, 1);
  assert.deepEqual(readdirSync(join(root, '2020')).sort(), ['a.jpg', 'b.JPG', 'b.JPG.yaml']);
  assert.ok(r.categories.names.includes('family'));
  const missing = await preflight({ root: join(root, 'nope'), noOllama: true });
  assert.equal(missing.ok, false); assert.ok(missing.errors.some(e => /not found/.test(e)));
  assert.equal((await preflight({ root: '', noOllama: true })).ok, false);
  const empty = mkdtempSync(join(tmpdir(), 'mt-pf-empty-'));
  assert.ok((await preflight({ root: empty, noOllama: true })).errors.some(e => /No photos/.test(e)));
  const offline = await preflight({ root, ollamaUrl: 'http://127.0.0.1:9' });
  assert.equal(offline.ok, false); assert.ok(offline.errors.some(e => /not reachable/.test(e)));
  const remote = await preflight({ root, ollamaUrl: 'http://example.com' }); assert.equal(remote.ollama.ok, false);
});

test('.index folders are skipped at any depth; .index is created (hidden on Windows)', () => {
  const root = mkdtempSync(join(tmpdir(), 'mt-ix-'));
  for (const d of ['.index/thumbs', 'kids/.index/view-thumbs', 'kids']) mkdirSync(join(root, d), { recursive: true });
  for (const f of ['.index/thumbs/t.jpg', 'kids/.index/view-thumbs/v.jpg', 'kids/k.jpg', 'top.png']) writeFileSync(join(root, f), 'x');
  assert.deepEqual([...walkPhotos(root)].map(p => p.slice(root.length + 1).replaceAll('\\', '/')).sort(), ['kids/k.jpg', 'top.png']);
  const fresh = mkdtempSync(join(tmpdir(), 'mt-ix2-'));
  assert.equal(ensureIndexDir(fresh), indexDirFor(fresh)); assert.ok(existsSync(join(fresh, '.index')));
});

test('entryFromSidecar builds an index entry without models', () => {
  const y = 'category: "family"\nconfidence: 0.8\nsource: human\nclip_label: "car"\ndate: "2009-07-04T14:03:22"\ndate_source: exif\ncamera: "X"\nhas_gps: true\ntags: ["beach"]\ndescription: null\nmodel: "m"\nnotes:\n  story: ""\n';
  const e = entryFromSidecar('C:/p/kids/a.jpg', 'C:/p', y);
  assert.equal(e.category, 'family'); assert.equal(e.source, 'human'); assert.equal(e.rel, 'kids/a.jpg'); assert.deepEqual(e.tags, ['beach']); assert.equal(e.has_gps, true);
  assert.equal(entryFromSidecar('a.jpg', '.', 'mine'), null); assert.equal(entryFromSidecar('a.jpg', '.', ': : bad'), null);
});
