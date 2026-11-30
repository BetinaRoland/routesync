// Staged, resumable college data import. Default is a DRY RUN that writes nothing.
//
//   node import_college_data.js                         dry run: validate, compare with Firebase (read only), full report
//   node import_college_data.js --offline               dry run without reading Firebase
//   node import_college_data.js --write                 write imported (INACTIVE) records, then verify them
//   node import_college_data.js --write --resume ID     continue a failed run
//   node import_college_data.js --activate --approve-eligible   activate only records that pass every check
//   node import_college_data.js --allocations propose   write allocation PROPOSALS (no active allocation)
//   node import_college_data.js --allocations activate  turn valid proposals into allocations
//   node import_college_data.js --drivers [--write] [--update-assignment]
//   node import_college_data.js --link-riders --write   after students register
//
// Options: --update  merge importer-owned fields into existing records (never allocation, login, approval or status fields)
// Credentials for anything that touches Firebase: GOOGLE_APPLICATION_CREDENTIALS and DATABASE_URL.
// Existing records are never deleted or overwritten. Firestore batches are not one transaction, so every record
// carries the importId, writes use create(), and a resumed run skips what its own earlier attempt already wrote.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const L = require('./import_lib');

const ROOT = path.join(__dirname, '..');
const IN = process.env.IMPORT_IN || path.join(ROOT, 'data', 'import_ready');
const RUNS = process.env.IMPORT_RUNS || path.join(ROOT, 'data', 'import_runs');
const argv = process.argv.slice(2), has = (f) => argv.includes(f), opt = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
const WRITE = has('--write'), UPDATE = has('--update'), OFFLINE = has('--offline');
const YEAR = process.env.ACADEMIC_YEAR || '2026-27';
const CHUNK = 200;

function parseCsv(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.some((x) => x !== '')) rows.push(row); row = []; }
    else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); if (row.some((x) => x !== '')) rows.push(row); }
  const head = rows.shift().map((h) => h.replace(/^﻿/, '').trim());
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}
const file = (f) => path.join(IN, f), exists = (f) => fs.existsSync(file(f));
const load = (f) => parseCsv(fs.readFileSync(file(f), 'utf8'));
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(file(f))).digest('hex');
const SOURCES = ['buses.csv', 'routes.csv', 'route_stops.csv', 'boarding_points.csv', 'students_roster.csv', 'student_mappings.csv'];
const OPTIONAL = ['geo/boarding_points_geo.csv', 'geo/route_stops_derived.csv', 'geo/route_geometry.json'];

