// Minimal categories.yaml <-> object for the in-app editor (format: tools/photo_clip/categories.yaml).
export function parseCategories(text) {
  const out = { model: 'ViT-L-14-quickgelu', pretrained: 'openai', categories: [] };
  let cur = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '');
    let m;
    if ((m = line.match(/^model:\s*(\S+)/))) out.model = m[1];
    else if ((m = line.match(/^pretrained:\s*(\S+)/))) out.pretrained = m[1];
    else if ((m = line.match(/^  ([a-z][\w-]*):\s*$/))) { cur = { name: m[1], prompts: [] }; out.categories.push(cur); }
    else if (cur && (m = raw.match(/^\s{4,}-\s+(.*)$/))) cur.prompts.push(unq(m[1].trim()));
  }
  return out;
}
const unq = s => (/^".*"$/.test(s) ? JSON.parse(s) : /^'.*'$/.test(s) ? s.slice(1, -1).replace(/''/g, "'") : s);
export function serializeCategories(c) {
  return ['# Zero-shot categories for archivetuna photos (edited in Photo Desk).', `model: ${c.model}`, `pretrained: ${c.pretrained}`, 'categories:',
    ...c.categories.flatMap(k => [`  ${k.name}:`, ...k.prompts.filter(p => p.trim()).map(p => `    - ${JSON.stringify(p.trim())}`)])].join('\n') + '\n';
}
export const validName = n => /^[a-z][a-z0-9-]{0,31}$/.test(n);
