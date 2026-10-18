// Viewer filtering/sorting/export, shared logic; unit-tested in tests/.
export const emptyFilter = () => ({ q: '', cats: [], year: '', month: '', cmin: 0, cmax: 1, source: '', tag: '', camera: '', gps: '', sort: 'asc' });
export function filterPhotos(all, f) {
  const words = f.q.toLowerCase().split(/\s+/).filter(Boolean), tag = f.tag.trim().toLowerCase();
  const out = all.filter(p => (!f.cats.length || f.cats.includes(p.category)) && (!f.year || p.date?.slice(0, 4) === f.year) &&
    (!f.month || p.date?.slice(5, 7) === f.month) && p.confidence >= (+f.cmin || 0) && p.confidence <= (f.cmax === '' ? 1 : +f.cmax) &&
    (!f.source || p.source === f.source) && (!tag || (p.tags || []).includes(tag)) && (!f.camera || p.camera === f.camera) &&
    (!f.gps || (f.gps === '1') === !!p.has_gps) &&
    (!words.length || (() => { const h = (p.rel + ' ' + (p.description || '') + ' ' + (p.tags || []).join(' ') + ' ' + p.category).toLowerCase(); return words.every(w => h.includes(w)); })()));
  const dir = f.sort === 'desc' ? -1 : 1;
  out.sort(f.sort === 'conf' ? (a, b) => a.confidence - b.confidence : (a, b) => ((a.date || '') < (b.date || '') ? -1 : (a.date || '') > (b.date || '') ? 1 : 0) * dir);
  return out;
}
const csvq = v => { v = v == null ? '' : String(v); const inj = /^[=+\-@]/.test(v); return /[",\n\r]/.test(v) || inj ? '"' + (inj ? "'" : '') + v.replace(/"/g, '""') + '"' : v; };
export function toCsv(list) {
  return ['path,category,confidence,source,date,camera,has_gps,tags,description',
    ...list.map(p => [p.path, p.category, p.confidence, p.source, p.date, p.camera, p.has_gps, (p.tags || []).join(';'), p.description].map(csvq).join(','))].join('\r\n') + '\r\n';
}
export const toList = list => list.map(p => p.path).join('\r\n') + '\r\n';
