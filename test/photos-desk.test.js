import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateCategories, startViewer } from '../lib/photos/viewer.js';
import { updateMachineFields } from '../lib/photos/photos.js';

test('categories validation', () => {
  assert.deepEqual(validateCategories('categories:\n  a:\n    - x\n  b-2:\n    - y\n'), ['a', 'b-2']);
  assert.throws(() => validateCategories('categories:\n  A:\n    - x\n  b:\n    - y\n'));
  assert.throws(() => validateCategories('categories:\n  a: []\n  b:\n    - y\n'));
  assert.throws(() => validateCategories('model: "x; rm"\ncategories:\n  a:\n    - x\n  b:\n    - y\n'));
});

test('reclassify updates machine fields only, never human sidecars', () => {
  const side = 'category: "car"\nconfidence: 0.4\nsource: clip\nclip_label: "car"\ntags: ["car"]\nmodel: "m"\nnotes:  # yours\n  story: "keep me"\n';
  const row = { label: 'boats', scores: { boats: 0.8, car: 0.2 } };
  const e = { category: 'boats', confidence: 0.8, source: 'clip', tags: ['boats'], description: null, model: 'clip2' };
  const y = updateMachineFields(side, e, row);
  assert.match(y, /category: "?boats"?/); assert.match(y, /keep me/); assert.match(y, /# yours/); assert.match(y, /reclassified_on/);
  const human = side.replace('source: clip', 'source: human');
  assert.equal(updateMachineFields(human, e, row), human);
});

test('viewer app mode: CORS only for allowed origins, categories save, reload', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'at-desk-'));
  writeFileSync(join(dir, 'photos.json'), JSON.stringify({ photos: [] }));
  const v = await startViewer(dir, { allowOrigins: ['http://tauri.localhost'], ollamaUrl: 'http://127.0.0.1:9' });
  try {
    const ok = await fetch(v.url + 'api/index', { headers: { origin: 'http://tauri.localhost' } });
    assert.equal(ok.headers.get('access-control-allow-origin'), 'http://tauri.localhost');
    const bad = await fetch(v.url + 'api/index', { headers: { origin: 'http://evil.example' } });
    assert.equal(bad.headers.get('access-control-allow-origin'), null);
    const pre = await fetch(v.url + 'api/categories', { method: 'OPTIONS', headers: { origin: 'http://evil.example' } });
    assert.equal(pre.status, 403);
    const def = await (await fetch(v.url + 'api/categories')).json(); assert.equal(def.custom, false); assert.match(def.text, /family/);
    const text = 'categories:\n  a:\n    - x\n  b:\n    - y\n';
    const h = { 'content-type': 'application/json', 'x-mediatuna-token': v.token };
    assert.equal((await fetch(v.url + 'api/categories', { method: 'POST', headers: h, body: JSON.stringify({ text: 'nope' }) })).status, 400);
    assert.equal((await fetch(v.url + 'api/categories', { method: 'POST', headers: h, body: JSON.stringify({ text }) })).status, 200);
    assert.equal(readFileSync(join(dir, 'categories.yaml'), 'utf8'), text);
    const m = await (await fetch(v.url + 'api/models')).json(); assert.deepEqual(m.models, []);
    writeFileSync(join(dir, 'photos.json'), JSON.stringify({ photos: [{ path: 'x', rel: 'x', sidecar: 'x.yaml', category: 'a' }] }));
    assert.equal((await (await fetch(v.url + 'api/reload', { method: 'POST', headers: h, body: '{}' })).json()).photos, 1);
  } finally { await v.close(); }
});
