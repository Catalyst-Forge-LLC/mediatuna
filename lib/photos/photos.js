// Moved from ArchiveTuna (TypeScript, feat/photos). Plain ESM; keep JSDoc-light like the rest of lib/.
/**
 * mediatuna photos: hybrid local photo classification.
 * 1. tools/photo_clip/classify.py (CLIP zero-shot on the local GPU) -> <out>/photos-clip.jsonl
 * 2. Low-confidence or flagged rows -> local Ollama vision (ollama.ts loopback/cloud guards)
 * 3. <photo>.<ext>.yaml sidecar beside each photo (flag 'wx', never overwritten) + <out>/photos.json
 * Originals are only read. Nothing leaves the machine.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { generateJson } from "./ollama.js";
import { parseFilenameDate } from "../filename-dates.js";
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
import { createHash } from "node:crypto";
import { parseDocument } from "yaml";
export const PHOTO_EXTS = new Set([".jpg", ".jpeg", ".png", ".tif", ".tiff", ".webp", ".heic", ".heif"]);
const SKIP = new Set([".git", "node_modules", "$RECYCLE.BIN", "System Volume Information", ".venv"]);
export function* walkPhotos(root) {
    let entries;
    try {
        entries = readdirSync(root, { withFileTypes: true });
    }
    catch {
        return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
        if (e.isDirectory()) {
            if (!SKIP.has(e.name) && !e.name.startsWith("."))
                yield* walkPhotos(join(root, e.name));
        }
        else if (e.isFile() && PHOTO_EXTS.has(extname(e.name).toLowerCase()))
            yield join(root, e.name);
    }
}
export const sidecarPath = (photo) => photo + ".yaml";
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export function findPython(explicit) {
    const cands = [explicit, process.env.MEDIATUNA_PYTHON, process.env.ARCHIVETUNA_PYTHON,
        join(repoRoot, "tools", "photo_clip", ".venv", "Scripts", "python.exe"),
        join(repoRoot, "tools", "photo_clip", ".venv", "bin", "python")].filter(Boolean);
    const hit = cands.find(c => existsSync(c));
    if (!hit)
        throw new Error("CLIP helper venv not found. Run: powershell -ExecutionPolicy Bypass -File tools/photo_clip/setup.ps1 (or set MEDIATUNA_PYTHON).");
    return hit;
}
export function runClip(root, jsonl, opts, log) {
    const script = join(repoRoot, "tools", "photo_clip", "classify.py");
    const args = [script, root, "--exclude", opts.out, "--out", jsonl, "--thumbs", join(opts.out, "thumbs"),
        "--thumb-below", String(opts.ollama ? opts.threshold : 0), "--thumb-labels", opts.ollama ? opts.detail.join(",") : ""];
    if (opts.limit)
        args.push("--limit", String(opts.limit));
    if (opts.categories)
        args.push("--categories", resolve(opts.categories));
    return new Promise((ok, fail) => {
        const child = spawn(findPython(opts.python), args, { stdio: ["ignore", "inherit", "pipe"], env: { ...process.env, HF_HUB_DISABLE_TELEMETRY: "1" } });
        let done = {}, buf = "";
        child.stderr.on("data", (d) => {
            buf += d.toString();
            const lines = buf.split(/\r?\n/);
            buf = lines.pop();
            for (const line of lines) {
                try {
                    const ev = JSON.parse(line);
                    if (ev.event === "done")
                        done = ev;
                    else if (ev.event !== "progress")
                        log("clip " + line);
                    else if (ev.event === "progress")
                        log(`clip ${ev.done}/${ev.total}`);
                }
                catch {
                    if (line.trim())
                        log("clip: " + line);
                }
            }
        });
        child.on("error", fail);
        child.on("close", code => code === 0 ? ok(done) : fail(new Error("CLIP helper exited " + code)));
    });
}
export function readClipRows(jsonl) {
    const rows = new Map();
    if (!existsSync(jsonl))
        return rows;
    for (const line of readFileSync(jsonl, "utf8").split(/\r?\n/)) {
        if (!line.trim())
            continue;
        try {
            const r = JSON.parse(line);
            rows.set(r.path, r);
        }
        catch { /* torn line; ignore */ }
    }
    return rows;
}
export function needsVision(r, threshold, detail) {
    return r.confidence < threshold || detail.includes(r.label);
}
/** Camera/phone names (IMG_20190704_140322, PXL_20230101_235959123) normalized so MediaTuna's own parser reads them. */
export function cameraStem(name) {
    return name.replace(/^(?:IMG|VID|PXL|MVIMG|PANO|DSC|Screenshot)[_-](?=\d{8}[ _-]\d{6})/i, "").replace(/^(\d{8}[ _-]\d{6})\d{1,3}(?=\D|$)/, "$1");
}
/** Date for a photo: EXIF, then MediaTuna filename conventions (lib/filename-dates.js), then mtime. */
export function photoDate(r, file) {
    if (r.exif_date)
        return { date: r.exif_date, source: "exif" };
    const f = parseFilenameDate(cameraStem(basename(file)));
    if (f) {
        const p = f.parsed;
        const date = `${p.year}-${p.month}-${p.day}` + (p.hasTime ? `T${p.hour}:${p.minute}:${p.second}` : "");
        return { date, source: f.source === "filename" ? "filename" : "filename-" + f.source };
    }
    return { date: new Date(r.mtime * 1000).toISOString().slice(0, 19), source: "mtime" };
}
export const visionSchema = (cats) => ({
    type: "object",
    properties: {
        category: { type: "string", enum: cats },
        description: { type: "string", description: "one or two plain sentences describing the photo" },
        tags: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 8 },
        people_count: { type: "integer", minimum: 0 },
    },
    required: ["category", "description", "tags", "people_count"],
});
const visionPrompt = (cats, r, rel) => `You are sorting a family photo archive. Classify this photo into exactly one category: ${cats.join(", ")}.\n` +
    `family = people, family, friends, events. car = vehicles. check = bank checks, money orders, deposit slips. ` +
    `document = receipts, papers, forms, screenshots. landscape = scenery, sky, cities. pets = animals. food = meals. other = anything else.\n` +
    `A fast classifier guessed "${r.label}" (${Math.round(r.confidence * 100)}%); correct it if wrong.\n` +
    `File path clue: ${rel.replaceAll("\\", "/")}\n` +
    `Give a short factual description (no names, do not read out account numbers), 2-8 lowercase tags, and the number of visible people.`;
