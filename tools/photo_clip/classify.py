"""Local zero-shot photo classifier for archivetuna photos.

Walks a folder tree, scores each image against prompt sets from categories.yaml
with CLIP (open_clip) on CUDA, and appends one JSON line per image to --out.
Read-only on photos. Resumable: rows already in --out with the same
path+size+mtime are skipped. Model weights download once to the local HF cache;
no image data leaves the machine.
"""
import argparse, json, os, sys, time
from pathlib import Path

import yaml
from PIL import Image, ExifTags, ImageOps

try:
    import pillow_heif
    pillow_heif.register_heif_opener()
    HEIF = True
except Exception:
    HEIF = False

EXTS = {".jpg", ".jpeg", ".png", ".tif", ".tiff", ".webp"} | ({".heic", ".heif"} if HEIF else set())
SKIP_DIRS = {".git", "node_modules", "$RECYCLE.BIN", "System Volume Information", ".venv"}


def walk(root: Path):
    # skips every dot-folder, including each scan's ".index" at any depth
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS and not d.startswith("."))
        for f in sorted(filenames):
            if Path(f).suffix.lower() in EXTS:
                yield Path(dirpath) / f


def exif_info(img):
    out = {"exif_date": None, "camera": None, "has_gps": False, "width": img.width, "height": img.height}
    try:
        ex = img.getexif()
    except Exception:
        return out
    if not ex:
        return out
    tags = {ExifTags.TAGS.get(k, k): v for k, v in ex.items()}
    try:
        sub = ex.get_ifd(0x8769)  # Exif IFD
        tags.update({ExifTags.TAGS.get(k, k): v for k, v in sub.items()})
    except Exception:
        pass
    d = tags.get("DateTimeOriginal") or tags.get("DateTimeDigitized") or tags.get("DateTime")
    if isinstance(d, str) and len(d) >= 19 and d[:4].isdigit() and d[:4] != "0000":
        out["exif_date"] = d[:10].replace(":", "-") + "T" + d[11:19]
    make, model = str(tags.get("Make", "") or "").strip("\x00 "), str(tags.get("Model", "") or "").strip("\x00 ")
    cam = (model if make and model.lower().startswith(make.lower().split()[0]) else f"{make} {model}").strip()
    out["camera"] = cam or None
    try:
        out["has_gps"] = bool(ex.get_ifd(0x8825))
    except Exception:
        out["has_gps"] = False
    return out


