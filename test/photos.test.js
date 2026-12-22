import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { walkPhotos, needsVision, photoDate, photoSidecarYaml, sidecarPath, photosCommand } from '../lib/photos/photos.js';

const cli = fileURLToPath(new URL('../index.js', import.meta.url));

test('photo dates use MediaTuna filename conventions plus camera names', () => {
  const r = { exif_date: null, mtime: 1600000000 };
  assert.deepEqual(photoDate(r, '2019-07-04_14-03-22_IMG_1.jpg'), { date: '2019-07-04T14:03:22', source: 'filename' });
  assert.equal(photoDate(r, 'MTIME_2019-07-04_14-03-22.jpg').source, 'filename-mtime');
  assert.equal(photoDate(r, 'IMG_20190704_140322.jpg').date, '2019-07-04T14:03:22');
  assert.equal(photoDate(r, 'PXL_20230101_235959123.jpg').date, '2023-01-01T23:59:59');
  assert.equal(photoDate(r, '20190704_140322.jpg').date, '2019-07-04T14:03:22');
  assert.equal(photoDate(r, '2019-07-04 party.jpg').date, '2019-07-04');
  assert.equal(photoDate(r, 'IMG_1234.JPG').source, 'mtime');
  assert.equal(photoDate(r, '2019-13-04.jpg').source, 'mtime');
});

test('walk, thresholds, date fallback, sidecar text', () => {
  const root = mkdtempSync(join(tmpdir(), 'at-photos-'));
  mkdirSync(join(root, '2020', '05'), { recursive: true }); mkdirSync(join(root, '.hidden'));
  for (const f of ['2020/05/a.JPG', '2020/05/b.heic', '2020/05/c.txt', '.hidden/d.jpg']) writeFileSync(join(root, f), 'x');
  assert.deepEqual([...walkPhotos(root)].map(p => p.slice(root.length + 1).replaceAll('\\', '/')), ['2020/05/a.JPG', '2020/05/b.heic']);
  const row = { path: join(root, '2020/05/a.JPG'), size: 1, mtime: 1600000000, label: 'car', confidence: 0.4, margin: 0.1, scores: { car: 0.4, family: 0.3 }, exif_date: null, camera: null, has_gps: false, width: 1, height: 1, thumb: null };
  assert.equal(needsVision(row, 0.6, []), true);
  assert.equal(needsVision({ ...row, confidence: 0.9 }, 0.6, []), false);
  assert.equal(needsVision({ ...row, confidence: 0.9 }, 0.6, ['car']), true);
  assert.equal(photoDate(row, 'IMG_20190704_140322.jpg').source, 'filename');
  assert.equal(photoDate(row, 'x.jpg').source, 'mtime');
  assert.equal(photoDate({ ...row, exif_date: '2001-02-03T04:05:06' }, 'x.jpg').date, '2001-02-03T04:05:06');
  const y = photoSidecarYaml({ path: row.path, rel: '2020/05/a.JPG', sidecar: '', category: 'car', confidence: 0.4, source: 'clip', clip_label: 'car', date: null, date_source: 'mtime', camera: null, has_gps: false, tags: ['car'], description: 'a "red" car', model: 'm', sidecar_status: 'written' }, row, 'ViT');
  assert.match(y, /category: "car"/); assert.match(y, /description: "a \\"red\\" car"/); assert.match(y, /^notes:/m);
  assert.equal(sidecarPath('a.JPG'), 'a.JPG.yaml');
});

test('dry-run reads no content and writes nothing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'at-photos-'));
  writeFileSync(join(root, 'a.jpg'), 'x'); writeFileSync(join(root, 'b.jpg'), 'x'); writeFileSync(join(root, 'b.jpg.yaml'), 'mine');
  const lines = [];
  const r = await photosCommand(root, { url: 'http://127.0.0.1:11434', model: 'm' }, { threshold: 0.6, limit: 0, ollama: true, dryRun: true, detail: [] }, l => lines.push(l));
  assert.equal(r.photos, 2); assert.equal(r.existing, 1);
  assert.ok(!existsSync(join(root, '.index'))); assert.ok(!existsSync(join(root, 'a.jpg.yaml')));
  assert.equal(readFileSync(join(root, 'b.jpg.yaml'), 'utf8'), 'mine');
});

test('top-level help and photos help mention the photo workflow', () => {
  const top = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' });
  assert.equal(top.status, 0, top.stderr);
  assert.match(top.stdout, /mediatuna photos --help/);
  const photos = spawnSync(process.execPath, [cli, 'photos', '--help'], { encoding: 'utf8' });
  assert.equal(photos.status, 0, photos.stderr);
  assert.match(photos.stdout, /mediatuna photos <dir>/);
  assert.match(photos.stdout, /setup\.sh/);
});
