// TEST ONLY: tiny in-memory Firestore stand-in with JSON persistence so a "crash and resume" can be tested.
const fs = require('fs');
const STATE = process.env.IMPORT_FAKE_STATE;
const store = new Map(Object.entries(STATE && fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : {}));
const save = () => STATE && fs.writeFileSync(STATE, JSON.stringify(Object.fromEntries(store)));
let commits = 0, auto = 0;
const FV = { serverTimestamp: () => 'TS', increment: (n) => ({ inc: n }) };
const clone = (x) => JSON.parse(JSON.stringify(x));
const ref = (p) => ({ path: p, id: p.split('/').pop(),
  async get() { const d = store.get(p); return { exists: d !== undefined, id: p.split('/').pop(), data: () => (d === undefined ? undefined : clone(d)) }; },
  async set(d, o) { store.set(p, o && o.merge && store.has(p) ? { ...store.get(p), ...clone(d) } : clone(d)); save(); },
  async update(d) { if (!store.has(p)) throw new Error('NOT_FOUND ' + p); store.set(p, { ...store.get(p), ...clone(d) }); save(); } });
function apply(ops) {
  for (const o of ops) { const has = store.has(o.p); if (o.k === 'create' && has) throw new Error('ALREADY_EXISTS ' + o.p); if (o.k === 'update' && !has) throw new Error('NOT_FOUND ' + o.p); }
  for (const o of ops) store.set(o.p, o.k === 'set' && o.merge && store.has(o.p) ? { ...store.get(o.p), ...clone(o.d) } : o.k === 'update' ? { ...store.get(o.p), ...clone(o.d) } : clone(o.d));
  save();
}
const collect = (ops) => ({ create: (r, d) => ops.push({ k: 'create', p: r.path, d }), set: (r, d, opt) => ops.push({ k: 'set', p: r.path, d, merge: !!(opt && opt.merge) }), update: (r, d) => ops.push({ k: 'update', p: r.path, d }) });
const db = {
  doc: (p) => ref(p),
  collection: (c) => ({ doc: (id) => ref(`${c}/${id || 'auto' + ++auto}`), async get() { return { docs: [...store].filter(([k]) => k.startsWith(c + '/') && k.split('/').length === 2).map(([k, v]) => ({ id: k.split('/')[1], data: () => clone(v) })) }; } }),
  batch() { const ops = []; return { ...collect(ops), async commit() { commits++; if (process.env.FAIL_AT_COMMIT && commits === Number(process.env.FAIL_AT_COMMIT)) throw new Error('injected failure'); apply(ops); } }; },
  async runTransaction(fn) { const ops = [], t = { get: (r) => r.get(), ...collect(ops) }; await fn(t); apply(ops); },
};
module.exports = { connect: () => ({ db, FieldValue: FV, rtdb: null }) };