const q = (s) => JSON.stringify(s);
export function photoSidecarYaml(e, r, clipModel) {
    const top = Object.entries(r.scores).sort((a, b) => b[1] - a[1]).slice(0, 3);
    const lines = [
        "# generated by mediatuna photos; edit freely, mediatuna never overwrites this file",
        `file: ${q(basename(e.path))}`,
        `path: ${q(e.rel.replaceAll("\\", "/"))}`,
        `size_bytes: ${r.size}`,
        `category: ${q(e.category)}`,
        `confidence: ${e.confidence}`,
        `source: ${e.source}`,
        `clip_label: ${q(r.label)}`,
        `clip_scores: {${top.map(([k, v]) => `${k}: ${v}`).join(", ")}}`,
        `date: ${e.date ? q(e.date) : "null"}`,
        `date_source: ${e.date_source}  # exif | filename | mtime (mtime may be copy noise)`,
        `camera: ${e.camera ? q(e.camera) : "null"}`,
        `has_gps: ${e.has_gps}`,
        `dimensions: [${r.width}, ${r.height}]`,
        `tags: [${e.tags.map(q).join(", ")}]`,
        `description: ${e.description ? q(e.description) : "null"}`,
        `model: ${q(e.model)}`,
        `clip_model: ${q(clipModel)}`,
        `classified_on: ${q(new Date().toISOString().slice(0, 10))}`,
        "notes:            # yours; mediatuna never touches this block",
        '  people: []',
        '  event: ""',
        '  keep: null',
        '  story: ""',
    ];
    return lines.join("\n") + "\n";
}
export async function photosCommand(root, ollama, opts, log) {
    const cfgPath = opts.categories ? resolve(opts.categories) : join(repoRoot, "tools", "photo_clip", "categories.yaml");
    const catText = readFileSync(cfgPath, "utf8");
    const catDoc = (parseDocument(catText).toJS() ?? {});
    const clipModel = (catDoc.model ?? "ViT-L-14") + "/" + (catDoc.pretrained ?? "openai");
    const cats = Object.keys(catDoc.categories ?? {});
    if (cats.length < 2)
        throw new Error("No categories in " + cfgPath);
    if (opts.dryRun) {
        const res = { photos: 0, clip: 0, ollama: 0, ollamaFailed: 0, written: 0, existing: 0, counts: {}, clipMsPerImage: null, ollamaMsPerImage: null, index: join(opts.out, "photos.json"), reclassified: 0 };
        for (const p of walkPhotos(root)) {
            if (resolve(p).toLowerCase().startsWith(resolve(opts.out).toLowerCase() + (process.platform === "win32" ? "\\" : "/"))) continue;
            if (opts.limit && res.photos >= opts.limit)
                break;
            res.photos++;
            if (existsSync(sidecarPath(p))) {
                res.existing++;
                continue;
            }
            log("Would classify and write " + sidecarPath(p));
        }
        log(`Would run CLIP (${clipModel}) locally, send confidence < ${opts.threshold}${opts.detail.length ? " or " + opts.detail.join("/") : ""} to ${opts.ollama ? "local " + ollama.model : "nothing (--no-ollama)"}, and write ${res.index}.`);
        log("Dry-run: no photo content read, model calls, or writes.");
        return res;
    }
    mkdirSync(opts.out, { recursive: true });
    // A custom categories file gets its own CLIP results file, so editing categories re-scores without deleting anything.
    const jsonl = join(opts.out, opts.categories ? `photos-clip-${createHash("sha1").update(catText).digest("hex").slice(0, 8)}.jsonl` : "photos-clip.jsonl");
    const clipDone = await runClip(root, jsonl, opts, log);
    const rows = readClipRows(jsonl);
    const cachePath = join(opts.out, "photos-ollama.json");
    const cache = (existsSync(cachePath) ? readJson(cachePath) : null) ?? {};
    const prev = existsSync(join(opts.out, "photos.json")) ? (readJson(join(opts.out, "photos.json"))?.photos ?? []) : [];
    const index = new Map(prev.map(e => [e.path, e]));
    const res = { photos: 0, clip: 0, ollama: 0, ollamaFailed: 0, written: 0, existing: 0, counts: {}, clipMsPerImage: clipDone.ms_per_image ?? null, ollamaMsPerImage: null, index: join(opts.out, "photos.json"), reclassified: 0 };
    let ollamaMs = 0, ollamaN = 0;
    const rootAbs = resolve(root);
    if (opts.ollama) {
        let queued = 0;
        for (const r of rows.values())
            if (needsVision(r, opts.threshold, opts.detail) && !cache[`${r.path}|${r.size}|${r.mtime}`] && (opts.reclassify || !existsSync(sidecarPath(r.path))))
                queued++;
        log(`ollama-queue ${queued}`);
    }
    for (const r of rows.values()) {
        const rel = relative(rootAbs, r.path);
        if (rel.startsWith("..") || resolve(rootAbs, rel) !== resolve(r.path))
            continue;
        let st;
        try {
            st = statSync(r.path);
        }
        catch {
            continue;
        }
        if (st.size !== r.size || Math.floor(st.mtimeMs / 1000) !== r.mtime)
            continue; // stale row; next CLIP run refreshes it
        res.photos++;
        const sc = sidecarPath(r.path);
        const key = `${r.path}|${r.size}|${r.mtime}`;
        let vision = cache[key];
        if (vision && !cats.includes(vision.category))
            vision = undefined; // categories changed since cached
        if (!vision && opts.ollama && needsVision(r, opts.threshold, opts.detail) && (opts.reclassify || !existsSync(sc))) {
            try {
                const t0 = Date.now();
                const img = (r.thumb && existsSync(r.thumb) ? readFileSync(r.thumb) : readFileSync(r.path)).toString("base64");
                const v = await generateJson(ollama, visionPrompt(cats, r, rel), visionSchema(cats), { images: [img] });
                if (!cats.includes(v.category))
                    v.category = "other";
                vision = { ...v, tags: v.tags.map(t => t.toLowerCase().trim()).filter(Boolean).slice(0, 8), model: ollama.model };
                cache[key] = vision;
                writeFileSync(cachePath, JSON.stringify(cache, null, 1));
                ollamaMs += Date.now() - t0;
                ollamaN++;
                log(`ollama ${rel}: ${r.label} ${r.confidence} -> ${vision.category} (${Date.now() - t0} ms)`);
            }
            catch (err) {
                res.ollamaFailed++;
                log(`FAIL ollama ${rel}: ${err.message}`);
            }
        }
        const { date, source } = photoDate(r, r.path);
        const e = {
            path: r.path, rel: rel.replaceAll("\\", "/"), sidecar: sc,
            category: vision?.category ?? r.label, confidence: vision ? 1 : r.confidence, source: vision ? "ollama" : "clip",
            clip_label: r.label, date, date_source: source, camera: r.camera, has_gps: r.has_gps,
            tags: vision?.tags ?? [r.label], description: vision?.description ?? null,
            model: vision?.model ?? clipModel, sidecar_status: "written",
        };
        if (vision)
            res.ollama++;
        else
            res.clip++;
        if (existsSync(sc)) {
            e.sidecar_status = "existing";
            res.existing++;
            const text = readFileSync(sc, "utf8");
            const human = /^source:\s*"?human"?\s*$/m.test(text);
            if (human) {
                const old = index.get(e.path);
                if (old) {
                    e.category = old.category;
                    e.source = old.source;
                    e.confidence = old.confidence;
                    e.tags = old.tags;
                }
            }
            else if (opts.reclassify) {
                const next = updateMachineFields(text, e, r);
                if (next !== text) {
                    const tmp = sc + ".tmp";
                    writeFileSync(tmp, next, "utf8");
                    renameSync(tmp, sc);
                    res.reclassified++;
                }
            }
        }
        else {
            writeFileSync(sc, photoSidecarYaml(e, r, clipModel), { encoding: "utf8", flag: "wx" });
            res.written++;
        }
        res.counts[e.category] = (res.counts[e.category] ?? 0) + 1;
        index.set(e.path, e);
    }
    res.ollamaMsPerImage = ollamaN ? Math.round(ollamaMs / ollamaN) : null;
    writeFileSync(res.index, JSON.stringify({ generated: new Date().toISOString(), root: rootAbs, clip_model: clipModel, threshold: opts.threshold, photos: [...index.values()] }, null, 1));
    return res;
}
/** Reclassify: update machine-written fields of a non-human sidecar; notes and anything else are kept. */
export function updateMachineFields(text, e, r) {
    const doc = parseDocument(text);
    if (doc.errors.length || doc.get("source") === "human")
        return text;
    const top = Object.fromEntries(Object.entries(r.scores).sort((a, b) => b[1] - a[1]).slice(0, 3));
    doc.set("category", e.category);
    doc.set("confidence", e.confidence);
    doc.set("source", e.source);
    doc.set("clip_label", r.label);
    const sc = doc.createNode(top);
    sc.flow = true;
    doc.set("clip_scores", sc);
    if (e.description)
        doc.set("description", e.description);
    if (e.source === "ollama") {
        const t = doc.createNode(e.tags);
        t.flow = true;
        doc.set("tags", t);
    }
    doc.set("model", e.model);
    doc.set("reclassified_on", new Date().toISOString().slice(0, 10));
    return doc.toString();
}
