// Pure helpers for coordinate derivation and plausibility checks. No network, no Firebase.
// Straight-line distance is used ONLY to judge plausibility, never as a road distance.
const BOX = { minLat: 8.0, maxLat: 10.8, minLng: 76.7, maxLng: 79.5 }; // southern Tamil Nadu and neighbours
const NOISE = new Set(['the', 'near', 'opp', 'opposite', 'of', 'and', 'in', 'at', 'nagar', 'nagr', 'colony']);

const rad = (d) => (d * Math.PI) / 180;
function haversineKm(a, b) {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.sqrt(h));
}
const validCoord = (c) => c && Number.isFinite(c.lat) && Number.isFinite(c.lng) && Math.abs(c.lat) <= 90 && Math.abs(c.lng) <= 180;
const inServiceBox = (c) => validCoord(c) && c.lat >= BOX.minLat && c.lat <= BOX.maxLat && c.lng >= BOX.minLng && c.lng <= BOX.maxLng;
const tokens = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((t) => t && !NOISE.has(t));
function nameOverlap(query, display) {
  const q = tokens(query); if (!q.length) return 0;
  const d = new Set(tokens(display));
  return q.filter((t) => d.has(t)).length / q.length;
}

// cand: { lat, lng, name, display_name, class, type }.  place: { centroid:{lat,lng} | null }
function scoreCandidate(stop, cand, placeCentroid) {
  const c = { lat: Number(cand.lat), lng: Number(cand.lon ?? cand.lng) };
  const reasons = [];
  if (!validCoord(c)) return { ok: false, confidence: 'none', status: 'not_found', reasons: ['invalid coordinate'] };
  if (!inServiceBox(c)) return { ok: false, confidence: 'none', status: 'implausible', reasons: ['outside southern Tamil Nadu service area'], coord: c };
  let dPlace = null;
  if (placeCentroid) {
    dPlace = haversineKm(c, placeCentroid);
    if (dPlace > 15) return { ok: false, confidence: 'none', status: 'implausible', reasons: [`${dPlace.toFixed(1)} km from "${stop.place}"`], coord: c, distanceToPlaceKm: dPlace };
    if (dPlace * 1000 <= 60) return { ok: false, confidence: 'none', status: 'place_centroid_only', reasons: ['result is the town centre, not this stop'], coord: c, distanceToPlaceKm: dPlace };
  }
  const overlap = nameOverlap(stop.name, `${cand.name || ''} ${cand.display_name || ''}`);
  const exactName = nameOverlap(stop.name, cand.name || '');
  let confidence = 'low';
  if (exactName >= 0.6 && (dPlace === null || dPlace <= 8)) confidence = 'high';
  else if (overlap >= 0.5 || (exactName >= 0.34 && (dPlace === null || dPlace <= 8))) confidence = 'medium';
  reasons.push(`name match ${(Math.max(overlap, exactName) * 100).toFixed(0)}%`, dPlace === null ? 'no place reference' : `${dPlace.toFixed(1)} km from place centre`);
  return { ok: true, confidence, status: confidence === 'low' ? 'found_low_confidence' : 'found', reasons, coord: c, distanceToPlaceKm: dPlace };
}

// Pick the best candidate; if the two best disagree by more than 2 km with similar confidence the lookup is ambiguous.
function chooseCandidate(stop, candidates, placeCentroid) {
  const rank = { high: 3, medium: 2, low: 1, none: 0 };
  const scored = candidates.map((c) => ({ cand: c, ...scoreCandidate(stop, c, placeCentroid) }));
  const ok = scored.filter((s) => s.ok).sort((a, b) => rank[b.confidence] - rank[a.confidence] || (a.distanceToPlaceKm ?? 99) - (b.distanceToPlaceKm ?? 99));
  if (!ok.length) {
    const worst = scored.find((s) => s.status === 'place_centroid_only') || scored.find((s) => s.status === 'implausible') || scored[0];
    return { status: worst ? worst.status : 'not_found', confidence: 'none', coord: null, reasons: worst ? worst.reasons : ['no results'], candidates: scored.length };
  }
  const best = ok[0], second = ok[1];
  if (second && rank[second.confidence] === rank[best.confidence] && haversineKm(best.coord, second.coord) > 2) {
    return { ...best, status: 'ambiguous', confidence: best.confidence === 'high' ? 'medium' : 'low', reasons: [...best.reasons, 'two different locations with equal support'], candidates: scored.length };
  }
  return { ...best, candidates: scored.length };
}

const norm = (s) => tokens(s).join(' ');
const key5 = (c) => `${c.lat.toFixed(5)},${c.lng.toFixed(5)}`;
// Same name in the same place on several buses is one physical stop (fine). Different stops on one coordinate are not.
function findDuplicateCoordinates(points) {
  const by = new Map();
  for (const p of points) if (validCoord(p.coord)) (by.get(key5(p.coord)) ?? by.set(key5(p.coord), []).get(key5(p.coord))).push(p);
  const flagged = [];
  for (const [k, list] of by) {
    const physical = new Set(list.map((p) => `${norm(p.name)}|${norm(p.place)}`));
    if (physical.size > 1) flagged.push({ coordinate: k, stops: list.map((p) => p.id), distinctStops: physical.size });
  }
  return flagged;
}
function findSharedPhysicalStops(points) {
  const by = new Map();
  for (const p of points) if (validCoord(p.coord)) { const k = `${norm(p.name)}|${norm(p.place)}`; (by.get(k) ?? by.set(k, []).get(k)).push(p); }
  return [...by.values()].filter((l) => l.length > 1).map((l) => ({ name: l[0].name, place: l[0].place, ids: l.map((p) => p.id) }));
}

// Order = farthest road distance from college first (pickup order for a morning run). Derived, never supplied.
function orderByRoadDistance(stops) {
  return [...stops].sort((a, b) => b.roadKm - a.roadKm || a.id.localeCompare(b.id)).map((s, i) => ({ ...s, sequence: i + 1 }));
}
// Flags a route whose stops are far apart or whose road distance is wildly longer than the straight line.
function routePlausibility(orderedStops, college) {
  const issues = [];
  for (const s of orderedStops) {
    if (!validCoord(s.coord) || !Number.isFinite(s.roadKm)) { issues.push({ id: s.id, issue: 'missing coordinate or road distance' }); continue; }
    const line = haversineKm(s.coord, college);
    if (s.roadKm + 0.001 < line * 0.95) issues.push({ id: s.id, issue: `road distance ${s.roadKm.toFixed(1)} km shorter than straight line ${line.toFixed(1)} km` });
    if (line > 1 && s.roadKm > line * 3) issues.push({ id: s.id, issue: `road distance ${s.roadKm.toFixed(1)} km is over 3x the straight line ${line.toFixed(1)} km` });
    if (s.snapMeters != null && s.snapMeters > 500) issues.push({ id: s.id, issue: `nearest road is ${Math.round(s.snapMeters)} m away (possibly unreachable)` });
  }
  return issues;
}
function downsample(list, max) {
  if (list.length <= max) return list;
  const out = [], step = (list.length - 1) / (max - 1);
  for (let i = 0; i < max; i++) out.push(list[Math.round(i * step)]);
  return out;
}
module.exports = { BOX, haversineKm, validCoord, inServiceBox, nameOverlap, scoreCandidate, chooseCandidate, findDuplicateCoordinates, findSharedPhysicalStops, orderByRoadDistance, routePlausibility, downsample, norm };
