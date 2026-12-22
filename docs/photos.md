# Photos

`mediatuna photos <dir>` sorts a photo archive into categories entirely on your own machine. Use it for camera dumps (`2009/07/IMG_1234.JPG`) when you want to find the family photos among the car pictures, check deposits, receipts and screenshots.

The photo CLI ships in the npm package and in a checkout. CLIP still needs a one-time Python setup. Photo Desk is a checkout app. Originals are only read.

## How it works

1. **CLIP pass (fast, GPU when available).** `tools/photo_clip/classify.py` scores every image against the prompt sets in `tools/photo_clip/categories.yaml` with an open_clip model (default ViT-L/14, OpenAI weights). It uses CUDA when a GPU is present, otherwise the CPU. Results are appended to `<dir>/.index/photos-clip.jsonl`. Re-runs skip rows whose path, size and mtime are unchanged, so an interrupted run resumes.
2. **Vision pass (slow, only the unsure ones).** Photos with CLIP confidence below `--threshold` (default 0.6), or in a `--detail` category, go to a local Ollama vision model (default `gemma4:12b`) through the same loopback-only, no-cloud-model guard MediaTuna uses everywhere. It sends a 768px preview (in `<dir>/.index/thumbs`), not the original, and returns category, description, tags and people count against a JSON schema. Answers are cached in `<dir>/.index/photos-ollama.json`.
3. **Sidecars + index.** Each photo gets `<photo>.<ext>.yaml` beside it, for example `IMG_1234.JPG.yaml`. The file is created with `wx` and is never overwritten, so your edits and the `notes:` block are safe. `<dir>/.index/photos.json` indexes every photo for the viewer.

Originals are opened read-only. They are never moved, renamed, re-encoded or tagged.

## Where results go

Everything except the sidecars goes in a hidden `.index` folder inside the folder you scan: `photos.json`, the CLIP results (`photos-clip*.jsonl`), the Ollama cache, previews (`thumbs`, `view-thumbs`) and categories you edit (`categories.yaml`). On Windows the folder is marked hidden.

- Every folder named `.index`, at any depth, is skipped when scanning.
- **Nested scans:** if you scanned `D:\Photos\2009` earlier and now scan `D:\Photos`, photos that already have a sidecar are added to the new index straight from their sidecar. They are not re-run through CLIP or Ollama (unless `--reclassify`). The child `D:\Photos\2009\.index` is ignored, and caches are not merged.

## Setup (once)

The npm package and a checkout both include the CLIP helpers. Create the local venv next to those helpers:

```powershell
# Windows
powershell -ExecutionPolicy Bypass -File tools/photo_clip/setup.ps1
```

```bash
# macOS / Linux
bash tools/photo_clip/setup.sh
```

From a global npm install, run the same script from the installed package directory (`npm root -g`/mediatuna). A checkout is easier to keep, because the venv lives next to the source.

This creates `tools/photo_clip/.venv` (gitignored) with PyTorch, open_clip, Pillow and pillow-heif for HEIC. Windows setup installs CUDA PyTorch. The Unix script uses CUDA wheels when `nvidia-smi` is present, otherwise the default CPU or macOS wheels. The first run downloads the CLIP weights (about 900 MB for ViT-L/14) into your local Hugging Face cache. After that, no network access is needed. Set `MEDIATUNA_PYTHON` to use another interpreter.