def load_done(out_path: Path):
    done = {}
    if out_path.exists():
        with out_path.open(encoding="utf-8") as fh:
            for line in fh:
                try:
                    r = json.loads(line)
                    done[r["path"]] = (r["size"], r["mtime"])
                except Exception:
                    continue
    return done


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("root")
    ap.add_argument("--out", required=True, help="JSONL results file (appended)")
    ap.add_argument("--categories", default=str(Path(__file__).with_name("categories.yaml")))
    ap.add_argument("--batch", type=int, default=32)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--device", default=None)
    ap.add_argument("--skip-sidecars", action="store_true", help="skip photos that already have a <photo>.yaml sidecar")
    ap.add_argument("--thumbs", default=None, help="write 768px JPEG previews here for rows needing vision review")
    ap.add_argument("--thumb-below", type=float, default=0.0, help="confidence below which a preview is written")
    ap.add_argument("--thumb-labels", default="", help="comma list of labels that always get a preview")
    a = ap.parse_args()

    # Use cached CLIP weights without contacting Hugging Face; download only if they are not cached yet.
    online = os.environ.get("MEDIATUNA_HF_ONLINE") == "1"
    if not online:
        os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
    import torch, open_clip
    cfg = yaml.safe_load(Path(a.categories).read_text(encoding="utf-8"))
    cats = cfg["categories"]
    names = list(cats)
    device = a.device or ("cuda" if torch.cuda.is_available() else "cpu")
    print(json.dumps({"event": "loading", "model": cfg.get("model"), "device": device}), file=sys.stderr, flush=True)
    try:
        model, _, preprocess = open_clip.create_model_and_transforms(cfg.get("model", "ViT-L-14"), pretrained=cfg.get("pretrained", "openai"), device=device)
    except Exception as e:
        if online:
            raise
        print(json.dumps({"event": "downloading", "reason": str(e)[:200]}), file=sys.stderr, flush=True)
        os.environ["MEDIATUNA_HF_ONLINE"] = "1"
        os.environ.pop("HF_HUB_OFFLINE", None)
        sys.stderr.flush(); sys.stdout.flush()
        import subprocess
        sys.exit(subprocess.call([sys.executable] + sys.argv))
    model.eval()
    tok = open_clip.get_tokenizer(cfg.get("model", "ViT-L-14"))
    with torch.no_grad():
        emb = []
        for n in names:
            t = model.encode_text(tok(cats[n]).to(device)).float()
            t = t / t.norm(dim=-1, keepdim=True)
            m = t.mean(0)
            emb.append(m / m.norm())
        text = torch.stack(emb)

    root = Path(a.root).resolve()
    out_path = Path(a.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    done = load_done(out_path)
    todo = []
    skipped = 0
    for p in walk(root):
        if a.skip_sidecars and p.with_name(p.name + ".yaml").exists():
            skipped += 1
            continue
        st = p.stat()
        key = str(p)
        if done.get(key) == (st.st_size, int(st.st_mtime)):
            skipped += 1
            continue
        todo.append((p, st))
        if a.limit and len(todo) >= a.limit:
            break
    print(json.dumps({"event": "start", "device": device, "todo": len(todo), "skipped": skipped, "heic": HEIF}), file=sys.stderr, flush=True)

    t0 = time.time(); n = 0; failed = 0
    with out_path.open("a", encoding="utf-8") as fh:
        for i in range(0, len(todo), a.batch):
            chunk, tensors, metas = todo[i:i + a.batch], [], []
            for p, st in chunk:
                try:
                    with Image.open(p) as im:
                        meta = exif_info(im)
                        im = ImageOps.exif_transpose(im).convert("RGB")
                        tensors.append(preprocess(im))
                        im.thumbnail((768, 768))
                        metas.append((p, st, meta, im))
                except Exception as e:
                    failed += 1
                    print(json.dumps({"event": "error", "path": str(p), "error": str(e)[:200]}), file=sys.stderr, flush=True)
            if not tensors:
                continue
            with torch.no_grad():
                img = model.encode_image(torch.stack(tensors).to(device)).float()
                img = img / img.norm(dim=-1, keepdim=True)
                probs = (100.0 * img @ text.T).softmax(dim=-1).cpu().tolist()
            labels_always = {x for x in a.thumb_labels.split(",") if x}
            for (p, st, meta, small), pr in zip(metas, probs):
                scores = {names[j]: round(pr[j], 4) for j in range(len(names))}
                ranked = sorted(scores.items(), key=lambda kv: -kv[1])
                row = {"path": str(p), "size": st.st_size, "mtime": int(st.st_mtime),
                       "label": ranked[0][0], "confidence": ranked[0][1],
                       "margin": round(ranked[0][1] - ranked[1][1], 4), "scores": scores, **meta, "thumb": None}
                if a.thumbs and (ranked[0][1] < a.thumb_below or ranked[0][0] in labels_always):
                    import hashlib
                    tp = Path(a.thumbs) / (hashlib.sha1(f"{p}|{st.st_size}|{int(st.st_mtime)}".encode()).hexdigest() + ".jpg")
                    tp.parent.mkdir(parents=True, exist_ok=True)
                    small.save(tp, "JPEG", quality=85)
                    row["thumb"] = str(tp)
                fh.write(json.dumps(row) + "\n")
                n += 1
            fh.flush()
            print(json.dumps({"event": "progress", "done": n, "total": len(todo)}), file=sys.stderr, flush=True)
    dt = time.time() - t0
    print(json.dumps({"event": "done", "classified": n, "failed": failed, "skipped": skipped, "seconds": round(dt, 2),
                      "ms_per_image": round(1000 * dt / n, 1) if n else None, "model": cfg.get("model")}), file=sys.stderr, flush=True)


if __name__ == "__main__":
    main()
