<script>
  import { onMount } from 'svelte';
  import { invoke } from '@tauri-apps/api/core';
  import { listen } from '@tauri-apps/api/event';
  import { open as openDialog } from '@tauri-apps/plugin-dialog';
  import { makeApi } from '$lib/api.js';
  import { newProgress, applyLine, stats, fmtDuration, finish, isActive, suggestIndex, PHASE_LABEL } from '$lib/progress.js';
  import { filterPhotos, emptyFilter, toCsv, toList } from '$lib/filters.js';
  import { parseCategories, serializeCategories, validName } from '$lib/categories.js';

  let tab = $state('run');
  let root = $state(localStorage.getItem('pd.root') || '');
  let out = $state(localStorage.getItem('pd.out') || '');
  let repo = $state(null), api = $state(null), viewerErr = $state('');
  // run options (defaults are sensible; Advanced is collapsed)
  let threshold = $state(0.6), noOllama = $state(false), model = $state('gemma4:12b'), models = $state([]), detail = $state([]), limit = $state(0), reclassify = $state(false), useCustomCats = $state(false);
  let running = $state(false), paused = $state(false), prog = $state(newProgress()), log = $state([]), now = $state(Date.now()), lastArgs = $state([]), runErr = $state('');
  // pre-flight
  let pf = $state(null), pfBusy = $state(false), pfErr = $state(''), pfSeq = 0;
  // browse
  let all = $state([]), f = $state(emptyFilter()), sel = $state(new Set()), cur = $state(-1), detailRec = $state(null), msg = $state('');
  let ed = $state({ category: '', tags: '', people: '', event: '', story: '', keep: false });
  // categories editor
  let cats = $state(null), catInfo = $state(null), catMsg = $state('');

  const shown = $derived(filterPhotos(all, f));
  const catNames = $derived([...new Set([...(cats?.categories.map(c => c.name) ?? []), ...(pf?.categories?.names ?? []), ...all.map(p => p.category)])]);
  const detailChoices = $derived(cats?.categories.map(c => c.name) ?? pf?.categories?.names ?? []);
  const years = $derived([...new Set(all.map(p => p.date?.slice(0, 4)).filter(Boolean))].sort());
  const cameras = $derived([...new Set(all.map(p => p.camera).filter(Boolean))].sort());
  const st = $derived(stats(prog, now));
  const active = $derived(isActive(prog));
  const canStart = $derived(!!root && !!out && !!pf?.ok && !pfBusy && !running);
  const startHint = $derived(!root ? 'Step 1: choose the photos to classify.' : !out ? 'Step 2: choose the library / index folder.' : pfBusy ? 'Checking…' :
    pfErr ? pfErr : pf && !pf.ok ? 'Fix the problems above first.' : running ? 'A run is in progress.' : '');
  const pct = $derived(Math.round(threshold * 100));

  onMount(() => {
    invoke('repo_info').then(r => { repo = r; if (!root && r.default_root) root = r.default_root; if (!out && r.default_out) out = r.default_out; if (out) connect(); check(); });
    const t = setInterval(() => now = Date.now(), 1000);
    const un1 = listen('run-line', e => { const l = e.payload.line; prog = applyLine(prog, l); log = [...log.slice(-400), l]; });
    const un2 = listen('run-exit', async e => {
      running = false;
      prog = finish(prog, e.payload.code, { cancelled: e.payload.cancelled && !paused, paused: e.payload.cancelled && paused });
      log = [...log, `— ${prog.phase} (exit ${e.payload.code ?? '–'}) —`];
      if (api) { try { await api.reload(); await loadIndex(); } catch {} } else if (out) connect();
      check();
    });
    return () => { clearInterval(t); un1.then(u => u()); un2.then(u => u()); };
  });

  async function pick(which) {
    const p = await openDialog({ directory: true, multiple: false, title: which === 'root' ? 'Choose the photos to classify' : 'Choose the library / index folder' });
    if (typeof p !== 'string') return;
    if (which === 'root') { root = p; if (!out) out = suggestIndex(p); } else out = p;
    saveFolders(); if (which === 'out' || !api) connect(); check();
  }
  function useSuggested() { out = suggestIndex(root); saveFolders(); connect(); check(); }
  function saveFolders() { localStorage.setItem('pd.root', root); localStorage.setItem('pd.out', out); }

  /** Pre-flight: validates folders, counts photos, checks GPU/Ollama, estimates time. Debounced via sequence number. */
  async function check() {
    if (!root || !out) { pf = null; pfErr = ''; return; }
    const seq = ++pfSeq; pfBusy = true; pfErr = '';
    try {
      const r = await invoke('preflight', { opts: { root, out, threshold: +threshold, no_ollama: noOllama, model, limit: +limit || 0, categories: useCustomCats && catInfo?.custom ? catInfo.path : null } });
      if (seq !== pfSeq) return;
      pf = r; if (r.ollama?.models?.length) { models = r.ollama.models; }
    } catch (e) { if (seq === pfSeq) { pf = null; pfErr = String(e); } }
    finally { if (seq === pfSeq) pfBusy = false; }
  }
  let pfTimer;
  const recheck = () => { clearTimeout(pfTimer); pfTimer = setTimeout(check, 400); };

  async function connect() {
    viewerErr = ''; api = null; all = [];
    try { const v = await invoke('start_viewer', { out }); api = makeApi(v.url, v.token); await loadIndex(); loadCats(); }
    catch (e) { viewerErr = String(e).includes('No photos.json') ? '' : String(e); }
  }
  async function loadIndex() { const d = await api.index(); all = d.photos; sel = new Set(); }
  async function loadCats() { try { catInfo = await api.categories(); cats = parseCategories(catInfo.text); useCustomCats = catInfo.custom; } catch (e) { catMsg = String(e); } }

  async function startRun(resume = false) {
    runErr = '';
    if (!canStart && !resume) { runErr = startHint || 'Not ready.'; return; }
    const keepErrors = resume ? prog.errors : [];
    prog = { ...newProgress(Date.now(), 'starting'), errors: keepErrors, phase: noOllama ? 'starting' : 'checking' };
    if (!resume) log = [];
    paused = false; running = true;
    try {
      lastArgs = await invoke('start_run', { opts: { root, out, threshold: +threshold, no_ollama: noOllama, model, detail: [...detail], limit: +limit || 0,
        categories: useCustomCats && catInfo?.custom ? catInfo.path : null, reclassify } });
      log = [...log, '$ mediatuna ' + lastArgs.join(' ')];
    } catch (e) {
      running = false; runErr = 'Could not start the run: ' + e;
      prog = finish({ ...prog, errors: [...prog.errors, String(e)] }, null);
    }
  }
  async function pauseRun() { paused = true; await invoke('stop_run'); }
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
    <button class:on={tab === 'browse'} onclick={() => tab = 'browse'} disabled={!api} title={api ? 'Browse and correct classified photos' : 'Available after the first run creates photos.json in the index folder'}>Browse{api ? ` (${all.length})` : ''}</button>
    <button class:on={tab === 'cats'} onclick={() => tab = 'cats'} disabled={!api} title={api ? 'Edit categories and prompts' : 'Available after the first run'}>Categories</button>
    {#if !api}<span class="dim">Browse and Categories open after the first run.</span>{/if}
    {#if repo && !repo.cli_exists}<span class="err">CLI not built: {repo.cli} — run pnpm install in the MediaTuna repo</span>{/if}
  </header>

  {#if tab === 'run'}
    <section class="pad run">
      <div class="steps">
        <div class="step" class:done={!!root}>
          <div class="num">1</div>
          <div class="body">
            <h3>Photos to classify</h3>
            <p class="help">The folder tree with your photos (for example camera dumps by year and month). A small <code>photo.jpg.yaml</code> note is written beside each photo; the photos themselves are never moved or changed.</p>
            <div class="row"><button onclick={() => pick('root')} title="Pick the top folder of your photo archive">Choose folder…</button><code class="path">{root || 'nothing chosen yet'}</code></div>
          </div>
        </div>
        <div class="step" class:done={!!out} class:off={!root}>
          <div class="num">2</div>
          <div class="body">
            <h3>Library / index folder</h3>
            <p class="help">Where MediaTuna keeps <code>photos.json</code>, caches and thumbnails. Use a separate folder next to your photos so the archive stays clean.</p>
            <div class="row">
              <button onclick={() => pick('out')} disabled={!root} title="Pick or create a folder for the index">Choose folder…</button>
              {#if root && out !== suggestIndex(root)}<button class="ghost" onclick={useSuggested} title="Use a sibling folder named after your photos folder">Use {suggestIndex(root)}</button>{/if}
              <code class="path">{out || 'nothing chosen yet'}</code>
            </div>
            {#if pf?.index?.willCreate}<p class="dim">This folder will be created when the run starts.</p>{/if}
            {#if viewerErr}<p class="err">{viewerErr}</p>{/if}
          </div>
        </div>
        <div class="step" class:off={!root || !out}>
          <div class="num">3</div>
          <div class="body">
            <h3>Options</h3>
            <div class="opts">
              <label title="CLIP sorts every photo quickly. When it is unsure, the slower local Ollama model looks at the photo and writes a description.">
                Ask Ollama when CLIP is less than <input class="num-in" type="number" min="0" max="100" step="5" value={pct} oninput={e => { threshold = Math.min(1, Math.max(0, (+e.currentTarget.value || 0) / 100)); recheck(); }} disabled={noOllama}>% sure
              </label>
              <label title="Fastest. Every photo gets CLIP's best guess only; no descriptions."><input type="checkbox" bind:checked={noOllama} onchange={recheck}> CLIP only (skip Ollama, much faster)</label>
              <label title="Local vision model used for unsure photos. Only models already downloaded with ollama pull are listed.">Ollama model
                <select bind:value={model} disabled={noOllama} onchange={recheck}>{#each models.length ? models : [model] as m}<option>{m}</option>{/each}</select></label>
            </div>
            <details class="adv">
              <summary>Advanced</summary>
              <div class="opts">
                <label title="Stop after this many new photos. Handy for a trial run. 0 means all.">Only process the first <input class="num-in" type="number" min="0" bind:value={limit} oninput={recheck}> new photos (0 = all)</label>
                <label title="Re-score photos that already have notes and update the machine-written fields. Photos you corrected by hand (source: human) and your notes are never changed."><input type="checkbox" bind:checked={reclassify}> Reclassify photos that already have notes</label>
                {#if catInfo?.custom}<label title="Use the categories you edited on the Categories tab"><input type="checkbox" bind:checked={useCustomCats} onchange={recheck}> Use my edited categories</label>{/if}
              </div>
              <div class="detail" title="Photos in these categories always get an Ollama description, even when CLIP is sure. Slower; useful for checks or documents.">
                <span>Always describe with Ollama:</span>
                {#each detailChoices as c}<label class="chip"><input type="checkbox" disabled={noOllama} checked={detail.includes(c)} onchange={e => { detail = e.currentTarget.checked ? [...detail, c] : detail.filter(x => x !== c); }}> {c}</label>{/each}
              </div>
            </details>
          </div>
        </div>
        <div class="step" class:off={!root || !out}>
          <div class="num">4</div>
          <div class="body">
            <h3>Check and start</h3>
            {#if pfBusy}<p class="dim">Checking folders, GPU and Ollama…</p>{/if}
            {#if pf}
              <ul class="checks">
                <li class:ok={pf.photos > 0} class:bad={!pf.photos}>{pf.photos.toLocaleString()} photos found{pf.scanCapped ? '+' : ''}{pf.withSidecar ? `, ${pf.withSidecar.toLocaleString()} already have notes` : ''}</li>
                <li class:ok={pf.gpu.ok} class:warn={!pf.gpu.ok}>GPU: {pf.gpu.name ?? 'none detected (CPU, slow)'}</li>
                <li class:ok={pf.python?.ok} class:bad={!pf.python?.ok}>CLIP helper: {pf.python?.ok ? 'ready' : 'not installed — run tools/photo_clip/setup.ps1'}</li>
                {#if !noOllama}<li class:ok={pf.ollama.ok} class:bad={!pf.ollama.ok}>Ollama: {pf.ollama.ok ? model + ' ready' : pf.ollama.message}</li>{/if}
                {#if pf.estimate.photos === 0}<li class="ok">Nothing new to classify; Start only refreshes the index{reclassify ? ' and reclassifies' : ''}.</li>{:else}<li>Estimated time for {pf.estimate.photos.toLocaleString()} photos: CLIP about <b>{fmtDuration(pf.estimate.clipSec)}</b>{#if !noOllama}, Ollama about <b>{fmtDuration(pf.estimate.ollamaSec)}</b> for ~{pf.estimate.ollamaPhotos.toLocaleString()} unsure photos ({pf.estimate.shareSource === 'guess' ? 'rough guess' : 'based on the last run'}){/if}</li>{/if}
              </ul>
              {#each pf.errors as e}<p class="err">✖ {e}</p>{/each}
              {#each pf.warnings as w}<p class="warn">⚠ {w}</p>{/each}
            {/if}
            {#if pfErr}<p class="err">✖ {pfErr}</p>{/if}
            <div class="row">
              {#if !running}
                <button class="primary" onclick={() => startRun(false)} disabled={!canStart} title={startHint}>Start</button>
                {#if paused}<button onclick={() => startRun(true)} title="Continue; finished photos are skipped">Resume</button>{/if}
                <button class="ghost" onclick={check} disabled={!root || !out || pfBusy}>Re-check</button>
              {:else}
                <button onclick={pauseRun} title="Stops now; Resume continues where it left off">Pause</button>
                <button onclick={cancelRun} title="Stops now; finished work is kept">Cancel</button>
              {/if}
              {#if startHint && !running}<span class="dim">{startHint}</span>{/if}
            </div>
            {#if runErr}<p class="err">✖ {runErr}</p>{/if}
          </div>
        </div>
      </div>

      {#if prog.phase !== 'idle'}
        <div class="progress">
          <div class="phase phase-{prog.phase}">{PHASE_LABEL[prog.phase] ?? prog.phase} {prog.device ? '· ' + prog.device : ''}</div>
          <div class="bar-outer"><div class="bar-inner" style="width:{st.total ? Math.round(100 * st.done / st.total) : 0}%"></div></div>
          <div class="stats">
            <div>CLIP <b>{prog.clipDone.toLocaleString()} / {prog.clipTotal.toLocaleString()}</b> <span class="dim">(skipped {prog.clipSkipped})</span></div>
            <div>Ollama <b>{prog.ollamaDone} / {prog.ollamaTotal}</b> <span class="dim">failed {prog.ollamaFailed}</span></div>
            <div>Rate <b>{st.rate.toFixed(2)}</b> photos/s · ETA <b>{fmtDuration(st.eta)}</b></div>
            <div>Elapsed {fmtDuration(st.elapsed)}</div>
            <div class="cur">Current: {prog.current || '—'}</div>
            {#if prog.summary}<div class="cur">Result: {prog.summary.photos} photos · CLIP {prog.summary.clip} · Ollama {prog.summary.ollama} · new notes {prog.summary.written} · reclassified {prog.summary.reclassified ?? 0} · {Object.entries(prog.summary.counts).map(([k, v]) => k + ' ' + v).join(', ')}</div>{/if}
          </div>
          {#if prog.errors.length}<details open><summary class="err">{prog.errors.length} problem(s)</summary><pre>{prog.errors.join('\n')}</pre></details>{/if}
          <details><summary class="dim">Log</summary><pre class="log">{log.join('\n')}</pre></details>
        </div>
      {/if}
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
  :global(button.primary) { background: #2f7d4f; font-weight: 600; padding: 7px 18px; } :global(button.ghost) { background: #2a2a2a; border: 1px solid #444; }
  .run { max-width: 980px; }
  .steps { display: flex; flex-direction: column; gap: 10px; }
  .step { display: flex; gap: 12px; background: #1a1a1a; border: 1px solid #2c2c2c; border-radius: 6px; padding: 12px 14px; }
  .step.off { opacity: .45; } .step.done .num { background: #2f7d4f; }
  .num { flex: none; width: 26px; height: 26px; border-radius: 50%; background: #2d4a6b; display: grid; place-items: center; font-weight: 700; }
  .body { flex: 1; min-width: 0; } h3 { margin: 2px 0 4px; font-size: 14px; color: #eee; }
  .help { margin: 0 0 8px; color: #9a9a9a; line-height: 1.4; } .path { color: #cde; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .opts { display: flex; flex-wrap: wrap; gap: 10px 22px; align-items: center; margin: 4px 0; }
  .num-in { width: 64px; } .adv { margin-top: 8px; } .adv summary { cursor: pointer; color: #9bf; }
  .detail { margin-top: 8px; display: flex; flex-wrap: wrap; gap: 4px 10px; align-items: center; }
  .checks { list-style: none; padding: 0; margin: 4px 0 8px; } .checks li { padding: 2px 0 2px 20px; position: relative; }
  .checks li::before { content: '•'; position: absolute; left: 6px; color: #888; } .checks li.ok::before { content: '✓'; color: #6c6; } .checks li.bad::before { content: '✖'; color: #f77; } .checks li.warn::before { content: '⚠'; color: #fc6; }
  .warn { color: #fc6; margin: 4px 0; } p.err { margin: 4px 0; }
  .progress { margin-top: 14px; background: #1a1a1a; border: 1px solid #2c2c2c; border-radius: 6px; padding: 12px 14px; }
  .phase { font-weight: 600; margin-bottom: 6px; } .phase-failed { color: #f77; } .phase-done { color: #6c6; } .phase-paused, .phase-cancelled { color: #fc6; }
  .bar-outer { height: 6px; background: #2a2a2a; border-radius: 3px; overflow: hidden; margin-bottom: 8px; } .bar-inner { height: 100%; background: #4a90d9; transition: width .4s; }
  .app { display: flex; flex-direction: column; height: 100vh; }
  header { display: flex; gap: 8px; align-items: center; padding: 6px 10px; background: #1b1b1b; border-bottom: 1px solid #333; }
  header button.on { background: #4a7fb5; }
  .dim { color: #888; } .err { color: #f77; } .pad { padding: 12px; overflow: auto; }
  .row { display: flex; gap: 6px; align-items: center; margin: 4px 0; }
  .chip { margin-right: 8px; }
  .stats { display: grid; grid-template-columns: repeat(2, 1fr); gap: 4px 20px; margin: 8px 0; }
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
