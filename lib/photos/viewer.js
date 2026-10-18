// Moved from ArchiveTuna (TypeScript, feat/photos). Plain ESM; keep JSDoc-light like the rest of lib/.
/**
 * mediatuna photos view: loopback-only viewer/editor over <out>/photos.json.
 * Serves only files listed in the index (by numeric id, never by path), caches
 * previews in <out>/view-thumbs, and edits only sidecar YAML + photos.json.
 * Originals are opened read-only. No external network, no CDN.
 */
import { createServer } from "node:http";
import { createReadStream, existsSync, readFileSync, renameSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml, parseDocument, YAMLSeq } from "yaml";
import { findPython } from "./photos.js";
import { localEndpoint } from "./ollama.js";
import { VIEWER_HTML } from "./viewer-html.js";
const BROWSER_EXT = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif" };
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CATEGORY_RE = /^[a-z][a-z0-9-]{0,31}$/;
/** Apply an edit to sidecar YAML text, preserving comments and untouched notes. */
export function applySidecarEdit(text, e, today = new Date().toISOString().slice(0, 10)) {
    const doc = parseDocument(text);
    if (doc.errors.length)
        throw new Error("Sidecar YAML is invalid: " + doc.errors[0].message);
    if (e.category !== undefined) {
        if (doc.get("source") !== "human")
            doc.set("machine_category", doc.get("category") ?? null);
        doc.set("category", e.category);
        doc.set("source", "human");
        doc.set("confidence", 1);
    }
    if (e.tags !== undefined) {
        const s = new YAMLSeq();
        s.flow = true;
        for (const t of e.tags)
            s.add(doc.createNode(t));
        doc.set("tags", s);
    }
    if (e.notes) {
        if (!doc.has("notes") || doc.get("notes") == null)
            doc.set("notes", doc.createNode({}));
        for (const [k, v] of Object.entries(e.notes))
            if (v !== undefined)
                doc.setIn(["notes", k], doc.createNode(v));
    }
    doc.set("edited_on", today);
    return doc.toString();
}
export function validateEdit(raw) {
    const e = raw;
    const out = {};
    if (e.category !== undefined) {
        if (typeof e.category !== "string" || !CATEGORY_RE.test(e.category))
            throw new Error("bad category");
        out.category = e.category;
    }
    if (e.tags !== undefined) {
        if (!Array.isArray(e.tags) || e.tags.length > 30 || !e.tags.every(t => typeof t === "string" && t.length <= 60))
            throw new Error("bad tags");
        out.tags = [...new Set(e.tags.map(t => t.trim().toLowerCase()).filter(Boolean))];
    }
    if (e.notes !== undefined) {
        const n = e.notes, o = {};
        for (const k of ["story", "event"])
            if (n[k] !== undefined) {
                if (typeof n[k] !== "string" || n[k].length > 4000)
                    throw new Error("bad " + k);
                o[k] = n[k];
            }
        if (n.people !== undefined) {
            if (!Array.isArray(n.people) || !n.people.every(p => typeof p === "string" && p.length <= 100))
                throw new Error("bad people");
            o.people = n.people.map(p => p.trim()).filter(Boolean);
        }
        if (n.keep !== undefined) {
            if (n.keep !== null && typeof n.keep !== "boolean")
                throw new Error("bad keep");
            o.keep = n.keep;
        }
        out.notes = o;
    }
    return out;
}
function readNotes(sidecar) {
    try {
        const d = parseDocument(readFileSync(sidecar, "utf8")).toJS();
        return d?.notes ?? null;
    }
    catch {
        return null;
    }
}
export async function startViewer(outDir, opts = {}) {
    const log = opts.log ?? (() => { });
    const indexPath = join(outDir, "photos.json");
    if (!existsSync(indexPath))
        throw new Error("No photos.json in " + outDir + ". Run mediatuna photos <dir> --out " + outDir + " first.");
    let index = JSON.parse(readFileSync(indexPath, "utf8"));
    if (!Array.isArray(index.photos))
        throw new Error("Invalid photos.json");
    let photos = index.photos;
    const catPath = join(outDir, "categories.yaml");
    const allow = new Set(opts.allowOrigins ?? []);
    const thumbDir = join(outDir, "view-thumbs");
    const token = randomBytes(16).toString("hex");
    let port = 0;
    // thumbnail worker (persistent python process)
    let worker = null;
    let workerBuf = "";
    const pending = new Map();
    function thumb(src, dst, size) {
        if (existsSync(dst))
            return Promise.resolve(true);
        const waiting = pending.get(dst);
        if (waiting)
            return new Promise(r => waiting.push(r));
        if (!worker) {
            let py;
            try {
                py = findPython(opts.python);
            }
            catch {
                return Promise.resolve(false);
            }
            worker = spawn(py, [join(repoRoot, "tools", "photo_clip", "thumbs.py")], { stdio: ["pipe", "pipe", "inherit"] });
            worker.on("exit", () => { worker = null; for (const [, cbs] of pending)
                cbs.forEach(c => c(false)); pending.clear(); });
            worker.stdout.on("data", (d) => {
                workerBuf += d.toString();
                const lines = workerBuf.split(/\r?\n/);
                workerBuf = lines.pop();
                for (const l of lines) {
                    const [st, p] = l.split("\t");
                    const cbs = pending.get(p);
                    if (cbs) {
                        pending.delete(p);
                        cbs.forEach(c => c(st === "ok"));
                    }
                }
            });
        }
        return new Promise(r => { pending.set(dst, [r]); worker.stdin.write(`${size}\t${src}\t${dst}\n`); });
    }
    const thumbFile = (p, size) => {
        let st;
        try {
            st = statSync(p.path);
        }
        catch {
            return null;
        }
        return join(thumbDir, String(size), createHash("sha1").update(`${p.path}|${st.size}|${Math.floor(st.mtimeMs)}`).digest("hex") + ".jpg");
    };
    let saveTimer = null;
    const saveIndex = () => {
        const tmp = indexPath + ".tmp";
        writeFileSync(tmp, JSON.stringify(index, null, 1));
        renameSync(tmp, indexPath);
    };
    function edit(id, e) {
        const p = photos[id];
        if (!existsSync(p.sidecar))
            throw new Error("sidecar missing: " + p.sidecar);
        const next = applySidecarEdit(readFileSync(p.sidecar, "utf8"), e);
        const tmp = p.sidecar + ".tmp";
        writeFileSync(tmp, next, "utf8");
        renameSync(tmp, p.sidecar);
        if (e.category !== undefined) {
            p.category = e.category;
            p.source = "human";
            p.confidence = 1;
        }
        if (e.tags !== undefined)
            p.tags = e.tags;
        return p;
    }
    let curOrigin = "";
    const cors = () => allow.has(curOrigin) ? { "access-control-allow-origin": curOrigin, "vary": "origin", "access-control-allow-headers": "content-type, x-mediatuna-token", "access-control-allow-methods": "GET, POST" } : {};
    const send = (res, code, body, type = "application/json; charset=utf-8") => {
        res.writeHead(code, { ...cors(), "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
            "content-security-policy": "default-src 'self'; img-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'" });
        res.end(body);
    };
    const json = (res, code, v) => send(res, code, JSON.stringify(v));
    const body = (req) => new Promise((ok, fail) => {
        let s = "";
        req.on("data", d => { s += d; if (s.length > 2_000_000) {
            fail(new Error("too large"));
            req.destroy();
        } });
        req.on("end", () => { try {
            ok(JSON.parse(s || "{}"));
        }
        catch {
            fail(new Error("bad json"));
        } });
    });
    const idOf = (s) => { const n = Number(s); if (!/^\d+$/.test(s ?? "") || !photos[n])
        throw Object.assign(new Error("not in index"), { code: 404 }); return n; };
    const server = createServer(async (req, res) => {
        try {
            const host = req.headers.host ?? "";
            if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)
                return send(res, 421, "bad host", "text/plain");
            curOrigin = String(req.headers.origin ?? "");
            if (req.method === "OPTIONS") {
                res.writeHead(allow.has(curOrigin) ? 204 : 403, cors());
                return void res.end();
            }
            const u = new URL(req.url ?? "/", "http://127.0.0.1");
            const parts = u.pathname.split("/").filter(Boolean);
            if (req.method === "GET" && u.pathname === "/")
                return send(res, 200, VIEWER_HTML.replace("__TOKEN__", token), "text/html; charset=utf-8");
            if (req.method === "GET" && u.pathname === "/api/index") {
                return json(res, 200, { root: index.root, clip_model: index.clip_model, photos: photos.map((p, id) => ({ id, rel: p.rel, category: p.category, confidence: p.confidence, source: p.source, date: p.date, camera: p.camera, has_gps: p.has_gps, tags: p.tags, description: p.description, path: p.path })) });
            }
            if (req.method === "GET" && u.pathname === "/api/categories") {
                const p = existsSync(catPath) ? catPath : join(repoRoot, "tools", "photo_clip", "categories.yaml");
                return json(res, 200, { path: p, custom: p === catPath, text: readFileSync(p, "utf8") });
            }
            if (req.method === "GET" && u.pathname === "/api/models") {
                try {
                    const origin = localEndpoint({ url: opts.ollamaUrl ?? "http://localhost:11434", model: "x" });
                    const r = await fetch(origin + "/api/tags", { redirect: "error", signal: AbortSignal.timeout(5000) });
                    const d = await r.json();
                    return json(res, 200, { models: (d.models ?? []).filter(m => !m.remote_host && !m.remote_model && !/(?:^|[:-])cloud(?:$|[:-])/i.test(m.name)).map(m => m.name) });
                }
                catch (err) {
                    return json(res, 200, { models: [], error: err.message });
                }
            }
            if (req.method === "GET" && parts[0] === "api" && parts[1] === "photo") {
                const p = photos[idOf(parts[2])];
                return json(res, 200, { ...p, notes: readNotes(p.sidecar) });
            }
            if (req.method === "GET" && (parts[0] === "thumb" || parts[0] === "full")) {
                const p = photos[idOf(parts[1])];
                const ext = extname(p.path).toLowerCase();
                if (parts[0] === "full" && BROWSER_EXT[ext] && existsSync(p.path)) {
                    res.writeHead(200, { ...cors(), "content-type": BROWSER_EXT[ext], "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" });
                    return void createReadStream(p.path, { flags: "r" }).pipe(res);
                }
                const size = parts[0] === "full" ? 1600 : 256;
                const dst = thumbFile(p, size);
                if (!dst)
                    return send(res, 404, "missing", "text/plain");
                if (!(await thumb(p.path, dst, size))) {
                    if (BROWSER_EXT[ext] && existsSync(p.path)) {
                        res.writeHead(200, { "content-type": BROWSER_EXT[ext] });
                        return void createReadStream(p.path).pipe(res);
                    }
                    return send(res, 500, "thumbnail failed", "text/plain");
                }
                res.writeHead(200, { ...cors(), "content-type": "image/jpeg", "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" });
                return void createReadStream(dst).pipe(res);
            }
            if (req.method === "POST" && parts[0] === "api") {
                if (req.headers["x-mediatuna-token"] !== token)
                    return json(res, 403, { error: "bad token" });
                if (!(req.headers["content-type"] ?? "").startsWith("application/json"))
                    return json(res, 415, { error: "json only" });
                const b = await body(req);
                if (parts[1] === "reload") {
                    const next = JSON.parse(readFileSync(indexPath, "utf8"));
                    if (!Array.isArray(next.photos))
                        throw new Error("Invalid photos.json");
                    index = next;
                    photos = next.photos;
                    return json(res, 200, { photos: photos.length });
                }
                if (parts[1] === "categories") {
                    const text = String(b.text ?? "");
                    const cats = validateCategories(text);
                    const tmp = catPath + ".tmp";
                    writeFileSync(tmp, text, "utf8");
                    renameSync(tmp, catPath);
                    return json(res, 200, { path: catPath, categories: cats });
                }
                if (parts[1] === "edit" || parts[1] === "bulk") {
                    const ids = parts[1] === "edit" ? [idOf(parts[2])] : (Array.isArray(b.ids) ? b.ids.map(x => idOf(String(x))) : []);
                    if (!ids.length || ids.length > 100000)
                        return json(res, 400, { error: "no ids" });
                    const e = validateEdit(b.edit ?? {});
                    const done = [], failed = [];
                    for (const id of ids) {
                        try {
                            done.push(edit(id, e));
                        }
                        catch (err) {
                            failed.push(photos[id].rel + ": " + err.message);
                        }
                    }
                    saveIndex();
                    log(`edited ${done.length}${failed.length ? ", failed " + failed.length : ""}`);
                    return json(res, 200, { updated: done.length, failed });
                }
            }
            send(res, 404, "not found", "text/plain");
        }
        catch (err) {
            const code = err.code === 404 ? 404 : 400;
            json(res, code, { error: err.message });
        }
    });
    await new Promise((ok, fail) => { server.once("error", fail); server.listen(opts.port ?? 0, "127.0.0.1", () => ok()); });
    port = server.address().port;
    mkdirSync(thumbDir, { recursive: true });
    void saveTimer;
    return { server, token, url: `http://127.0.0.1:${port}/`, close: () => new Promise(r => { worker?.kill(); server.close(() => r()); server.closeAllConnections(); }) };
}
/** categories.yaml must be {model?, pretrained?, categories: {name: [prompt, ...]}} with names matching the CLIP/Ollama label rules. */
export function validateCategories(text) {
    const d = parseYaml(text);
    if (!d || typeof d !== "object" || !d.categories || typeof d.categories !== "object")
        throw new Error("categories.yaml needs a categories: map");
    const names = Object.keys(d.categories);
    if (names.length < 2 || names.length > 40)
        throw new Error("need 2-40 categories");
    for (const n of names) {
        if (!CATEGORY_RE.test(n))
            throw new Error("bad category name: " + n + " (lowercase letters, digits, dashes)");
        const ps = d.categories[n];
        if (!Array.isArray(ps) || !ps.length || !ps.every(p => typeof p === "string" && p.trim().length > 0 && p.length < 300))
            throw new Error("category " + n + " needs a list of prompt strings");
    }
    for (const k of ["model", "pretrained"])
        if (d[k] !== undefined && (typeof d[k] !== "string" || !/^[\w.-]+$/.test(d[k])))
            throw new Error("bad " + k);
    return names;
}