// ---------- stages 1-3: validate sources, merge geo data, check relationships ----------
function stage1to3(importId) {
  for (const f of SOURCES) if (!exists(f)) throw new Error(`Missing ${f}. Run: python3 tools/prepare_college_data.py`);
  const d = { buses: load('buses.csv'), routes: load('routes.csv'), stops: load('route_stops.csv'), points: load('boarding_points.csv'), roster: load('students_roster.csv'), map: load('student_mappings.csv') };
  const geo = new Map(exists(OPTIONAL[0]) ? load(OPTIONAL[0]).map((r) => [r.boarding_point_id, r]) : []);
  const derived = exists(OPTIONAL[1]) ? load(OPTIONAL[1]) : [];
  const geometry = exists(OPTIONAL[2]) ? JSON.parse(fs.readFileSync(file(OPTIONAL[2]), 'utf8')) : {};
  const problems = [];
  const dup = (rows, k, label) => { const s = new Set(); for (const r of rows) { if (s.has(r[k])) problems.push(`duplicate ${label} ${r[k]}`); s.add(r[k]); } return s; };
  const busIds = dup(d.buses, 'bus_id', 'bus id'); dup(d.buses, 'registration_number', 'registration');
  const routeIds = dup(d.routes, 'route_id', 'route id'), pointIds = dup(d.points, 'boarding_point_id', 'boarding point id'), studentIds = dup(d.roster, 'student_id', 'student id');
  dup(d.roster, 'register_number', 'roll number');
  for (const b of d.buses) { if (!(Number(b.capacity) >= 1 && Number(b.capacity) <= 120)) problems.push(`bus ${b.bus_number}: capacity ${b.capacity}`); if (!routeIds.has(b.route_id)) problems.push(`bus ${b.bus_number}: route missing`); }
  for (const s of d.stops) { if (!routeIds.has(s.route_id)) problems.push(`stop ${s.boarding_point_id}: route missing`); if (!pointIds.has(s.boarding_point_id)) problems.push(`route ${s.route_id}: stop ${s.boarding_point_id} missing`); }
  const stopsOf = {}; for (const s of d.stops) (stopsOf[s.route_id] ??= new Set()).add(s.boarding_point_id);
  for (const m of d.map) {
    if (!studentIds.has(m.student_id)) problems.push(`mapping for unknown student ${m.student_id}`);
    if (!busIds.has(L.safeId(m.bus_number))) problems.push(`student ${m.student_id}: bus ${m.bus_number} missing`);
    if (!pointIds.has(m.boarding_point_id)) problems.push(`student ${m.student_id}: boarding point missing`);
    else if (!(stopsOf[`route_${L.safeId(m.bus_number).toLowerCase()}`] || new Set()).has(m.boarding_point_id)) problems.push(`student ${m.student_id}: stop not on bus route`);
  }
  for (const [rid, set] of Object.entries(stopsOf)) { const rt = d.routes.find((r) => r.route_id === rid); if (rt && Number(rt.stop_count) !== set.size) problems.push(`route ${rid}: stop count mismatch`); }
  const rostered = {}; for (const m of d.map) rostered[m.bus_number] = (rostered[m.bus_number] || 0) + 1;
  const docs = {
    boardingPoints: L.buildBoardingPoints(d.points, geo, importId), routes: L.buildRoutes(d.routes, d.stops, derived, geometry, importId, d.points),
    buses: L.buildBuses(d.buses, rostered, importId), students: L.buildStudents(d.roster, d.map, YEAR, importId), allocationProposals: L.buildProposals(d.map, YEAR, importId),
  };
  return { d, docs, problems, geoPresent: geo.size > 0, derivedPresent: derived.length > 0, geometryCount: Object.keys(geometry).length };
}

// ---------- stage 4: read existing Firebase records ----------
async function readExisting(db, cols) {
  const out = {};
  for (const c of cols) { const snap = await db.collection(c).get(); out[c] = new Map(snap.docs.map((x) => [x.id, x.data()])); }
  return out;
}

// ---------- stage 5: compare ----------
function compare(docs, existing, importId) {
  const res = {};
  for (const [col, list] of Object.entries(docs)) {
    const ex = existing ? existing[col] : null; const r = { create: [], skip: [], update: [], resumed: [] };
    for (const doc of list) {
      const e = ex && ex.get(doc.id);
      if (!e) r.create.push(doc);
      else if (e.importId === importId) r.resumed.push(doc);
      else if (UPDATE) r.update.push(doc); else r.skip.push(doc);
    }
    res[col] = r;
  }
  return res;
}
const summarize = (cmp) => Object.fromEntries(Object.entries(cmp).map(([c, r]) => [c, { create: r.create.length, skip_existing: r.skip.length, update: r.update.length, already_written_by_this_run: r.resumed.length }]));

// ---------- stage 6: preview report ----------
function previewReport(plan, cmp, existingRead) {
  const { docs, problems } = plan, ptsById = new Map(docs.boardingPoints.map((p) => [p.id, p.data]));
  const pointsOk = docs.boardingPoints.filter((p) => L.pointEligible(p.data).length === 0).length;
  const routesOk = docs.routes.filter((r) => L.routeEligible(r.data, ptsById).length === 0).length;
  const rep = {
    problems, existing_compared: existingRead, counts: summarize(cmp),
    boarding_points: { total: docs.boardingPoints.length, with_derived_coordinates: docs.boardingPoints.filter((p) => p.data.latitude != null).length, test_data: docs.boardingPoints.filter((p) => p.data.isTestData).length, eligible_for_activation: pointsOk, college_confirmed: 0 },
    routes: { total: docs.routes.length, with_road_geometry: docs.routes.filter((r) => r.data.routeKm != null).length, eligible_for_activation: routesOk, stop_sequence_unresolved: docs.routes.filter((r) => r.data.stopSequenceStatus === 'unresolved').length },
    buses: { total: docs.buses.length, without_default_driver: docs.buses.length, note: 'Buses stay inactive until a default driver, region and active route exist.' },
    students: { profiles: docs.students.length, proposals: docs.allocationProposals.filter((p) => p.data.status === 'proposed').length, blocked: docs.allocationProposals.filter((p) => p.data.status === 'blocked').length, active_allocations_created: 0 },
    geo_inputs: { coordinates_file: plan.geoPresent, derived_order_file: plan.derivedPresent, routes_with_geometry: plan.geometryCount },
  };
  return rep;
}

