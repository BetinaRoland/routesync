// Derives coordinates, road distances, stop order and route geometry for the supplied boarding points.
// Needs internet (free OpenStreetMap Nominatim + public OSRM). Run it on your own computer:
//
//   node geocode_boarding_points.js geocode            step 1: coordinates   (about 1 request/second, resumable)
//   node geocode_boarding_points.js roads              step 2: road distance, order, route geometry (resumable)
//   node geocode_boarding_points.js report             step 3: print the review summary
//
// Options: --college "lat,lng"  (default: looked up from "National Engineering College, Kovilpatti")
//          --limit N            (try a few first)   ROUTING_URL=http://localhost:5000 to use your own OSRM
//
// Results go to data/import_ready/geo/. Every lookup is cached in data/geo_cache/ so an interrupted run resumes.
// A derived coordinate is NOT a college confirmation and NOT an administrative approval.
const fs = require('fs');
const path = require('path');
const g = require('./geo_lib');

const ROOT = path.join(__dirname, '..');
const IN = process.env.GEO_IN || path.join(ROOT, 'data', 'import_ready'), OUT = process.env.GEO_OUT || path.join(IN, 'geo'), CACHE = process.env.GEO_CACHE || path.join(ROOT, 'data', 'geo_cache');
fs.mkdirSync(OUT, { recursive: true }); fs.mkdirSync(CACHE, { recursive: true });
const argv = process.argv.slice(2), cmd = argv[0];
const opt = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
const LIMIT = opt('limit') ? Number(opt('limit')) : Infinity;
const UA = 'RouteSync-college-import/1.0 (student project; contact via repository owner)';
const OSRM = process.env.ROUTING_URL || 'https://router.project-osrm.org';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
const esc = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const writeCsv = (file, rows, cols) => fs.writeFileSync(file, [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n') + '\n');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const loadCsv = (f) => parseCsv(fs.readFileSync(path.join(IN, f), 'utf8'));

let last = 0;
async function getJson(url, minGap) {
  const wait = process.env.GEO_NO_DELAY ? 0 : last + minGap - Date.now(); if (wait > 0) await sleep(wait);
  for (let attempt = 1; attempt <= 3; attempt++) {
    last = Date.now();
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'en' } });
      if (res.status === 429 || res.status >= 500) { await sleep(5000 * attempt); continue; }
      return await res.json();
    } catch (e) { if (attempt === 3) throw e; await sleep(3000 * attempt); }
  }
  throw new Error('service unavailable: ' + url);
}
async function nominatim(cache, q) {
  if (cache[q]) return cache[q];
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=0&limit=5&countrycodes=in&q=${encodeURIComponent(q)}`;
  cache[q] = await getJson(url, 1100);
  return cache[q];
}

async function geocode() {
  const cacheFile = path.join(CACHE, 'nominatim.json'), cache = readJson(cacheFile, {});
  const points = loadCsv('boarding_points.csv');
  const places = [...new Set(points.map((p) => p.place))];
  let college = opt('college') ? { lat: Number(opt('college').split(',')[0]), lng: Number(opt('college').split(',')[1]) } : null;
  if (!college) {
    const r = await nominatim(cache, 'National Engineering College, Kovilpatti, Tamil Nadu, India');
    if (!r.length) throw new Error('College location not found. Pass --college "lat,lng".');
    college = { lat: Number(r[0].lat), lng: Number(r[0].lon) };
  }
  const centroids = {};
  for (const pl of places) {
    const r = await nominatim(cache, `${pl}, Tamil Nadu, India`);
    centroids[pl] = r.length && g.inServiceBox({ lat: Number(r[0].lat), lng: Number(r[0].lon) }) ? { lat: Number(r[0].lat), lng: Number(r[0].lon) } : null;
    fs.writeFileSync(cacheFile, JSON.stringify(cache));
  }
  const rows = []; let n = 0;
  for (const p of points) {
    if (n++ >= LIMIT) break;
    const stop = { name: p.name, place: p.place };
    let found;
    if (p.data_status === 'TEST_DATA') found = { status: 'skipped_test_data', confidence: 'none', coord: null, reasons: ['test data is never geocoded for production'], query: '' };
    else {
      const queries = [`${p.name}, ${p.place}, Tamil Nadu, India`, `${p.name} ${p.place}`];
      let cands = [], used = queries[0];
      for (const q of queries) { cands = await nominatim(cache, q); used = q; if (cands.length) break; }
      found = { ...g.chooseCandidate(stop, cands.map((c) => ({ ...c, name: c.name || c.display_name?.split(',')[0] })), centroids[p.place]), query: used };
    }
    rows.push({ id: p.boarding_point_id, name: p.name, place: p.place, bus_number: p.bus_number, coord: found.coord, found });
    if (n % 20 === 0) fs.writeFileSync(cacheFile, JSON.stringify(cache));
  }
  fs.writeFileSync(cacheFile, JSON.stringify(cache));
  const dup = g.findDuplicateCoordinates(rows), dupIds = new Set(dup.flatMap((d) => d.stops));
  const shared = g.findSharedPhysicalStops(rows), sharedIds = new Set(shared.flatMap((s) => s.ids));
  const out = rows.map((r) => {
    const f = r.found, isDup = dupIds.has(r.id);
    let status = f.status, conf = f.confidence;
    if (isDup && r.coord) { conf = 'low'; status = 'duplicate_coordinate'; }
    return {
      boarding_point_id: r.id, name: r.name, place: r.place, bus_number: r.bus_number,
      latitude: r.coord && status !== 'place_centroid_only' && status !== 'implausible' ? r.coord.lat.toFixed(6) : '',
      longitude: r.coord && status !== 'place_centroid_only' && status !== 'implausible' ? r.coord.lng.toFixed(6) : '',
      geo_lookup_status: status, coordinate_confidence: conf, coordinate_source: 'openstreetmap_nominatim',
      lookup_query: f.query || '', lookup_date: new Date().toISOString().slice(0, 10), distance_to_place_km: f.distanceToPlaceKm == null ? '' : f.distanceToPlaceKm.toFixed(2),
      shared_physical_stop: sharedIds.has(r.id) ? 'true' : 'false', needs_review: (conf === 'high' && !isDup) ? 'false' : 'true', notes: (f.reasons || []).join('; ') + (isDup ? '; shares a coordinate with a different stop' : ''),
    };
  });
  writeCsv(path.join(OUT, 'boarding_points_geo.csv'), out, Object.keys(out[0]));
  fs.writeFileSync(path.join(OUT, 'college.json'), JSON.stringify({ college, source: opt('college') ? 'supplied' : 'nominatim' }, null, 2));
  fs.writeFileSync(path.join(OUT, 'geo_duplicates.json'), JSON.stringify({ duplicateCoordinates: dup, sharedPhysicalStops: shared }, null, 2));
  console.log(`geocoded ${out.length}; duplicates flagged ${dup.length}`); report();
}

async function osrmRoute(coords, geometry) {
  const u = `${OSRM}/route/v1/driving/${coords.map((c) => `${c.lng},${c.lat}`).join(';')}?overview=${geometry ? 'full&geometries=geojson' : 'false'}`;
  const j = await getJson(u, 1000);
  if (j.code !== 'Ok' || !j.routes?.length) return null;
  return { km: j.routes[0].distance / 1000, geometry: j.routes[0].geometry, waypoints: j.waypoints };
}

async function roads() {
  const geo = loadGeoRows(); const { college } = readJson(path.join(OUT, 'college.json'), {});
  if (!college) throw new Error('Run the geocode step first.');
  const cacheFile = path.join(CACHE, 'osrm.json'), cache = readJson(cacheFile, {});
  const usable = geo.filter((r) => r.latitude && r.longitude && r.coordinate_confidence !== 'none');
  for (const r of usable) {
    const k = `${r.latitude},${r.longitude}`;
    if (!cache[k]) {
      const res = await osrmRoute([{ lat: Number(r.latitude), lng: Number(r.longitude) }, college], false);
      cache[k] = res ? { roadKm: res.km, snapMeters: res.waypoints[0].distance } : { roadKm: null, snapMeters: null };
      fs.writeFileSync(cacheFile, JSON.stringify(cache));
    }
  }
  const routes = loadCsv('routes.csv'), stopsIn = loadCsv('route_stops.csv'), byId = new Map(geo.map((r) => [r.boarding_point_id, r]));
  const derivedStops = [], geometry = {}, routeReport = [];
  for (const rt of routes) {
    const mine = stopsIn.filter((s) => s.route_id === rt.route_id);
    const withGeo = mine.map((s) => {
      const gr = byId.get(s.boarding_point_id), k = gr && gr.latitude ? `${gr.latitude},${gr.longitude}` : null, c = k ? cache[k] : null;
      return { id: s.boarding_point_id, name: s.stop_name, place: s.place, coord: gr && gr.latitude ? { lat: Number(gr.latitude), lng: Number(gr.longitude) } : null,
        roadKm: c?.roadKm ?? NaN, snapMeters: c?.snapMeters ?? null, confidence: gr?.coordinate_confidence || 'none', test: gr?.geo_lookup_status === 'skipped_test_data' };
    });
    const ok = withGeo.filter((s) => s.coord && Number.isFinite(s.roadKm) && !s.test), missing = withGeo.filter((s) => !ok.includes(s));
    const ordered = g.orderByRoadDistance(ok), issues = g.routePlausibility(ordered, college);
    ordered.forEach((s) => derivedStops.push({ route_id: rt.route_id, stop_sequence: s.sequence, sequence_source: 'derived_road_distance_to_college_farthest_first', boarding_point_id: s.id, stop_name: s.name, place: s.place, road_km_to_college: s.roadKm.toFixed(2) }));
    missing.forEach((s) => derivedStops.push({ route_id: rt.route_id, stop_sequence: '', sequence_source: 'unresolved', boarding_point_id: s.id, stop_name: s.name, place: s.place, road_km_to_college: '' }));
    let km = null;
    if (ordered.length && !missing.length && !issues.length) {
      const res = await osrmRoute([...ordered.map((s) => s.coord), college], true);
      if (res) { km = Math.round(res.km * 10) / 10; geometry[rt.route_id] = { routeKm: km, routeGeometry: g.downsample(res.geometry.coordinates.map((c) => ({ lat: c[1], lng: c[0] })), 400) }; }
      else issues.push({ id: rt.route_id, issue: 'no road route found through the ordered stops' });
    }
    const ready = km != null && !!rt.region_id && !missing.length && !issues.length;
    routeReport.push({ route_id: rt.route_id, bus_number: rt.bus_number, stops: mine.length, resolved_stops: ok.length, missing_stops: missing.map((s) => s.id).join(';'), issues: issues.map((i) => `${i.id}: ${i.issue}`).join(' | '), region_id: rt.region_id, route_km: km ?? '', geometry_ready: km != null, operationally_eligible: ready });
  }
  writeCsv(path.join(OUT, 'route_stops_derived.csv'), derivedStops, ['route_id', 'stop_sequence', 'sequence_source', 'boarding_point_id', 'stop_name', 'place', 'road_km_to_college']);
  writeCsv(path.join(OUT, 'route_validation.csv'), routeReport, Object.keys(routeReport[0]));
  fs.writeFileSync(path.join(OUT, 'route_geometry.json'), JSON.stringify(geometry));
  console.log(`routes with geometry ${Object.keys(geometry).length}/${routes.length}`); report();
}

function loadGeoRows() { return parseCsv(fs.readFileSync(path.join(OUT, 'boarding_points_geo.csv'), 'utf8')); }
function report() {
  const f = path.join(OUT, 'boarding_points_geo.csv'); if (!fs.existsSync(f)) return console.log('no geocode results yet');
  const rows = loadGeoRows(), by = (k) => rows.reduce((a, r) => (a[r[k]] = (a[r[k]] || 0) + 1, a), {});
  console.log('lookup status:', by('geo_lookup_status')); console.log('confidence:', by('coordinate_confidence'));
  console.log('needs review:', rows.filter((r) => r.needs_review === 'true').length, 'of', rows.length);
  const rv = path.join(OUT, 'route_validation.csv');
  if (fs.existsSync(rv)) { const r = parseCsv(fs.readFileSync(rv, 'utf8')); console.log('routes operationally eligible:', r.filter((x) => x.operationally_eligible === 'true').length, 'of', r.length); }
}
(async () => {
  if (cmd === 'geocode') await geocode(); else if (cmd === 'roads') await roads(); else if (cmd === 'report') report();
  else console.log('usage: node geocode_boarding_points.js geocode|roads|report [--college "lat,lng"] [--limit N]');
})().catch((e) => { console.error(e.message); process.exit(1); });
