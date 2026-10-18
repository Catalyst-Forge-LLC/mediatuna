// Client for the loopback viewer API started by `mediatuna photos view --app`.
export function makeApi(url, token) {
  const base = url.replace(/\/$/, '');
  const get = async p => { const r = await fetch(base + p); const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status); return j; };
  const post = async (p, body) => {
    const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-mediatuna-token': token }, body: JSON.stringify(body) });
    const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status); return j;
  };
  return {
    base, index: () => get('/api/index'), photo: id => get('/api/photo/' + id), models: () => get('/api/models'),
    categories: () => get('/api/categories'), saveCategories: text => post('/api/categories', { text }),
    edit: (id, edit) => post('/api/edit/' + id, { edit }), bulk: (ids, edit) => post('/api/bulk', { ids, edit }), reload: () => post('/api/reload', {}),
    thumb: id => base + '/thumb/' + id, full: id => base + '/full/' + id,
  };
}