// ---------- manifest ----------
const mpath = (id) => path.join(RUNS, id, 'manifest.json');
function loadManifest(id) { try { return JSON.parse(fs.readFileSync(mpath(id), 'utf8')); } catch { return null; } }
function saveManifest(m) { fs.mkdirSync(path.dirname(mpath(m.importId)), { recursive: true }); m.updatedAt = new Date().toISOString(); fs.writeFileSync(mpath(m.importId), JSON.stringify(m, null, 2)); }
function sources() { const o = {}; for (const f of [...SOURCES, ...OPTIONAL]) if (exists(f)) o[f] = sha(f); return o; }
function latestIncomplete() { try { const ids = fs.readdirSync(RUNS).sort().reverse(); for (const id of ids) { const m = loadManifest(id); if (m && m.stage !== 'verified' && m.stage !== 'activated') return id; } } catch {} return null; }

// ---------- stage 7-8: write inactive/imported records and verify ----------
async function writeStage(ctx, plan, cmp, m) {
  const { db, FieldValue } = ctx; const now = FieldValue.serverTimestamp();
  m.stage = 'writing'; saveManifest(m);
  for (const col of ['boardingPoints', 'routes', 'buses', 'students', 'allocationProposals']) {
    const r = cmp[col], todo = [...r.create.map((d) => ({ d, mode: 'create' })), ...r.update.map((d) => ({ d, mode: 'update' }))];
    for (let i = 0; i < todo.length; i += CHUNK) {
      const key = `${col}:${i}`; if (m.chunks[key] === 'done') continue;
      const batch = db.batch();
      for (const { d, mode } of todo.slice(i, i + CHUNK)) {
        const ref = db.doc(`${col}/${d.id}`);
        if (mode === 'create') batch.create(ref, { ...d.data, createdAt: now });
        else { const data = { ...d.data }; for (const k of L.PROTECTED_ON_UPDATE) delete data[k]; batch.set(ref, { ...data, updatedAt: now }, { merge: true }); }
      }
      try { await batch.commit(); m.chunks[key] = 'done'; m.written[col] = (m.written[col] || 0) + Math.min(CHUNK, todo.length - i); }
      catch (e) { m.chunks[key] = 'failed'; m.failures.push({ chunk: key, error: e.message, at: new Date().toISOString() }); m.stage = 'write_failed'; saveManifest(m); throw new Error(`Write failed at ${key}: ${e.message}. Nothing was rolled back; resume with --write --resume ${m.importId}`); }
      saveManifest(m);
    }
  }
  m.stage = 'written'; saveManifest(m);
}
async function verifyStage(ctx, plan, m) {
  const bad = [];
  for (const [col, list] of Object.entries(plan.docs)) {
    const snap = await ctx.db.collection(col).get(), got = new Map(snap.docs.map((x) => [x.id, x.data()]));
    for (const d of list) {
      const e = got.get(d.id);
      if (!e) { bad.push(`${col}/${d.id} missing`); continue; }
      if (e.importId === m.importId) {
        for (const k of ['status', 'importStatus']) if (d.data[k] !== undefined && e[k] !== d.data[k]) bad.push(`${col}/${d.id}.${k} = ${e[k]}, expected ${d.data[k]}`);
        if (col === 'boardingPoints' && e.isTestData && e.status !== 'inactive') bad.push(`test point ${d.id} is not inactive`);
      }
    }
  }
  m.verification = { checkedAt: new Date().toISOString(), problems: bad.slice(0, 50), problemCount: bad.length };
  m.stage = bad.length ? 'verification_failed' : 'verified'; saveManifest(m);
  return bad;
}

