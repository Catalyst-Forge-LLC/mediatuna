/**
 * `mediatuna photos ...` subcommands: local photo classification (CLIP + Ollama),
 * YAML sidecars beside photos, photos.json index, and a loopback viewer.
 * Originals are only ever read.
 */
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { statSync } from 'node:fs';
import { photosCommand } from './photos.js';
import { startViewer } from './viewer.js';
import { checkHealth, localEndpoint } from './ollama.js';
import { preflight } from './preflight.js';

export const PHOTOS_HELP = `mediatuna photos - classify a photo archive locally

Usage:
  mediatuna photos <dir> [--out DIR] [options]   CLIP sort, Ollama for unsure ones, <photo>.yaml sidecars + photos.json
  mediatuna photos view [--out DIR] [--port N]   loopback viewer/editor (127.0.0.1 only)
  mediatuna photos preflight <dir> --out DIR     checks + estimate as JSON (no photo content read)

Options:
  --out DIR          index, caches, previews (default ./mediatuna-photos)
  --threshold N      CLIP confidence below which Ollama reviews (0-1, default 0.6)
  --detail CATS      categories always sent to Ollama, comma separated
  --no-ollama        CLIP only
  --model NAME       local Ollama vision model (default gemma4:12b)
  --ollama-url URL   loopback Ollama origin (default http://localhost:11434)
  --categories FILE  categories YAML (default tools/photo_clip/categories.yaml)
  --reclassify       re-score and update machine-written sidecars (never source: human)
  --limit N          classify at most N new photos this run
  --dry-run          list what would be written; reads no photo content
  --app              (view) print a JSON handshake line for Photo Desk

Setup once: powershell -ExecutionPolicy Bypass -File tools/photo_clip/setup.ps1
`;

const APP_ORIGINS = ['http://tauri.localhost', 'https://tauri.localhost', 'tauri://localhost', 'http://127.0.0.1:1420', 'http://localhost:1420'];

export async function photosMain(argv) {
    const { positionals, values } = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
        out: { type: 'string' }, threshold: { type: 'string' }, detail: { type: 'string' }, 'no-ollama': { type: 'boolean' },
        model: { type: 'string' }, 'ollama-url': { type: 'string' }, categories: { type: 'string' }, reclassify: { type: 'boolean' },
        limit: { type: 'string' }, 'dry-run': { type: 'boolean' }, port: { type: 'string' }, app: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
    } });
    if (values.help || positionals.length === 0) { console.log(PHOTOS_HELP); return 0; }
    const out = resolve(values.out ?? 'mediatuna-photos');
    const ollama = { url: values['ollama-url'] ?? 'http://localhost:11434', model: values.model ?? 'gemma4:12b' };
    if (positionals[0] === 'preflight') {
        if (positionals.length !== 2) throw new Error('Usage: mediatuna photos preflight <dir> --out DIR');
        const r = await preflight({ root: positionals[1], out: values.out ? resolve(values.out) : '', model: ollama.model, ollamaUrl: ollama.url,
            threshold: values.threshold === undefined ? 0.6 : Number(values.threshold), noOllama: !!values['no-ollama'],
            limit: values.limit ? Number(values.limit) : 0, categories: values.categories });
        console.log(JSON.stringify(r));
        return 0;
    }
    if (positionals[0] === 'view') {
        if (positionals.length !== 1) throw new Error('Usage: mediatuna photos view --out DIR [--port N]');
        const port = values.port === undefined ? 0 : Number(values.port);
        if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port must be 0-65535.');
        localEndpoint(ollama);
        const v = await startViewer(out, { port, ollamaUrl: ollama.url, log: values.app ? console.error : console.log, allowOrigins: values.app ? APP_ORIGINS : [] });
        if (values.app) console.log(JSON.stringify({ event: 'viewer', url: v.url, token: v.token }));
        else console.log('Viewer on ' + v.url + ' (loopback only; Ctrl+C to stop)');
        await new Promise(() => {});
    }
    if (positionals.length !== 1) throw new Error('Expected one photo directory. See mediatuna photos --help.');
    if (values.port !== undefined || values.app) throw new Error('--port/--app are only for photos view.');
    const root = resolve(positionals[0]);
    if (!statSync(root).isDirectory()) throw new Error('Expected a directory: ' + positionals[0]);
    const threshold = values.threshold === undefined ? 0.6 : Number(values.threshold);
    if (!(threshold >= 0 && threshold <= 1)) throw new Error('--threshold must be between 0 and 1.');
    const limit = values.limit === undefined ? 0 : Number(values.limit);
    if (!Number.isInteger(limit) || limit < 0) throw new Error('--limit must be a whole number.');
    const useOllama = !values['no-ollama'];
    const dryRun = !!values['dry-run'];
    if (useOllama && !dryRun) { const h = await checkHealth(ollama); if (!h.ok) throw new Error(h.message + ' (or pass --no-ollama)'); }
    else if (useOllama) localEndpoint(ollama);
    const r = await photosCommand(root, ollama, { out, threshold, limit, ollama: useOllama, dryRun, reclassify: !!values.reclassify,
        detail: (values.detail ?? '').split(',').map(s => s.trim()).filter(Boolean), categories: values.categories }, console.log);
    console.log(JSON.stringify(r));
    return r.ollamaFailed ? 1 : 0;
}
