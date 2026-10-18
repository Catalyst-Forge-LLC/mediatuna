import test from 'node:test';
import assert from 'node:assert/strict';
import { newProgress, applyLine, stats, fmtDuration, finish, isActive, suggestIndex } from '../src/lib/progress.js';
import { filterPhotos, emptyFilter, toCsv, toList } from '../src/lib/filters.js';
import { parseCategories, serializeCategories, validName } from '../src/lib/categories.js';

test('progress parses CLI output', () => {
  const p = newProgress(0, 'starting');
  applyLine(p, 'clip {"event": "loading", "model": "x", "device": "cuda"}'); assert.equal(p.phase, 'loading');
  for (const l of ['clip {"event": "start", "device": "cuda", "todo": 10, "skipped": 2, "heic": true}', 'clip 5/10']) applyLine(p, l, 1000);
  assert.equal(p.phase, 'clip'); assert.equal(p.clipDone, 5); assert.equal(stats(p, 6000).eta, 5);
  applyLine(p, 'clip {"event": "error", "path": "x.jpg", "error": "bad"}');
  applyLine(p, 'ollama-queue 4', 10000); applyLine(p, 'ollama 2020/05/a b.JPG: car 0.38 -> other (4000 ms)', 14000);
  applyLine(p, 'FAIL ollama b.jpg: timeout', 18000);
  assert.equal(p.ollamaDone, 2); assert.equal(p.ollamaFailed, 1); assert.equal(p.current, 'b.jpg'); assert.equal(p.errors.length, 2);
  assert.equal(stats(p, 18000).eta, 8);
  applyLine(p, '{"photos":3,"clip":1,"ollama":2}'); finish(p, 0, {}, 20000);
  assert.equal(p.phase, 'done'); assert.equal(p.summary.ollama, 2); assert.equal(stats(p, 99999).elapsed, 20);
  assert.equal(fmtDuration(3725), '1h 2m'); assert.equal(fmtDuration(null), '–');
});
test('early exit never stays in starting', () => {
  const a = newProgress(0, 'starting'); applyLine(a, "mediatuna photos: Local model 'x' not found."); finish(a, 1, {}, 5);
  assert.equal(a.phase, 'failed'); assert.match(a.errors[0], /not found/); assert.ok(!isActive(a));
  const b = newProgress(0, 'starting'); finish(b, 1, {}, 5); assert.equal(b.phase, 'failed'); assert.match(b.errors[0], /exit code 1/);
  const c = newProgress(0, 'starting'); finish(c, null, { paused: true }); assert.equal(c.phase, 'paused');
  const d = newProgress(0, 'starting'); applyLine(d, 'clip 1/2'); finish(d, 0); assert.equal(d.phase, 'failed', 'exit 0 without summary is not success');
  assert.equal(suggestIndex('D:\\Photos\\'), 'D:\\Photos-index'); assert.equal(suggestIndex('D:\\'), 'D:\\photos-index'); assert.equal(suggestIndex(''), '');
});
test('filters, sort, export', () => {
  const all = [{ id: 0, rel: 'a/beach.jpg', path: 'C:\\a\\beach.jpg', category: 'family', confidence: 0.9, source: 'clip', date: '2009-07-01', camera: 'X', has_gps: true, tags: ['beach'], description: '=cmd' },
    { id: 1, rel: 'b.jpg', path: 'b.jpg', category: 'car', confidence: 0.3, source: 'ollama', date: '2001-01-01', camera: null, has_gps: false, tags: [], description: 'a, "red" car' }];
  assert.deepEqual(filterPhotos(all, emptyFilter()).map(p => p.id), [1, 0]);
  assert.deepEqual(filterPhotos(all, { ...emptyFilter(), q: 'red' }).map(p => p.id), [1]);
  assert.deepEqual(filterPhotos(all, { ...emptyFilter(), gps: '1', year: '2009', tag: 'BEACH' }).map(p => p.id), [0]);
  assert.deepEqual(filterPhotos(all, { ...emptyFilter(), cmin: 0.5 }).map(p => p.id), [0]);
  const csv = toCsv(all); assert.match(csv, /"'=cmd"/); assert.match(csv, /"a, ""red"" car"/);
  assert.equal(toList(all), 'C:\\a\\beach.jpg\r\nb.jpg\r\n');
});
test('categories round-trip', () => {
  const text = 'model: ViT-L-14-quickgelu  # c\npretrained: openai\ncategories:\n  family:\n    - a family photo\n    - "kids: playing"\n  car:\n    - a car\n';
  const c = parseCategories(text); assert.equal(c.categories.length, 2); assert.equal(c.categories[0].prompts[1], 'kids: playing');
  c.categories.push({ name: 'boats', prompts: ['a boat'] });
  assert.deepEqual(parseCategories(serializeCategories(c)), c);
  assert.ok(validName('boats')); assert.ok(!validName('Boats'));
});