// ---------- stage 9: activate only what passes every check ----------
async function activateStage(ctx, m) {
  if (m.stage !== 'verified' && m.stage !== 'activated') throw new Error(`Run ${m.importId} is "${m.stage}". Activation needs a verified run.`);
  if (!has('--approve-eligible')) throw new Error('Activation is an administrative approval. Re-run with --approve-eligible to approve every record that passes all checks.');
  const { db, FieldValue } = ctx, now = FieldValue.serverTimestamp(), snap = async (c) => new Map((await db.collection(c).get()).docs.map((x) => [x.id, x.data()]));
  const points = await snap('boardingPoints'), routes = await snap('routes'), buses = await snap('buses'), report = { points: 0, routes: 0, buses: 0, skipped: [] };
  for (const [id, p] of points) {
    if (p.importId !== m.importId || p.status === 'active') continue;
    const why = L.pointEligible(p); if (why.length) { report.skipped.push(`boardingPoints/${id}: ${why.join(', ')}`); continue; }
    await db.doc(`boardingPoints/${id}`).update({ approvalStatus: 'approved', status: 'active', approvedBy: 'import_operator', approvedAt: now, approvalBasis: 'derived coordinate, not college confirmed', updatedAt: now }); points.get(id).status = 'active'; points.get(id).approvalStatus = 'approved'; report.points++;
  }
  for (const [id, r] of routes) {
    if (r.importId !== m.importId || r.status === 'active') continue;
    const why = L.routeEligible(r, new Map([...points].map(([k, v]) => [k, { ...v, ...(v.status === 'active' ? { coordinateConfidence: v.coordinateConfidence } : {}) }])));
    const stopsActive = r.stopIds.every((s) => points.get(s) && points.get(s).status === 'active' || (points.get(s) && L.pointEligible(points.get(s)).length === 0));
    if (why.length || !stopsActive) { report.skipped.push(`routes/${id}: ${(why.length ? why : ['a stop is not active']).join(', ')}`); continue; }
    await db.doc(`routes/${id}`).update({ status: 'active', updatedAt: now }); r.status = 'active'; report.routes++;
  }
  for (const [id, b] of buses) {
    if (b.importId !== m.importId || b.status === 'active') continue;
    const why = L.busEligible(b, routes.get(b.routeId)); if (why.length) { report.skipped.push(`buses/${id}: ${why.join(', ')}`); continue; }
    await db.doc(`buses/${id}`).update({ status: 'active', availability: true, updatedAt: now }); report.buses++;
  }
  m.stage = 'activated'; m.activation = { ...report, at: new Date().toISOString() }; saveManifest(m);
  return report;
}

// ---------- allocations (separate from profile import) ----------
async function allocationsStage(ctx, mode) {
  const { db, FieldValue } = ctx, now = FieldValue.serverTimestamp(), snap = async (c) => new Map((await db.collection(c).get()).docs.map((x) => [x.id, x.data()]));
  if (mode === 'propose') { console.log('Allocation proposals are written by --write. Nothing else to do.'); return; }
  const proposals = [...(await snap('allocationProposals')).values()], buses = await snap('buses'), routes = await snap('routes'), points = await snap('boardingPoints'), students = await snap('students'), allocs = await snap('allocations');
  const activeCounts = {}; for (const a of allocs.values()) if (a.status === 'active') activeCounts[a.busId] = (activeCounts[a.busId] || 0) + 1;
  const plan = L.planActivations({ proposals, buses, routes, points, students, activeCounts, existingAllocations: new Set(allocs.keys()) });
  const by = plan.rejected.reduce((a, r) => (a[r.reason] = (a[r.reason] || 0) + 1, a), {});
  console.log(`allocations that pass every check: ${plan.activate.length}; rejected: ${plan.rejected.length}`); console.log('rejected by reason:', by);
  console.log('over-capacity groups:', Object.entries(plan.groups).filter(([, g]) => g.over).map(([b, g]) => `${b} (${g.proposed + g.activeAlready}/${g.capacity})`).join(', ') || 'none');
  if (!WRITE) return console.log('Dry run. Add --write to create these allocations.');
  for (const p of plan.activate) {
    const id = `${p.studentId}_${p.academicYear}`;
    await db.runTransaction(async (t) => {
      const a = await t.get(db.doc(`allocations/${id}`)); if (a.exists) return;
      const s = (await t.get(db.doc(`students/${p.studentId}`))).data(); if (!s || s.allocationId) return;
      const b = (await t.get(db.doc(`buses/${p.busId}`))).data(); if (!b || (b.allocated || 0) + 1 > b.capacity) return;
      t.create(db.doc(`allocations/${id}`), { allocationId: id, studentId: p.studentId, authUid: s.authUid || null, busId: p.busId, routeId: p.routeId, boardingPointId: p.boardingPointId, academicYear: p.academicYear, status: 'active', allocatedAt: now, approvedBy: 'import_operator', source: 'college_allocation_workbook' });
      t.update(db.doc(`students/${p.studentId}`), { allocationId: id, approvedBoardingPointId: p.boardingPointId, allocationStatus: 'allocated' });
      t.update(db.doc(`buses/${p.busId}`), { allocated: (b.allocated || 0) + 1 });
      t.update(db.doc(`allocationProposals/${id}`), { status: 'activated' });
    });
  }
  console.log('allocations written. Run --link-riders --write after students register.');
}

