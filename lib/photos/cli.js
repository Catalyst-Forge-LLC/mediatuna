/**
 * `mediatuna photos ...` subcommands: local photo classification (CLIP + Ollama),
 * YAML sidecars beside photos, photos.json index, and a loopback viewer.
 * Originals are only ever read.
 */
import { parseArgs } from 'node:util';
import { join, resolve } from 'node:path';
import { existsSync, statSync } from 'node:fs';
import { photosCommand, indexDirFor } from './photos.js';
import { startViewer } from './viewer.js';
import { checkHealth, localEndpoint } from './ollama.js';
import { preflight } from './preflight.js';

export const PHOTOS_HELP = `mediatuna photos - classify a photo archive locally

Usage:
  mediatuna photos <dir> [options]        CLIP sort, Ollama for unsure ones; <photo>.yaml beside each photo
  mediatuna photos view <dir> [--port N]  loopback viewer/editor (127.0.0.1 only)
  mediatuna photos preflight <dir>        checks + estimate as JSON (no photo content read)

Results (photos.json, caches, thumbnails, edited categories) go in <dir>/.index, a hidden folder.
Every ".index" folder is skipped when scanning; photos that already have a sidecar (for example from an
earlier scan of a subfolder) are indexed from it without CLIP or Ollama.

Options:
  --threshold N      CLIP confidence below which Ollama reviews (0-1, default 0.6)
  --detail CATS      categories always sent to Ollama, comma separated
  --no-ollama        CLIP only
  --model NAME       local Ollama vision model (default gemma4:12b)
  --ollama-url URL   loopback Ollama origin (default http://localhost:11434)
  --categories FILE  categories YAML (default <dir>/.index/categories.yaml, else tools/photo_clip/categories.yaml)
  --reclassify       re-score photos with sidecars and update machine-written fields (never source: human)
  --limit N          classify at most N new photos this run
  --dry-run          list what would be written; reads no photo content
  --app              (view) print a JSON handshake line for Photo Desk

Setup once:
  Windows: powershell -ExecutionPolicy Bypass -File tools/photo_clip/setup.ps1
  macOS / Linux: bash tools/photo_clip/setup.sh
`;

const APP_ORIGINS = ['http://tauri.localhost', 'https://tauri.localhost', 'tauri://localhost', 'http://127.0.0.1:1420', 'http://localhost:1420'];

function folder(value) {
    if (!value) throw new Error('Expected a photo folder. See mediatuna photos --help.');
    const p = resolve(value);
    if (!existsSync(p) || !statSync(p).isDirectory()) throw new Error('Expected a directory: ' + value);
    return p;
}

export async function photosMain(argv) {
    const { positionals, values } = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
        threshold: { type: 'string' }, detail: { type: 'string' }, 'no-ollama': { type: 'boolean' },
        model: { type: 'string' }, 'ollama-url': { type: 'string' }, categories: { type: 'string' }, reclassify: { type: 'boolean' },
        limit: { type: 'string' }, 'dry-run': { type: 'boolean' }, port: { type: 'string' }, app: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
    } });
    if (values.help || positionals.length === 0) { console.log(PHOTOS_HELP); return 0; }
    const ollama = { url: values['ollama-url'] ?? 'http://localhost:11434', model: values.model ?? 'gemma4:12b' };
    const threshold = values.threshold === undefined ? 0.6 : Number(values.threshold);
    if (!(threshold >= 0 && threshold <= 1)) throw new Error('--threshold must be between 0 and 1.');
    const limit = values.limit === undefined ? 0 : Number(values.limit);
    if (!Number.isInteger(limit) || limit < 0) throw new Error('--limit must be a whole number.');
    const sub = positionals[0];
    if (sub === 'preflight') {
        if (positionals.length !== 2) throw new Error('Usage: mediatuna photos preflight <dir>');
        const r = await preflight({ root: positionals[1], model: ollama.model, ollamaUrl: ollama.url, threshold, noOllama: !!values['no-ollama'], limit, categories: values.categories });
        console.log(JSON.stringify(r));
        return 0;
    }
    if (sub === 'view') {
        if (positionals.length !== 2) throw new Error('Usage: mediatuna photos view <dir> [--port N]');
        const port = values.port === undefined ? 0 : Number(values.port);
        if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port must be 0-65535.');
        localEndpoint(ollama);
        const v = await startViewer(indexDirFor(folder(positionals[1])), { port, ollamaUrl: ollama.url, log: values.app ? console.error : console.log, allowOrigins: values.app ? APP_ORIGINS : [] });
        if (values.app) console.log(JSON.stringify({ event: 'viewer', url: v.url, token: v.token }));
        else console.log('Viewer on ' + v.url + ' (loopback only; Ctrl+C to stop)');
        await new Promise(() => {});
    }
    if (positionals.length !== 1) throw new Error('Expected one photo folder. See mediatuna photos --help.');
    if (values.port !== undefined || values.app) throw new Error('--port/--app are only for photos view.');
    const root = folder(positionals[0]);
    const useOllama = !values['no-ollama'];
    const dryRun = !!values['dry-run'];
    if (useOllama && !dryRun) { const h = await checkHealth(ollama); if (!h.ok) throw new Error(h.message + ' (or pass --no-ollama)'); }
    else if (useOllama) localEndpoint(ollama);
    const custom = join(indexDirFor(root), 'categories.yaml');
    const categories = values.categories ?? (existsSync(custom) ? custom : undefined);
    const r = await photosCommand(root, ollama, { threshold, limit, ollama: useOllama, dryRun, reclassify: !!values.reclassify,
        detail: (values.detail ?? '').split(',').map(s => s.trim()).filter(Boolean), categories }, console.log);
    console.log(JSON.stringify(r));
    return r.ollamaFailed ? 1 : 0;
}
