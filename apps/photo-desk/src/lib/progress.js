// Parses `mediatuna photos` output lines into run progress. Pure; unit-tested in tests/.
export const PHASE_LABEL = {
  idle: 'Not started', starting: 'Starting…', checking: 'Checking Ollama…', loading: 'Loading CLIP model…', downloading: 'Downloading CLIP weights (first run only)…',
  clip: 'Sorting with CLIP', ollama: 'Describing unsure photos with Ollama', done: 'Finished', failed: 'Failed', cancelled: 'Cancelled', paused: 'Paused',
};
export function newProgress(now = Date.now(), phase = 'idle') {
  return { phase, started: now, ended: phase === 'idle' ? now : null, phaseStarted: now, clipTotal: 0, clipDone: 0, clipSkipped: 0, ollamaTotal: 0, ollamaDone: 0,
    ollamaFailed: 0, current: '', errors: [], summary: null, device: '', exitCode: null, lastLines: [] };
}
export function applyLine(p, line, now = Date.now()) {
  line = line.trim();
  if (!line) return p;
  p.lastLines = [...p.lastLines.slice(-7), line];
  let m;
  if (line.startsWith('clip {')) {
    let ev; try { ev = JSON.parse(line.slice(5)); } catch { return p; }
    if (ev.event === 'loading') { p.phase = 'loading'; p.device = ev.device; }
    else if (ev.event === 'downloading') p.phase = 'downloading';
    else if (ev.event === 'start') { p.phase = 'clip'; p.phaseStarted = now; p.clipTotal = ev.todo; p.clipSkipped = ev.skipped; p.device = ev.device; }
    else if (ev.event === 'error') p.errors.push(ev.path + ': ' + ev.error);
  } else if ((m = line.match(/^clip (\d+)\/(\d+)$/))) { p.phase = 'clip'; p.clipDone = +m[1]; p.clipTotal = +m[2]; }
  else if ((m = line.match(/^ollama-queue (\d+)$/))) { p.phase = 'ollama'; p.phaseStarted = now; p.ollamaTotal = +m[1]; }
  else if ((m = line.match(/^ollama (.+?): \S+ [\d.]+ -> (\S+) \(\d+ ms\)$/))) { p.ollamaDone++; p.current = m[1]; }
  else if ((m = line.match(/^FAIL ollama (.+?): (.*)$/))) { p.ollamaDone++; p.ollamaFailed++; p.current = m[1]; p.errors.push(m[1] + ': ' + m[2]); }
  else if (line.startsWith('{"photos"')) { try { p.summary = JSON.parse(line); } catch { /* partial */ } }
  else if ((m = line.match(/^(?:mediatuna photos|ArchiveTuna|Error):\s*(.*)$/i))) { p.errors.push(m[1]); p.phase = 'failed'; }
  else if (/^Traceback|Error: |CLIP helper exited/.test(line)) p.errors.push(line);
  return p;
}
/** Child exited: settle the phase so the UI never stays in 'starting'. */
export function finish(p, code, { cancelled = false, paused = false } = {}, now = Date.now()) {
  p.exitCode = code; p.ended = now;
  if (paused) p.phase = 'paused';
  else if (cancelled) p.phase = 'cancelled';
  else if (code === 0 && p.summary) p.phase = 'done';
  else {
    p.phase = 'failed';
    if (!p.errors.length) p.errors.push(`The run stopped (exit code ${code ?? 'unknown'}) before finishing.` + (p.lastLines.length ? ' Last output: ' + p.lastLines.slice(-3).join(' / ') : ' It printed nothing.'));
  }
  return p;
}
export const isActive = p => ['starting', 'checking', 'loading', 'downloading', 'clip', 'ollama'].includes(p.phase);
/** {done,total,rate (items/s), eta (s) | null, elapsed (s)} for the current phase. */
export function stats(p, now = Date.now()) {
  const t = p.ended ?? now;
  const clip = p.phase !== 'ollama';
  const done = clip ? p.clipDone : p.ollamaDone, total = clip ? p.clipTotal : p.ollamaTotal;
  const secs = Math.max(0.001, (t - p.phaseStarted) / 1000), rate = done / secs;
  return { done, total, rate, eta: isActive(p) && rate > 0 && total > done ? (total - done) / rate : null, elapsed: (t - p.started) / 1000 };
}
export function fmtDuration(s) {
  if (s == null || !isFinite(s)) return '–';
  s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}h ${m}m` : m ? `${m}m ${r}s` : `${r}s`;
}
/** Suggested index folder: sibling "<photos>-index". */
export function suggestIndex(root) {
  if (!root) return '';
  const trimmed = root.replace(/[\\/]+$/, '');
  return /^[A-Za-z]:$/.test(trimmed) ? trimmed + '\\photos-index' : trimmed + '-index';
}
