<script>
  import { onMount } from 'svelte';
  import { invoke } from '@tauri-apps/api/core';
  import { listen } from '@tauri-apps/api/event';
  import { open as openDialog } from '@tauri-apps/plugin-dialog';
  import { makeApi } from '$lib/api.js';
  import { newProgress, applyLine, stats, fmtDuration } from '$lib/progress.js';
  import { filterPhotos, emptyFilter, toCsv, toList } from '$lib/filters.js';
  import { parseCategories, serializeCategories, validName } from '$lib/categories.js';

  let tab = $state('run');
  let root = $state(localStorage.getItem('pd.root') || '');
  let out = $state(localStorage.getItem('pd.out') || '');
  let repo = $state(null), api = $state(null), viewerErr = $state('');
  // run options
  let threshold = $state(0.6), noOllama = $state(false), model = $state('gemma4:12b'), models = $state([]), detail = $state([]), limit = $state(0), reclassify = $state(false), useCustomCats = $state(false);
  let running = $state(false), paused = $state(false), prog = $state(newProgress()), log = $state([]), now = $state(Date.now()), lastArgs = $state([]);
  // browse
  let all = $state([]), f = $state(emptyFilter()), sel = $state(new Set()), cur = $state(-1), detailRec = $state(null), msg = $state('');
  let ed = $state({ category: '', tags: '', people: '', event: '', story: '', keep: false });
  // categories editor
  let cats = $state(null), catInfo = $state(null), catMsg = $state('');

  const shown = $derived(filterPhotos(all, f));
  const catNames = $derived([...new Set([...(cats?.categories.map(c => c.name) ?? []), ...all.map(p => p.category)])]);
  const years = $derived([...new Set(all.map(p => p.date?.slice(0, 4)).filter(Boolean))].sort());
  const cameras = $derived([...new Set(all.map(p => p.camera).filter(Boolean))].sort());
  const st = $derived(stats(prog, now));

  onMount(() => {
    invoke('repo_info').then(r => { repo = r; if (!root && r.default_root) root = r.default_root; if (!out && r.default_out) { out = r.default_out; connect(); } });
    const t = setInterval(() => now = Date.now(), 1000);
    const un1 = listen('run-line', e => { const l = e.payload.line; prog = applyLine(prog, l); log = [...log.slice(-400), l]; });
    const un2 = listen('run-exit', async e => {
      running = false; if (e.payload.cancelled && !paused) log = [...log, '— cancelled —'];
      if (!e.payload.cancelled) log = [...log, '— exited ' + e.payload.code + ' —'];
      if (api) { try { await api.reload(); await loadIndex(); } catch {} } else if (out) connect();
    });
    if (out) connect();
    return () => { clearInterval(t); un1.then(u => u()); un2.then(u => u()); };
  });

  async function pick(which) {
    const p = await openDialog({ directory: true, multiple: false, title: which === 'root' ? 'Photo root folder' : 'Index / output folder' });
    if (typeof p !== 'string') return;
    if (which === 'root') { root = p; localStorage.setItem('pd.root', p); } else { out = p; localStorage.setItem('pd.out', p); connect(); }
  }
  async function connect() {
    viewerErr = ''; api = null; all = [];
    try { const v = await invoke('start_viewer', { out }); api = makeApi(v.url, v.token); await loadIndex(); loadCats(); api.models().then(m => { models = m.models; if (m.models.length && !m.models.includes(model)) model = m.models[0]; }); }
    catch (e) { viewerErr = String(e).includes('No photos.json') ? 'No photos.json yet in this folder — run a classification first.' : String(e); }
  }
  async function loadIndex() { const d = await api.index(); all = d.photos; sel = new Set(); }
  async function loadCats() { try { catInfo = await api.categories(); cats = parseCategories(catInfo.text); useCustomCats = catInfo.custom; } catch (e) { catMsg = String(e); } }

  async function startRun(resume = false) {
    if (!root || !out) { msg = 'Choose a photo root and an index folder.'; return; }
    if (!resume) { prog = newProgress(); log = []; }
    else prog = { ...newProgress(), errors: prog.errors };
    paused = false; running = true;
    try {
      lastArgs = await invoke('start_run', { opts: { root, out, threshold: +threshold, no_ollama: noOllama, model, detail: [...detail], limit: +limit || 0,
        categories: useCustomCats && catInfo?.custom ? catInfo.path : null, reclassify } });
      log = [...log, '$ mediatuna ' + lastArgs.join(' ')];
    } catch (e) { running = false; log = [...log, 'Error: ' + e]; }
  }
  async function pauseRun() { paused = true; await invoke('stop_run'); log = [...log, '— paused (progress is saved; Resume continues) —']; }
  async function cancelRun() { paused = false; await invoke('stop_run'); }

  // grid virtualization
  const W = 176, H = 200;
  let gridEl = $state(null), scrollTop = $state(0), gridW = $state(800), gridH = $state(600);
  const cols = $derived(Math.max(1, Math.floor(gridW / W)));
  const r0 = $derived(Math.max(0, Math.floor(scrollTop / H) - 2));
  const r1 = $derived(Math.ceil((scrollTop + gridH) / H) + 2);
  const visible = $derived(shown.slice(r0 * cols, r1 * cols).map((p, k) => ({ p, i: r0 * cols + k })));
  $effect(() => { f; if (gridEl) { gridEl.scrollTop = 0; scrollTop = 0; } });

  function clickTile(e, i) {
    const p = shown[i];
    if (e.ctrlKey || e.metaKey || e.shiftKey) { const s = new Set(sel); s.has(p.id) ? s.delete(p.id) : s.add(p.id); sel = s; }
    else openLb(i);
  }
  async function openLb(i) {
    cur = i; detailRec = null; msg = '';
    const d = await api.photo(shown[i].id); detailRec = d; const n = d.notes || {};
    ed = { category: d.category, tags: (d.tags || []).join(', '), people: (n.people || []).join(', '), event: n.event || '', story: n.story || '', keep: n.keep === true };
  }
  const split = s => s.split(',').map(x => x.trim()).filter(Boolean);
  async function save() {
    const p = shown[cur];
    const edit = { tags: split(ed.tags).map(t => t.toLowerCase()), notes: { people: split(ed.people), event: ed.event, story: ed.story, keep: ed.keep ? true : null } };
    if (ed.category !== p.category) edit.category = ed.category;
    try { await api.edit(p.id, edit); const q = all.find(x => x.id === p.id); q.tags = edit.tags; if (edit.category) { q.category = edit.category; q.source = 'human'; q.confidence = 1; } all = [...all]; msg = 'Saved'; }
    catch (e) { msg = 'Error: ' + e.message; }
  }
  let bulkCat = $state('family');
  async function bulk() {
    if (!sel.size || !confirm(`Set category "${bulkCat}" on ${sel.size} photos? This writes their sidecars.`)) return;
    try { const j = await api.bulk([...sel], { category: bulkCat }); for (const p of all) if (sel.has(p.id)) { p.category = bulkCat; p.source = 'human'; p.confidence = 1; } all = [...all]; msg = `Updated ${j.updated}` + (j.failed.length ? `, failed ${j.failed.length}` : ''); }
    catch (e) { msg = 'Error: ' + e.message; }
  }
  const pickList = () => sel.size ? all.filter(p => sel.has(p.id)) : shown;
  function download(name, text, type) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }
  function onKey(e) {
    if (cur < 0 || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
    if (e.key === 'Escape') cur = -1; if (e.key === 'ArrowLeft' && cur > 0) openLb(cur - 1); if (e.key === 'ArrowRight' && cur < shown.length - 1) openLb(cur + 1);
  }

  // categories editor
  async function saveCats(andRun) {
    catMsg = '';
    const bad = cats.categories.find(c => !validName(c.name) || !c.prompts.some(p => p.trim()));
    if (bad) { catMsg = `"${bad.name}": name must be lowercase letters/digits/dashes and have at least one prompt.`; return; }
    if (new Set(cats.categories.map(c => c.name)).size !== cats.categories.length) { catMsg = 'Duplicate category names.'; return; }
    try { const r = await api.saveCategories(serializeCategories(cats)); catInfo = { path: r.path, custom: true, text: serializeCategories(cats) }; useCustomCats = true; catMsg = 'Saved to ' + r.path; }
    catch (e) { catMsg = 'Error: ' + e.message; return; }
    if (andRun) { reclassify = true; tab = 'run'; startRun(false); }
  }
</script>

<svelte:window onkeydown={onKey} />
<div class="app">
  <header>
    <b>MediaTuna Photo Desk</b>
    <button class:on={tab === 'run'} onclick={() => tab = 'run'}>Classify</button>
    <button class:on={tab === 'browse'} onclick={() => tab = 'browse'} disabled={!api}>Browse ({all.length})</button>
    <button class:on={tab === 'cats'} onclick={() => tab = 'cats'} disabled={!api}>Categories</button>
    <span class="dim">{out || 'no index folder'}</span>
    {#if repo && !repo.cli_exists}<span class="err">CLI not built: {repo.cli} — run pnpm install in the MediaTuna repo</span>{/if}
  </header>

  {#if tab === 'run'}
    <section class="pad">
      <div class="row"><button onclick={() => pick('root')}>Photo root…</button><code>{root || '—'}</code></div>
      <div class="row"><button onclick={() => pick('out')}>Index folder…</button><code>{out || '—'}</code>{#if viewerErr}<span class="err">{viewerErr}</span>{/if}</div>
      <fieldset disabled={running}>
        <label>Threshold <input type="number" min="0" max="1" step="0.05" bind:value={threshold}></label>
        <label><input type="checkbox" bind:checked={noOllama}> CLIP only (no Ollama)</label>
        <label>Model <select bind:value={model} disabled={noOllama}>{#each models.length ? models : [model] as m}<option>{m}</option>{/each}</select></label>
        <label>Limit <input type="number" min="0" bind:value={limit}></label>
        <label><input type="checkbox" bind:checked={reclassify}> Reclassify existing machine sidecars</label>
        {#if catInfo?.custom}<label><input type="checkbox" bind:checked={useCustomCats}> Use edited categories</label>{/if}
        <div>Always describe with Ollama:
          {#each (cats?.categories.map(c => c.name) ?? []) as c}<label class="chip"><input type="checkbox" checked={detail.includes(c)} onchange={e => detail = e.currentTarget.checked ? [...detail, c] : detail.filter(x => x !== c)}> {c}</label>{/each}
        </div>
      </fieldset>
      <div class="row">
        {#if !running}<button onclick={() => startRun(false)}>Start</button>{#if paused}<button onclick={() => startRun(true)}>Resume</button>{/if}
        {:else}<button onclick={pauseRun}>Pause</button><button onclick={cancelRun}>Cancel</button>{/if}
      </div>
      <div class="stats">
        <div>Phase <b>{prog.phase}</b> {prog.device}</div>
        <div>CLIP <b>{prog.clipDone}/{prog.clipTotal}</b> (skipped {prog.clipSkipped})</div>
        <div>Ollama <b>{prog.ollamaDone}/{prog.ollamaTotal}</b> failed {prog.ollamaFailed}</div>
        <div>Rate <b>{st.rate.toFixed(2)}</b>/s · ETA <b>{fmtDuration(st.eta)}</b> · elapsed {fmtDuration((now - prog.started) / 1000)}</div>
        <div class="cur">Current: {prog.current || '—'}</div>
        {#if prog.summary}<div>Done: {prog.summary.photos} photos · clip {prog.summary.clip} · ollama {prog.summary.ollama} · written {prog.summary.written} · reclassified {prog.summary.reclassified ?? 0} · {JSON.stringify(prog.summary.counts)}</div>{/if}
      </div>
      {#if prog.errors.length}<details open><summary class="err">{prog.errors.length} error(s)</summary><pre>{prog.errors.join('\n')}</pre></details>{/if}
      <pre class="log">{log.join('\n')}</pre>
    </section>
  {:else if tab === 'browse'}
    <div class="browse">
      <aside>
        <label>Search<input bind:value={f.q} placeholder="beach 2009"></label>
        <label>Category<select multiple size="8" bind:value={f.cats}>{#each catNames as c}<option>{c}</option>{/each}</select></label>
        <label>Year<select bind:value={f.year}><option value="">any</option>{#each years as y}<option>{y}</option>{/each}</select></label>
        <label>Month<select bind:value={f.month}><option value="">any</option>{#each Array.from({ length: 12 }, (_, k) => String(k + 1).padStart(2, '0')) as m}<option>{m}</option>{/each}</select></label>
        <label>Confidence <span class="two"><input type="number" step="0.05" min="0" max="1" bind:value={f.cmin}><input type="number" step="0.05" min="0" max="1" bind:value={f.cmax}></span></label>
        <label>Source<select bind:value={f.source}><option value="">any</option><option>clip</option><option>ollama</option><option>human</option></select></label>
        <label>Tag<input bind:value={f.tag}></label>
        <label>Camera<select bind:value={f.camera}><option value="">any</option>{#each cameras as c}<option>{c}</option>{/each}</select></label>
        <label>GPS<select bind:value={f.gps}><option value="">any</option><option value="1">has GPS</option><option value="0">no GPS</option></select></label>
        <label>Sort<select bind:value={f.sort}><option value="asc">date ↑</option><option value="desc">date ↓</option><option value="conf">confidence ↑</option></select></label>
        <button onclick={() => f = emptyFilter()}>Reset</button>
      </aside>
      <main>
        <div class="bar">{shown.length} of {all.length} · selected {sel.size}
          <button onclick={() => sel = new Set(shown.map(p => p.id))}>Select shown</button><button onclick={() => sel = new Set()}>Clear</button>
          <select bind:value={bulkCat}>{#each catNames as c}<option>{c}</option>{/each}</select><button onclick={bulk}>Recategorize selected</button>
          <button onclick={() => download('photos-selection.csv', toCsv(pickList()), 'text/csv')}>Export CSV</button>
          <button onclick={() => download('photos-selection.txt', toList(pickList()), 'text/plain')}>Export list</button> <span>{msg}</span></div>
        <div class="grid" bind:this={gridEl} bind:clientWidth={gridW} bind:clientHeight={gridH} onscroll={e => scrollTop = e.currentTarget.scrollTop}>
          <div style="height:{Math.ceil(shown.length / cols) * H}px;position:relative">
            {#each visible as { p, i } (p.id)}
              <button class="tile" class:sel={sel.has(p.id)} style="left:{(i % cols) * W}px;top:{Math.floor(i / cols) * H}px" onclick={e => clickTile(e, i)} title={p.rel}>
                <img loading="lazy" src={api.thumb(p.id)} alt="">
                <span class="c src-{p.source}">{p.category} {Math.round(p.confidence * 100)}%</span> <span class="dim">{(p.date || '').slice(0, 10)}</span>
              </button>
            {/each}
          </div>
        </div>
      </main>
    </div>
    {#if cur >= 0 && shown[cur]}
      <div class="lb">
        <div class="img"><img src={api.full(shown[cur].id)} alt=""></div>
        <div class="info">
          <div class="row"><button onclick={() => cur > 0 && openLb(cur - 1)}>←</button><button onclick={() => cur < shown.length - 1 && openLb(cur + 1)}>→</button><button onclick={() => cur = -1}>Close</button></div>
          <label>Category<select bind:value={ed.category}>{#each catNames as c}<option>{c}</option>{/each}</select></label>
          <label>Tags<input bind:value={ed.tags}></label><label>People<input bind:value={ed.people}></label>
          <label>Event<input bind:value={ed.event}></label><label>Story<textarea rows="4" bind:value={ed.story}></textarea></label>
          <label><input type="checkbox" bind:checked={ed.keep}> keep</label>
          <button onclick={save}>Save to sidecar</button> {msg}
          {#if detailRec}<dl>{#each ['rel', 'category', 'confidence', 'source', 'clip_label', 'date', 'date_source', 'camera', 'has_gps', 'description', 'model', 'sidecar'] as k}<dt>{k}</dt><dd>{String(detailRec[k] ?? '')}</dd>{/each}</dl>{/if}
        </div>
      </div>
    {/if}
  {:else if tab === 'cats' && cats}
    <section class="pad">
      <p class="dim">Editing {catInfo?.custom ? catInfo.path : 'the built-in defaults (saving writes categories.yaml into the index folder)'} · CLIP model {cats.model}/{cats.pretrained}</p>
      {#each cats.categories as c, ci}
        <div class="cat">
          <input class="name" bind:value={c.name}> <button onclick={() => c.prompts.push('')}>+ prompt</button> <button onclick={() => cats.categories.splice(ci, 1)}>Remove category</button>
          {#each c.prompts as _, pi}<div class="row"><input class="prompt" bind:value={c.prompts[pi]}><button onclick={() => c.prompts.splice(pi, 1)}>×</button></div>{/each}
        </div>
      {/each}
      <div class="row"><button onclick={() => cats.categories.push({ name: 'new-category', prompts: ['a photo of '] })}>+ category</button>
        <button onclick={() => saveCats(false)}>Save</button><button onclick={() => saveCats(true)} disabled={running}>Save & reclassify</button> <span>{catMsg}</span></div>
      <p class="dim">Renaming a category does not rename it in existing sidecars until you reclassify. Human-edited sidecars are never changed.</p>
    </section>
  {/if}
</div>

<style>
  :global(body) { margin: 0; font: 13px system-ui, sans-serif; background: #111; color: #ddd; }
  :global(input), :global(select), :global(textarea) { background: #222; color: #ddd; border: 1px solid #444; padding: 4px; }
  :global(button) { background: #2d4a6b; color: #fff; border: 0; padding: 5px 9px; border-radius: 3px; cursor: pointer; }
  :global(button:disabled) { opacity: .4; cursor: default; }
  .app { display: flex; flex-direction: column; height: 100vh; }
  header { display: flex; gap: 8px; align-items: center; padding: 6px 10px; background: #1b1b1b; border-bottom: 1px solid #333; }
  header button.on { background: #4a7fb5; }
  .dim { color: #888; } .err { color: #f77; } .pad { padding: 12px; overflow: auto; }
  .row { display: flex; gap: 6px; align-items: center; margin: 4px 0; }
  fieldset { border: 1px solid #333; display: flex; flex-wrap: wrap; gap: 14px; margin: 10px 0; }
  .chip { margin-right: 8px; }
  .stats { display: grid; grid-template-columns: repeat(2, 1fr); gap: 4px 20px; background: #1b1b1b; padding: 10px; margin: 8px 0; }
  .cur { grid-column: span 2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .log { background: #0a0a0a; max-height: 40vh; overflow: auto; padding: 8px; font-size: 11px; }
  .browse { display: flex; flex: 1; min-height: 0; }
  aside { width: 240px; padding: 10px; overflow: auto; background: #1b1b1b; }
  aside label, .info label { display: block; margin: 6px 0; color: #aaa; } aside input, aside select, .info input, .info select, .info textarea { width: 100%; box-sizing: border-box; }
  .two { display: flex; gap: 4px; }
  main { flex: 1; display: flex; flex-direction: column; min-width: 0; }
  .bar { padding: 6px; display: flex; gap: 6px; align-items: center; flex-wrap: wrap; border-bottom: 1px solid #333; }
  .grid { flex: 1; overflow: auto; }
  .tile { position: absolute; width: 172px; height: 196px; padding: 2px; background: none; text-align: left; font-size: 11px; color: #ddd; }
  .tile img { width: 168px; height: 168px; object-fit: cover; background: #222; display: block; }
  .tile.sel { outline: 3px solid #4aa3ff; outline-offset: -3px; }
  .src-human { color: #7d7; } .src-ollama { color: #fc6; } .src-clip { color: #9bf; }
  .lb { position: fixed; inset: 0; background: rgba(0,0,0,.94); display: flex; z-index: 9; }
  .lb .img { flex: 1; display: flex; align-items: center; justify-content: center; } .lb .img img { max-width: 100%; max-height: 100vh; }
  .lb .info { width: 360px; padding: 12px; overflow: auto; background: #1b1b1b; }
  dt { color: #888; margin-top: 6px; } dd { margin: 0; word-break: break-all; }
  .cat { background: #1b1b1b; padding: 8px; margin: 6px 0; } .name { font-weight: bold; width: 200px; } .prompt { width: 600px; }
</style>
