// Work kept between visits. Where the page's host offers storage (inside Claude), that is
// used; on any other site it goes in this browser's own database. Either way it stays put:
// nothing is sent anywhere.
export const KEPT = 8;

/** The host's storage: one model, up to about 4.5 MB. */
const hosted = {
  limit: 4.5e6,
  async all() {
    let r;
    try { r = await window.storage.get('plinth:latest', false); }
    catch (err) { if (err?.code === 'read_failed') throw err; return []; } // otherwise simply nothing kept yet
    const data = r?.value ? JSON.parse(r.value) : null;
    return data?.defs?.length ? [{ id: 'latest', name: data.name, at: data.at, data }] : [];
  },
  async get() { return (await this.all())[0]?.data || null; },
  put: (item, text) => window.storage.set('plinth:latest', text, false),
  drop: () => window.storage.delete('plinth:latest', false),
  note: async () => {},
  noted: async () => null,
};

let db = null;
const open = () => (db ||= new Promise((ok, no) => {
  const r = indexedDB.open('plinth', 1);
  r.onupgradeneeded = () => { for (const s of ['index', 'models', 'notes']) r.result.createObjectStore(s); };
  r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); db = null; }; ok(r.result); };
  r.onerror = () => no(r.error || new Error('storage'));
}).catch((err) => { db = null; throw err; }));
const work = async (stores, mode, fn) => {
  const d = await open();
  return new Promise((ok, no) => {
    const t = d.transaction(stores, mode), got = fn(...stores.map((s) => t.objectStore(s)));
    t.oncomplete = () => ok(got?.result);
    t.onabort = t.onerror = () => no(t.error || new Error('storage'));
  });
};

/** This browser's database: the last few models, whatever their size. */
const own = {
  limit: 1.5e8,
  async all() { return (await work(['index'], 'readonly', (i) => i.getAll())).sort((a, b) => b.at - a.at); },
  async get(id) { const t = await work(['models'], 'readonly', (m) => m.get(id)); return t ? JSON.parse(t) : null; },
  async put(item, text) {
    await work(['index', 'models'], 'readwrite', (i, m) => { i.put(item, item.id); m.put(text, item.id); });
    for (const old of (await this.all()).slice(KEPT)) await this.drop(old.id);
  },
  drop: (id) => work(['index', 'models'], 'readwrite', (i, m) => { i.delete(id); m.delete(id); }),
  note: (key, value) => work(['notes'], 'readwrite', (n) => { n.put(value, key); }),
  noted: (key) => work(['notes'], 'readonly', (n) => n.get(key)),
};

export function shelf() {
  if (window.storage?.get) return hosted;
  try { return window.indexedDB ? own : null; } catch { return null; }
}
