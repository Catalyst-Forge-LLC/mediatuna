# Origin journal

MediaTuna started as a local batch converter for old home video that modern players handle poorly. The first commit, on 2026-06-22, was a VidTuna CLI. The same day the project added audio, then renamed itself MediaTuna. The lasting job is archive normalization: make the files playable, keep the dates, and leave a restore backup in charge.

This journal starts at the photos milestone. Earlier history lives in git and in [specs/](specs/README.md). Recollection is marked as such; the dated entries below follow the repository.

## 2026-12-22 — Photos land on main

`feat/photos` fast-forwarded into `main`. The branch brought a local photo classifier over from ArchiveTuna: CLIP first, optional loopback Ollama for unsure photos, YAML sidecars, a hidden `.index`, a loopback viewer, and the Photo Desk checkout app. Originals stay in place.

The remaining gap after the merge was product surface, not the classifier itself. Convert `--help` did not mention photos, the handbook nav skipped `docs/photos.md`, and CLIP setup was Windows-only. Those surfaces now point at the same workflow. A live CLIP/Ollama run on a real photo folder is still an operator check.

Next question: whether photo classification should stay a checkout-friendly extra beside convert, or become a first-class published path with its own release notes.