// ---------- driver assignments ----------
async function driversStage(ctx) {
  const f = 'bus_driver_assignments_TO_FILL.csv'; if (!exists(f)) throw new Error(`Missing ${f}`);
  const rows = load(f).filter((r) => r.driver_name), UA = has('--update-assignment');
  console.log(`${rows.length} of ${load(f).length} bus rows have a driver name.`);
  const snap = async (c) => new Map((await ctx.db.collection(c).get()).docs.map((x) => [x.id, x.data()]));
  const buses = await snap('buses'), drivers = await snap('drivers');
  const { ok, conflicts } = L.validateAssignments(rows, { buses, drivers, updateAssignment: UA });
  console.log(`valid: ${ok.length}; conflicts: ${conflicts.filter((c) => !c.info).length}`);
  for (const c of conflicts) console.log(` ${c.info ? 'info' : 'CONFLICT'} bus ${c.bus} / ${c.driver}: ${c.why}`);
  if (!WRITE) return console.log('Dry run. Add --write to create profiles and assign. Conflicts are never resolved automatically.');
  const { FieldValue } = ctx, now = FieldValue.serverTimestamp();
  for (const a of ok) {
    await ctx.db.runTransaction(async (t) => {
      const bRef = ctx.db.doc(`buses/${a.busId}`), dRef = ctx.db.doc(`drivers/${a.driverId}`);
      const bus = (await t.get(bRef)).data(), dr = await t.get(dRef);
      if (!bus || (bus.driverId && bus.driverId !== a.replaces)) throw new Error(`bus ${a.busId} changed during import`);
      if (dr.exists && dr.data().assignedBusId && dr.data().assignedBusId !== a.busId) throw new Error(`driver ${a.driverId} became busy`);
      if (!dr.exists) t.create(dRef, { driverId: a.driverId, authUid: null, name: a.driver_name, email: a.driver_email_optional || '', contact: a.driver_phone, permittedRegionIds: a.regions, assignedBusId: a.busId, status: 'active', loginLinked: false, createdAt: now });
      else t.update(dRef, { assignedBusId: a.busId });
      if (a.replaces) { t.update(ctx.db.doc(`drivers/${a.replaces}`), { assignedBusId: null }); t.create(ctx.db.collection('driverAssignmentHistory').doc(), { busId: a.busId, driverId: a.replaces, action: 'unassigned', at: now, source: 'import_script' }); }
      t.update(bRef, { driverId: a.driverId, driverName: a.driver_name, driverContact: a.driver_phone, version: (bus.version || 1) + 1 });
      t.create(ctx.db.collection('driverAssignmentHistory').doc(), { busId: a.busId, driverId: a.driverId, action: 'assigned', at: now, source: 'import_script' });
    });
    console.log(`bus ${a.busId} -> ${a.driver_name}`);
  }
}

