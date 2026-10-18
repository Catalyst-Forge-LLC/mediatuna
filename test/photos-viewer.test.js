import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { applySidecarEdit, validateEdit, startViewer } from '../lib/photos/viewer.js';

const SIDE = '# generated\nfile: "a.jpg"\ncategory: "car"\nconfidence: 0.4\nsource: clip\ntags: ["car"]\nnotes:            # yours\n  people: []\n  event: ""\n  keep: null\n  story: "grandpa\'s truck"\n';

test('sidecar edit preserves human notes and marks source human', () => {
  const y = applySidecarEdit(SIDE, { category: 'family', tags: ['beach'], notes: { event: 'reunion' } }, '2026-10-18');
  assert.match(y, /category: "?family"?$/m); assert.match(y, /source: human/); assert.match(y, /machine_category: "?car"?$/m);
  assert.match(y, /story: "grandpa's truck"/); assert.match(y, /event: reunion/); assert.match(y, /# yours/); assert.match(y, /tags: \[ ?"?beach"? ?\]/);
  const y2 = applySidecarEdit(y, { category: 'pets' }); assert.match(y2, /machine_category: "?car"?$/m);
  assert.throws(() => validateEdit({ category: '../x' })); assert.throws(() => validateEdit({ tags: 'x' }));
  assert.deepEqual(validateEdit({ tags: [' A ', 'a'] }).tags, ['a']);
});

function req(port, method, path, { host = `127.0.0.1:${port}`, headers = {}, body } = {}) {
  return new Promise((ok, fail) => {
    const r = request({ host: '127.0.0.1', port, method, path, headers: { host, ...headers } }, res => { let s = ''; res.on('data', d => s += d); res.on('end', () => ok({ status: res.statusCode, body: s, type: res.headers['content-type'] })); });
    r.on('error', fail); if (body) r.write(body); r.end();
  });
}

test('viewer serves only indexed files, guards host/token, writes sidecar + index', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'at-view-'));
  const photo = join(dir, 'a.png'); writeFileSync(photo, Buffer.from('89504e470d0a1a0a', 'hex'));
  writeFileSync(join(dir, 'secret.txt'), 'nope');
  const sc = photo + '.yaml'; writeFileSync(sc, SIDE);
  const entry = { path: photo, rel: 'a.png', sidecar: sc, category: 'car', confidence: 0.4, source: 'clip', clip_label: 'car', date: null, date_source: 'mtime', camera: null, has_gps: false, tags: ['car'], description: null, model: 'm', sidecar_status: 'written' };
  writeFileSync(join(dir, 'photos.json'), JSON.stringify({ root: dir, photos: [entry, { ...entry, rel: 'b', path: join(dir, 'b.png'), sidecar: join(dir, 'missing.yaml') }] }));
  const v = await startViewer(dir, { python: join(dir, 'no-python') });
  const port = new URL(v.url).port;
  try {
    assert.match(v.url, /^http:\/\/127\.0\.0\.1:/);
    const home = await req(port, 'GET', '/'); assert.equal(home.status, 200); assert.doesNotMatch(home.body, /https?:\/\/(?!127)/);
    assert.equal((await req(port, 'GET', '/', { host: 'evil.example' })).status, 421);
    const idx = JSON.parse((await req(port, 'GET', '/api/index')).body); assert.equal(idx.photos.length, 2);
    assert.equal((await req(port, 'GET', '/full/0')).type, 'image/png');
    for (const p of ['/full/7', '/full/..%2fsecret.txt', '/thumb/-1', '/full/0x0', '/../secret.txt']) assert.equal((await req(port, 'GET', p)).status, 404, p);
    const edit = JSON.stringify({ edit: { category: 'family', notes: { people: ['Ann'] } } });
    assert.equal((await req(port, 'POST', '/api/edit/0', { headers: { 'content-type': 'application/json' }, body: edit })).status, 403);
    const ok = await req(port, 'POST', '/api/edit/0', { headers: { 'content-type': 'application/json', 'x-mediatuna-token': v.token }, body: edit });
    assert.equal(ok.status, 200, ok.body);
    const y = readFileSync(sc, 'utf8'); assert.match(y, /category: "?family"?$/m); assert.match(y, /- Ann/); assert.match(y, /grandpa's truck/);
    const saved = JSON.parse(readFileSync(join(dir, 'photos.json'), 'utf8')); assert.equal(saved.photos[0].source, 'human'); assert.equal(saved.photos[0].category, 'family');
    const bulk = JSON.parse((await req(port, 'POST', '/api/bulk', { headers: { 'content-type': 'application/json', 'x-mediatuna-token': v.token }, body: JSON.stringify({ ids: [0, 1], edit: { category: 'pets' } }) })).body);
    assert.equal(bulk.updated, 1); assert.equal(bulk.failed.length, 1);
    assert.match(readFileSync(sc, 'utf8'), /category: "?pets"?$/m);
    assert.equal(readFileSync(photo).toString('hex'), '89504e470d0a1a0a');
  } finally { await v.close(); }
});
