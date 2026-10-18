/**
 * Pre-flight checks for a photos run (used by Photo Desk before Start).
 * Read-only on the photo tree: counts files and existing sidecars, never opens image content.
 * The only write is a probe file created and removed inside the index folder.
 */
import { accessSync, constants, existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, isAbsolute, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { walkPhotos, sidecarPath, findPython } from './photos.js';
import { checkHealth, localEndpoint } from './ollama.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** Rough per-image costs measured on an RTX 4000 Ada laptop (see docs/photos.md). */
export const EST = { clipSec: 0.2, ollamaSec: 25, ollamaShareGuess: 0.4 };

export const isInside = (child, parent) => { const r = relative(resolve(parent), resolve(child)); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };

function checkOut(out) {
    try {
        if (existsSync(out) && !statSync(out).isDirectory()) return { ok: false, error: 'Index path exists and is not a folder.' };
        if (!existsSync(out)) {
            let parent = dirname(out);
            while (!existsSync(parent) && dirname(parent) !== parent) parent = dirname(parent);
            accessSync(parent, constants.W_OK);
            return { ok: true, hasIndex: false, willCreate: true };
        }
        const probe = join(out, `.mediatuna-write-test-${process.pid}`);
        writeFileSync(probe, 'ok', { flag: 'wx' }); unlinkSync(probe);
        return { ok: true, hasIndex: existsSync(join(out, 'photos.json')) };
    } catch (e) { return { ok: false, error: 'Index folder is not writable: ' + e.message }; }
}

function gpu() {
    try {
        const name = execFileSync('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader'], { encoding: 'utf8', timeout: 5000, windowsHide: true }).trim().split(/\r?\n/)[0];
        return { ok: !!name, name: name || null };
    } catch { return { ok: false, name: null }; }
}

export function categoriesFor(out, categories) {
    const p = categories ? resolve(categories) : existsSync(join(out, 'categories.yaml')) ? join(out, 'categories.yaml') : join(repoRoot, 'tools', 'photo_clip', 'categories.yaml');
    try { return { path: p, custom: p !== join(repoRoot, 'tools', 'photo_clip', 'categories.yaml'), names: Object.keys(parseYaml(readFileSync(p, 'utf8'))?.categories ?? {}) }; }
    catch (e) { return { path: p, custom: false, names: [], error: e.message }; }
}

/** Share of CLIP rows below threshold from an earlier run in this index, if any. */
function knownShare(out, threshold) {
    const f = join(out, 'photos-clip.jsonl');
    if (!existsSync(f)) return null;
    let n = 0, low = 0;
    for (const line of readFileSync(f, 'utf8').split(/\r?\n/)) { if (!line) continue; try { const r = JSON.parse(line); n++; if (r.confidence < threshold) low++; } catch { /* skip */ } }
    return n ? low / n : null;
}

export async function preflight({ root, out, model = 'gemma4:12b', ollamaUrl = 'http://localhost:11434', threshold = 0.6, noOllama = false, limit = 0, categories }) {
    const errors = [], warnings = [];
    const res = { ok: false, errors, warnings, root: null, out: null, photos: 0, withSidecar: 0, todo: 0, scanCapped: false, gpu: gpu(), python: null,
        ollama: { checked: !noOllama, ok: false, message: '', models: [], modelPresent: false }, categories: null, estimate: null, index: null };
    if (!root) errors.push('Choose the photos folder.');
    else {
        res.root = resolve(root);
        if (!existsSync(res.root) || !statSync(res.root).isDirectory()) errors.push('Photos folder not found: ' + res.root);
    }
    if (!out) errors.push('Choose the library / index folder.');
    else {
        res.out = resolve(out);
        if (res.root && isInside(res.out, res.root)) warnings.push('The index folder is inside the photos folder. It is skipped when scanning, but a sibling folder such as "' + res.root + '-index" keeps the photo tree clean.');
        if (res.root && isInside(res.root, res.out) && res.root !== res.out) warnings.push('The photos folder is inside the index folder.');
        const o = checkOut(res.out); res.index = o; if (!o.ok) errors.push(o.error);
    }
    try { res.python = { ok: true, path: findPython() }; } catch (e) { res.python = { ok: false, error: e.message }; errors.push(e.message); }
    if (!res.gpu.ok) warnings.push('No NVIDIA GPU detected (nvidia-smi). CLIP will run on the CPU and be much slower.');
    if (res.root && !errors.some(e => e.startsWith('Photos folder'))) {
        const cap = 500000;
        for (const p of walkPhotos(res.root)) {
            if (res.out && isInside(p, res.out)) continue;
            res.photos++; if (existsSync(sidecarPath(p))) res.withSidecar++;
            if (res.photos >= cap) { res.scanCapped = true; break; }
        }
        res.todo = res.photos - res.withSidecar;
        if (!res.photos) errors.push('No photos (jpg, jpeg, png, tif, webp, heic) found under ' + res.root);
    }
    res.categories = categoriesFor(res.out ?? '', categories);
    if (!noOllama) {
        try {
            localEndpoint({ url: ollamaUrl, model });
            const origin = new URL(ollamaUrl).origin;
            const r = await fetch(origin + '/api/tags', { redirect: 'error', signal: AbortSignal.timeout(4000) });
            const d = await r.json();
            res.ollama.models = (d.models ?? []).filter(m => !m.remote_host && !m.remote_model && !/(?:^|[:-])cloud(?:$|[:-])/i.test(m.name)).map(m => m.name);
            res.ollama.modelPresent = res.ollama.models.some(m => m === model || m === model + ':latest');
            const h = res.ollama.modelPresent ? await checkHealth({ url: ollamaUrl, model }) : { ok: false, message: 'Model ' + model + ' is not downloaded.' };
            res.ollama.ok = h.ok; res.ollama.message = h.message;
        } catch (e) { res.ollama.message = 'Ollama not reachable at ' + ollamaUrl + ' (' + e.message + ')'; }
        if (!res.ollama.ok) errors.push(res.ollama.message + ' Start Ollama, pick another model, or choose CLIP only.');
    }
    const n = limit ? Math.min(limit, res.todo) : res.todo;
    const share = knownShare(res.out ?? '', threshold);
    const ollamaN = noOllama ? 0 : Math.round(n * (share ?? EST.ollamaShareGuess));
    res.estimate = { photos: n, clipSec: n * EST.clipSec * (res.gpu.ok ? 1 : 10), ollamaPhotos: ollamaN, ollamaSec: ollamaN * EST.ollamaSec, shareSource: share == null ? 'guess' : 'previous run' };
    res.ok = errors.length === 0;
    return res;
}
