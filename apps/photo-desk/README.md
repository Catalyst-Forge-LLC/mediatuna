# MediaTuna Photo Desk

Tauri v2 + SvelteKit (Svelte 5, adapter-static) desktop app for `mediatuna photos`. It spawns `node <repo>/index.js photos ...`
for classify runs and `photos view --app` for the loopback viewer API. No network except loopback Ollama.

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cd apps/photo-desk
pnpm install
pnpm tauri dev
pnpm tauri build --debug     # src-tauri/target/debug/photo-desk.exe
pnpm test                    # pure UI logic tests
```

Env overrides: `MEDIATUNA_REPO` (repo root; default is the checkout it was built from), `MEDIATUNA_NODE`,
`PHOTO_DESK_ROOT` (pre-fill the photos folder; results go in its hidden `.index` folder).
