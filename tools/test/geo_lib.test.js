const test = require('node:test');
const assert = require('node:assert');
const g = require('../geo_lib');
const kov = { lat: 9.17, lng: 77.87 };

test('haversine is sane', () => assert.ok(Math.abs(g.haversineKm({ lat: 0, lng: 0 }, { lat: 0, lng: 1 }) - 111.2) < 0.5));
test('outside service box is implausible', () => {
  const r = g.scoreCandidate({ name: 'Bus Stand', place: 'X' }, { lat: 13.08, lon: 80.27, name: 'Bus Stand' }, null);
  assert.equal(r.status, 'implausible');
});
test('town-centre hit is not accepted as a stop', () => {
  const r = g.scoreCandidate({ name: 'Arun Bakery', place: 'Kovilpatti' }, { lat: 9.1702, lon: 77.8701, name: 'Kovilpatti' }, kov);
  assert.equal(r.status, 'place_centroid_only');
});
test('far from its own town is implausible', () => {
  const r = g.scoreCandidate({ name: 'Arun Bakery', place: 'Kovilpatti' }, { lat: 9.6, lon: 77.87, name: 'Arun Bakery' }, kov);
  assert.equal(r.status, 'implausible');
});
test('good name match near the town is high confidence', () => {
  const r = g.scoreCandidate({ name: 'Arun Bakery', place: 'Kovilpatti' }, { lat: 9.176, lon: 77.874, name: 'Arun Bakery' }, kov);
  assert.equal(r.confidence, 'high');
});
test('two equally supported far-apart candidates are ambiguous', () => {
  const c = [{ lat: 9.176, lon: 77.874, name: 'Arun Bakery' }, { lat: 9.2, lon: 77.9, name: 'Arun Bakery' }];
  assert.equal(g.chooseCandidate({ name: 'Arun Bakery', place: 'Kovilpatti' }, c, kov).status, 'ambiguous');
});
test('different stops on one coordinate are flagged, same physical stop on two buses is not', () => {
  const pts = [
    { id: 'a', name: 'New Bus Stand', place: 'Thoothukudi', coord: { lat: 8.8, lng: 78.1 } },
    { id: 'b', name: 'New Bus Stand', place: 'Thoothukudi', coord: { lat: 8.8, lng: 78.1 } },
    { id: 'c', name: 'Spic Nagar', place: 'Thoothukudi', coord: { lat: 8.7, lng: 78.1 } },
    { id: 'd', name: 'Chathiram', place: 'Thoothukudi', coord: { lat: 8.7, lng: 78.1 } },
  ];
  const dup = g.findDuplicateCoordinates(pts);
  assert.equal(dup.length, 1);
  assert.deepEqual(dup[0].stops.sort(), ['c', 'd']);
  assert.equal(g.findSharedPhysicalStops(pts).length, 1);
});
test('order is farthest road distance first and keeps ids', () => {
  const o = g.orderByRoadDistance([{ id: 'x', roadKm: 5 }, { id: 'y', roadKm: 40 }, { id: 'z', roadKm: 20 }]);
  assert.deepEqual(o.map((s) => s.id), ['y', 'z', 'x']);
  assert.deepEqual(o.map((s) => s.sequence), [1, 2, 3]);
});
test('route plausibility flags impossible road distance and unreachable stops', () => {
  const college = kov;
  const issues = g.routePlausibility([
    { id: 'ok', coord: { lat: 9.3, lng: 77.9 }, roadKm: 18, snapMeters: 20 },
    { id: 'short', coord: { lat: 9.9, lng: 77.9 }, roadKm: 5, snapMeters: 20 },
    { id: 'far', coord: { lat: 9.2, lng: 77.9 }, roadKm: 80, snapMeters: 20 },
    { id: 'off', coord: { lat: 9.3, lng: 77.9 }, roadKm: 18, snapMeters: 2000 },
  ], college);
  assert.deepEqual(issues.map((i) => i.id).sort(), ['far', 'off', 'short']);
});
test('downsample keeps ends', () => {
  const l = Array.from({ length: 1000 }, (_, i) => i), d = g.downsample(l, 400);
  assert.equal(d.length, 400); assert.equal(d[0], 0); assert.equal(d[399], 999);
});
