---
name: mediatuna
description: >-
  Runs the MediaTuna local CLI to batch-convert home video/audio archives to
  MP4 and MP3 (ffmpeg, dates, skip-already-done) and to classify photo folders
  locally. Use when the user mentions MediaTuna, old camcorder files, PhotoRec
  dumps, converting a folder of AVI/MOV/MOD/VOB/FLAC/WMA to playable files, or
  sorting a photo archive.
---

# MediaTuna

Local batch convert and local photo classification. Stays 100% local. The CLI is the only encoder — do not replace it with a hand-rolled ffmpeg line. Photo work goes through `mediatuna photos`, not a separate CLIP or Ollama script.

## Before any write

1. `mediatuna --version` (or `node index.js --version` from a checkout). If missing: Node 18+, ffmpeg/ffprobe on PATH, then `npm install -g mediatuna`. Docs: https://mediatuna.dev/docs/install/
2. Confirm the user has a **restore backup** of the source folder. If they do not, stop and say so.
3. `--dry-run` first. Read the preflight table with them.

```bash
mediatuna "./archives/media" --dry-run
```

4. Then a short sample to a **different** folder:

```bash
mediatuna "./archives/media" --sample 20 --output "./samples"
```

5. Full convert to `--output`, not in-place, until they have checked a sample:

```bash
mediatuna "./archives/media" --output "./converted"
```

## Photos

`mediatuna photos <dir>` writes `<photo>.yaml` sidecars and a hidden `<dir>/.index`. It does not move, rename, or re-encode originals.

1. Confirm CLIP is set up (`tools/photo_clip/setup.ps1` on Windows, `tools/photo_clip/setup.sh` on macOS/Linux, or `MEDIATUNA_PYTHON`). If the venv is missing, stop and point at https://mediatuna.dev/docs/photos/
2. Dry-run first. It reads no photo content:

```bash
mediatuna photos "./archives/photos" --dry-run
```

3. Prefer a small `--limit` before a full folder. Use `--no-ollama` unless a local Ollama vision model is already available.
4. Do not pass `--reclassify` unless the user asked to replace machine labels. Never overwrite `source: human` sidecars.

## Do not

- `--delete-originals`, `--cleanup-originals`, or `--archive` unless the user explicitly asked **and** the backup exists.
- `--force` on a first run.
- Upload source media, samples, photos, or logs that contain home paths to a remote host beyond what this agent session already does.
- Promise lossless. Encodes are lossy. “Same file” is size or duration, not a bitstream compare.
- Send photos to a cloud vision API. Ollama must stay on loopback.

## Useful flags

| Need | Flag |
|------|------|
| Video or audio only | `--video-only` / `--audio-only` |
| Nested folders | `--recursive` |
| Resume overnight | `--resume` |
| Skip junk paths | `--include "*.avi"` / `--exclude "previews/**"` |
| NVENC parallel | `--jobs 3` (after a single-job sample works) |
| Forced AAC 192k on video | `--reencode-audio` (default copies AAC LC) |
| PhotoRec tree | `--recup-map` — add `--hash` before `--apply` or cleanup |
| Dupes | `--dupe-report` (Everything / `es.exe` on Windows) |
| Provenance on new files | `--ledger` (embed). Add `--ledger-json` for `.mediatuna/archive.json` |
| Photo dry-run | `mediatuna photos <dir> --dry-run` |
| CLIP only | `mediatuna photos <dir> --no-ollama` |

Full list: https://mediatuna.dev/docs/options/ · photos: https://mediatuna.dev/docs/photos/ · safety: https://mediatuna.dev/docs/safety/

## Install

```bash
npm install -g mediatuna
mediatuna --version
```

Copy this skill from the global package if you are not in a checkout:

```bash
mkdir -p ~/.cursor/skills/mediatuna
cp "$(npm root -g)/mediatuna/skills/mediatuna/SKILL.md" ~/.cursor/skills/mediatuna/SKILL.md
```

### Development checkout

```bash
pnpm install
npm link
mediatuna --version
```

`pnpm link -g` errors on some setups. After `git pull`, run `npm link` again.
