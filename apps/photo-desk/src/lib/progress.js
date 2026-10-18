// Parses `archivetuna photos` output lines into run progress. Pure; unit-tested in tests/.
export function newProgress(now = Date.now()) {
  return { phase: 'starting', started: now, phaseStarted: now, clipTotal: 0, clipDone: 0, clipSkipped: 0, ollamaTotal: 0, ollamaDone: 0,
    ollamaFailed: 0, current: '', errors: [], summary: null, device: '' };
}
export function applyLine(p, line, now = Date.now()) {
  line = line.trim();
  let m;
  if (line.startsWith('clip {')) {
    let ev; try { ev = JSON.parse(line.slice(5)); } catch { return p; }
    if (ev.event === 'start') { p.phase = 'clip'; p.phaseStarted = now; p.clipTotal = ev.todo; p.clipSkipped = ev.skipped; p.device = ev.device; }
    else if (ev.event === 'error') p.errors.push(ev.path + ': ' + ev.error);
  } else if ((m = line.match(/^clip (\d+)\/(\d+)$/))) { p.clipDone = +m[1]; p.clipTotal = +m[2]; }
  else if ((m = line.match(/^ollama-queue (\d+)$/))) { p.phase = 'ollama'; p.phaseStarted = now; p.ollamaTotal = +m[1]; }
  else if ((m = line.match(/^ollama (.+?): \S+ [\d.]+ -> (\S+) \(\d+ ms\)$/))) { p.ollamaDone++; p.current = m[1]; }
  else if ((m = line.match(/^FAIL ollama (.+?): (.*)$/))) { p.ollamaDone++; p.ollamaFailed++; p.current = m[1]; p.errors.push(m[1] + ': ' + m[2]); }
  else if (line.startsWith('{"photos"')) { try { p.summary = JSON.parse(line); p.phase = 'done'; } catch { /* partial */ } }
  else if (line.startsWith('ArchiveTuna: ')) { p.errors.push(line); }
  return p;
}
/** {done,total,rate (items/s), eta (s) | null} for the current phase. */
export function stats(p, now = Date.now()) {
  const clip = p.phase === 'clip' || p.phase === 'starting';
  const done = clip ? p.clipDone : p.ollamaDone, total = clip ? p.clipTotal : p.ollamaTotal;
  const secs = Math.max(0.001, (now - p.phaseStarted) / 1000), rate = done / secs;
  return { done, total, rate, eta: rate > 0 && total > done ? (total - done) / rate : null };
}
export function fmtDuration(s) {
  if (s == null || !isFinite(s)) return '–';
  s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}h ${m}m` : m ? `${m}m ${r}s` : `${r}s`;
}