The optional vision pass needs [Ollama](https://ollama.com/) on loopback and a downloaded local vision model (`gemma4:12b` by default, or `--model`). Pass `--no-ollama` to classify with CLIP only.

`apps/photo-desk` is not in the npm package. Build it from a checkout; see [Photo Desk](#photo-desk-desktop-app).

## Run

```bash
mediatuna photos --help
mediatuna photos preflight D:\Photos --no-ollama
mediatuna photos D:\Photos --dry-run
mediatuna photos D:\Photos --limit 200      # try a slice
mediatuna photos D:\Photos --no-ollama      # CLIP only, fastest
mediatuna photos D:\Photos --threshold 0.5 --detail check,document
```

| Command or option | Meaning |
| --- | --- |
| `photos <dir>` | Classify photos under `<dir>` |
| `photos view <dir>` | Loopback viewer/editor |
| `photos preflight <dir>` | Checks and a time estimate as JSON; reads no photo content |
| `--threshold N` | CLIP confidence below which Ollama reviews the photo (0-1, default 0.6) |
| `--detail CATS` | comma list of categories that always get an Ollama description |
| `--no-ollama` | CLIP only; sidecars carry the CLIP label |
| `--limit N` | classify at most N new photos this run |
| `--model NAME` | local Ollama vision model (default `gemma4:12b`) |
| `--ollama-url URL` | loopback Ollama origin (default `http://localhost:11434`) |
| `--categories FILE` | your own categories YAML |
| `--reclassify` | re-score photos that already have sidecars; never overwrite `source: human` |
| `--dry-run` | list what would be written; reads no photo content |
| `--port N` | viewer port (`photos view` only) |

## Sidecar

```yaml
file: "IMG_1234.JPG"
path: "2009/07/IMG_1234.JPG"
category: "family"
confidence: 0.91
source: clip            # clip | ollama
clip_label: "family"
clip_scores: {family: 0.91, pets: 0.04, other: 0.02}
date: "2009-07-04T14:03:22"
date_source: exif       # exif | filename | mtime
camera: "Canon PowerShot SD1000"
has_gps: false
tags: ["family"]
description: null       # filled when Ollama reviewed it
model: "ViT-L-14/openai"
notes:                  # yours; never touched
  people: []
  event: ""
  keep: null
  story: ""
```

Dates come from EXIF `DateTimeOriginal`. If that is missing, MediaTuna's own filename date parser (`lib/filename-dates.js`) is used, so `2009-07-04_14-03-22_IMG_1234.jpg` names stamped by `mediatuna` resolve the same way, as do `IMG_20090704_140322` phone names. File mtime is the last resort.

## Categories

Edit `tools/photo_clip/categories.yaml`. Each category is a list of prompts, and more varied prompts work better. After changing categories, delete `<dir>/.index/photos-clip.jsonl` to re-score. Existing sidecars stay as they are; delete the ones you want regenerated, or pass `--reclassify`.

## View and correct

```bash
mediatuna photos view D:\Photos --port 8765
```

This opens a viewer at `http://127.0.0.1:<port>/`. It listens only on loopback, checks the Host header, and loads nothing from the internet.

- **Grid:** a virtualized thumbnail grid that stays fast with 50k photos. Previews are made on demand by `tools/photo_clip/thumbs.py` and cached in `<dir>/.index/view-thumbs`. Originals are only read.
- **Filters:** category (multi-select), year, month, confidence range, source (clip/ollama/human), tag, camera, GPS, and a search over path, description and tags. You can sort by date or by lowest confidence.
- **Lightbox:** click a photo to see it full size with all of its sidecar fields. You can change the category, tags, people, event, story and keep. Saving updates that sidecar (comments and other notes are preserved; `source: human`, `machine_category` keeps the original guess) and `photos.json`.
- **Bulk recategorize:** Ctrl/Shift+click photos to select them, or use *Select all shown*, then use *Recategorize selected*.
- **Export:** saves the selected photos (or all shown photos) as a CSV or a plain file list. Files are never moved.

The server serves only photos listed in `photos.json`, by numeric id, never by path. Edits require a per-session token embedded in the page.

## Photo Desk (desktop app)

`apps/photo-desk` is a Tauri v2 + SvelteKit app over the same CLI: folder pickers, classify runs with live progress (pause/cancel/resume), the viewer features, and a categories editor with reclassify. See `apps/photo-desk/README.md`.