async function linkRiders(ctx) {
  if (!WRITE) return console.log('Dry run. Add --write to link registered students to their allocations.');
  const { db, FieldValue } = ctx, now = FieldValue.serverTimestamp(); let n = 0; const mirror = {};
  for (const s of (await db.collection('students').get()).docs) {
    const d = s.data(); if (!d.authUid || !d.allocationId) continue;
    const aRef = db.doc(`allocations/${d.allocationId}`), a = (await aRef.get()).data();
    if (!a || a.status !== 'active' || a.authUid === d.authUid) continue;
    await aRef.update({ authUid: d.authUid, linkedAt: now }); mirror[`riders/${a.busId}/${d.authUid}`] = true; mirror[`riderStop/${d.authUid}`] = a.boardingPointId; n++;
  }
  if (ctx.rtdb && Object.keys(mirror).length) await ctx.rtdb.ref().update(mirror);
  console.log(`linked ${n} registered students`);
}

function connect() {
  if (process.env.IMPORT_FAKE_DB) return require(path.resolve(process.env.IMPORT_FAKE_DB)).connect();
  const admin = require('firebase-admin'); admin.initializeApp({ databaseURL: process.env.DATABASE_URL });
  return { db: admin.firestore(), FieldValue: admin.firestore.FieldValue, rtdb: process.env.DATABASE_URL ? admin.database() : null };
}

async function main() {
  const needsDb = !OFFLINE || WRITE || has('--activate') || opt('allocations') || has('--drivers') || has('--link-riders');
  const ctx = needsDb ? connect() : null;
  if (has('--drivers')) return driversStage(ctx);
  if (has('--link-riders')) return linkRiders(ctx);
  if (opt('allocations')) return allocationsStage(ctx, opt('allocations'));
  let m = null; const resumeId = opt('resume') || (WRITE && !has('--activate') ? latestIncomplete() : null);
  if (has('--activate')) { const id = opt('run') || latestVerified(); if (!id) throw new Error('No verified run found. Use --write first.'); m = loadManifest(id); const r = await activateStage(ctx, m); console.log('activated', r); return; }
  if (resumeId) { m = loadManifest(resumeId); if (!m) throw new Error(`Run ${resumeId} not found`); const now = sources(); for (const [k, v] of Object.entries(m.sources)) if (now[k] !== v) throw new Error(`Source file ${k} changed since run ${resumeId} began. Start a new run.`); }
  const importId = m ? m.importId : new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14) + '_' + crypto.randomBytes(2).toString('hex');
  const plan = stage1to3(importId);
  const existing = ctx && !OFFLINE ? await readExisting(ctx.db, Object.keys(plan.docs)) : null;
  const cmp = compare(plan.docs, existing, importId), rep = previewReport(plan, cmp, !!existing);
  const repDir = path.join(RUNS, importId); fs.mkdirSync(repDir, { recursive: true }); fs.writeFileSync(path.join(repDir, 'preview.json'), JSON.stringify(rep, null, 2));
  console.log(JSON.stringify(rep, null, 2));
  if (plan.problems.length) { console.log(`\n${plan.problems.length} validation problem(s). Fix them before writing.`); if (WRITE) process.exit(1); return; }
  if (!WRITE) return console.log(`\nDRY RUN - nothing was written. Preview saved to data/import_runs/${importId}/preview.json`);
  if (!existing) throw new Error('--write needs Firebase access (do not combine with --offline).');
  m = m || { importId, startedAt: new Date().toISOString(), sources: sources(), stage: 'planned', chunks: {}, written: {}, failures: [], expected: summarize(cmp) };
  await writeStage(ctx, plan, cmp, m);
  const bad = await verifyStage(ctx, plan, m);
  console.log(bad.length ? `Verification FAILED (${bad.length}). Nothing was activated.\n ${bad.slice(0, 10).join('\n ')}` : `Written and verified. Records are INACTIVE. Run ID ${importId}. Next: node import_college_data.js --activate --approve-eligible`);
  await ctx.db.collection('importRuns').doc(importId).set({ importId, stage: m.stage, sources: m.sources, written: m.written, startedAt: m.startedAt, updatedAt: new Date().toISOString(), failures: m.failures.length }, { merge: true });
}
function latestVerified() { try { for (const id of fs.readdirSync(RUNS).sort().reverse()) { const m = loadManifest(id); if (m && (m.stage === 'verified' || m.stage === 'activated')) return id; } } catch {} return null; }
main().catch((e) => { console.error(e.message); process.exit(1); });
