const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const csv = (rows) => rows.map((r) => r.join(',')).join('\n') + '\n';
function fixture({ geo = true } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'imp-')), IN = path.join(tmp, 'in'); fs.mkdirSync(path.join(IN, 'geo'), { recursive: true });
  const w = (f, rows) => fs.writeFileSync(path.join(IN, f), csv(rows));
  w('buses.csv', [['bus_id', 'bus_number', 'registration_number', 'capacity', 'make', 'model', 'route_id', 'region_id', 'default_driver_name', 'default_driver_phone'],
    ['B1', 'B1', 'TN1', 2, 'm', '2020', 'route_b1', 'north', '', ''], ['B2', 'B2', 'TN2', 1, 'm', '2020', 'route_b2', 'north', '', '']]);
  w('routes.csv', [['route_id', 'route_name', 'bus_number', 'corridor', 'stop_count', 'region_id', 'region_source', 'operational_status'],
    ['route_b1', 'R1', 'B1', 'North', 2, 'north', 'derived', 'inactive'], ['route_b2', 'R2', 'B2', 'North', 1, 'north', 'derived', 'inactive']]);
  w('route_stops.csv', [['route_id', 'stop_sequence', 'sequence_source', 'boarding_point_id', 'stop_name', 'place'],
    ['route_b1', '', 'none_supplied', 'bp_b1_a', 'A', 'X'], ['route_b1', '', 'none_supplied', 'bp_b1_t', 'T', 'X'], ['route_b2', '', 'none_supplied', 'bp_b2_c', 'C', 'X']]);
  w('boarding_points.csv', [['boarding_point_id', 'name', 'place', 'bus_number', 'students', 'data_status'],
    ['bp_b1_a', 'A', 'X', 'B1', 1, 'SUPPLIED_NAME'], ['bp_b1_t', 'T', 'X', 'B1', 1, 'TEST_DATA'], ['bp_b2_c', 'C', 'X', 'B2', 2, 'SUPPLIED_NAME']]);
  w('students_roster.csv', [['student_id', 'register_number', 'name', 'department', 'academic_year', 'academic_year_label', 'programme', 'place'],
    ['S1', 'S1', 'Test One', 'CSE', 1, 'I YEAR', 'UG', 'X'], ['S2', 'S2', 'Test Two', 'CSE', 1, 'I YEAR', 'UG', 'X'], ['S3', 'S3', 'Test Three', 'CSE', 1, 'I YEAR', 'UG', 'X'], ['S4', 'S4', 'Test Four', 'CSE', 1, 'I YEAR', 'UG', 'X']]);
  w('student_mappings.csv', [['student_id', 'register_number', 'bus_number', 'bus_registration', 'boarding_point_id', 'proposal_status'],
    ['S1', 'S1', 'B1', 'TN1', 'bp_b1_a', 'PROPOSE'], ['S2', 'S2', 'B1', 'TN1', 'bp_b1_t', 'BLOCKED_TEST_BOARDING_POINT'],
    ['S3', 'S3', 'B2', 'TN2', 'bp_b2_c', 'BLOCKED_OVER_CAPACITY_GROUP'], ['S4', 'S4', 'B2', 'TN2', 'bp_b2_c', 'BLOCKED_OVER_CAPACITY_GROUP']]);
  if (geo) {
    w('geo/boarding_points_geo.csv', [['boarding_point_id', 'latitude', 'longitude', 'geo_lookup_status', 'coordinate_confidence', 'coordinate_source', 'lookup_query', 'lookup_date', 'needs_review'],
      ['bp_b1_a', '9.1', '77.8', 'found', 'high', 'openstreetmap_nominatim', 'q', '2026-11-30', 'false'], ['bp_b1_t', '9.2', '77.8', 'found', 'high', 'openstreetmap_nominatim', 'q', '2026-11-30', 'false'],
      ['bp_b2_c', '', '', 'not_found', 'none', 'openstreetmap_nominatim', 'q', '2026-11-30', 'true']]);
    w('geo/route_stops_derived.csv', [['route_id', 'stop_sequence', 'sequence_source', 'boarding_point_id', 'stop_name', 'place', 'road_km_to_college'],
      ['route_b1', 1, 'derived_road_distance_to_college_farthest_first', 'bp_b1_a', 'A', 'X', 20], ['route_b1', 2, 'derived_road_distance_to_college_farthest_first', 'bp_b1_t', 'T', 'X', 10],
      ['route_b2', '', 'unresolved', 'bp_b2_c', 'C', 'X', '']]);
    fs.writeFileSync(path.join(IN, 'geo', 'route_geometry.json'), JSON.stringify({ route_b1: { routeKm: 20, routeGeometry: [{ lat: 9.1, lng: 77.8 }, { lat: 9.0, lng: 77.9 }] } }));
  }
  return { tmp, IN, state: path.join(tmp, 'state.json'), runs: path.join(tmp, 'runs') };
}
const run = (f, args, extra = {}) => { const r = spawnSync('node', [path.join(__dirname, '..', 'import_college_data.js'), ...args], { env: { ...process.env, IMPORT_IN: f.IN, IMPORT_RUNS: f.runs, IMPORT_FAKE_DB: path.join(__dirname, 'fake_db.js'), IMPORT_FAKE_STATE: f.state, ...extra }, encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr }; };
const db = (f) => JSON.parse(fs.readFileSync(f.state, 'utf8'));

test('dry run writes nothing', () => {
  const f = fixture(); const r = run(f, []);
  assert.equal(r.code, 0); assert.match(r.out, /DRY RUN/);
  assert.ok(!fs.existsSync(f.state));
});
test('write creates INACTIVE records, test point inactive, no active allocations, no overwrite of existing', () => {
  const f = fixture();
  fs.writeFileSync(f.state, JSON.stringify({ 'drivers/bello': { name: 'Bello Kyo', authUid: 'u1' }, 'buses/B1': { busNumber: 'B1', note: 'pre-existing', status: 'active' } }));
  const r = run(f, ['--write']); assert.equal(r.code, 0, r.out); assert.match(r.out, /verified/i);
  const s = db(f);
  assert.equal(s['drivers/bello'].name, 'Bello Kyo');
  assert.equal(s['buses/B1'].note, 'pre-existing'); assert.equal(s['buses/B1'].status, 'active');
  assert.equal(s['buses/B2'].status, 'inactive');
  assert.equal(s['boardingPoints/bp_b1_t'].status, 'inactive'); assert.equal(s['boardingPoints/bp_b1_t'].isTestData, true); assert.equal(s['boardingPoints/bp_b1_t'].latitude, null);
  assert.equal(s['boardingPoints/bp_b1_a'].approvalStatus, 'pending'); assert.equal(s['boardingPoints/bp_b1_a'].collegeConfirmationStatus, 'unconfirmed'); assert.equal(s['boardingPoints/bp_b1_a'].status, 'inactive');
  assert.equal(Object.keys(s).filter((k) => k.startsWith('allocations/')).length, 0);
  assert.equal(s['students/S1'].allocationId, null); assert.equal(s['students/S1'].email, '');
  assert.equal(s['allocationProposals/S1_2026-27'].status, 'proposed'); assert.equal(s['allocationProposals/S3_2026-27'].status, 'blocked');
});
test('failed run resumes, repeats nothing and ends verified', () => {
  const f = fixture();
  let r = run(f, ['--write'], { FAIL_AT_COMMIT: '3' }); assert.notEqual(r.code, 0); assert.match(r.out, /resume/);
  const partial = Object.keys(db(f)).length;
  r = run(f, ['--write']); assert.equal(r.code, 0, r.out); assert.match(r.out, /verified/i);
  const s = db(f); assert.ok(Object.keys(s).length > partial);
  assert.equal(Object.keys(s).filter((k) => k.startsWith('students/')).length, 4);
  r = run(f, ['--write']); assert.equal(r.code, 0, r.out);
  assert.equal(Object.keys(db(f)).filter((k) => k.startsWith('students/')).length, 4);
});
test('changed source file blocks resume', () => {
  const f = fixture(); run(f, ['--write'], { FAIL_AT_COMMIT: '2' });
  fs.appendFileSync(path.join(f.IN, 'buses.csv'), 'B3,B3,TN3,50,m,m,route_b1,north,,\n');
  const r = run(f, ['--write', '--resume', fs.readdirSync(f.runs)[0]]); assert.notEqual(r.code, 0); assert.match(r.out, /changed since/);
});
test('activation needs explicit approval flag and only eligible records activate', () => {
  const f = fixture(); run(f, ['--write']);
  let r = run(f, ['--activate']); assert.notEqual(r.code, 0); assert.match(r.out, /--approve-eligible/);
  r = run(f, ['--activate', '--approve-eligible']); assert.equal(r.code, 0, r.out);
  const s = db(f);
  assert.equal(s['boardingPoints/bp_b1_a'].status, 'active'); assert.equal(s['boardingPoints/bp_b1_a'].approvalStatus, 'approved');
  assert.equal(s['boardingPoints/bp_b1_t'].status, 'inactive');
  assert.equal(s['boardingPoints/bp_b2_c'].status, 'inactive');
  assert.equal(s['routes/route_b2'].status, 'inactive');
  assert.equal(s['buses/B1'].status, 'inactive');
});
test('without geo data nothing is eligible', () => {
  const f = fixture({ geo: false }); run(f, ['--write']); const r = run(f, ['--activate', '--approve-eligible']); assert.equal(r.code, 0, r.out);
  const s = db(f); assert.ok(Object.entries(s).filter(([k]) => k.startsWith('boardingPoints/')).every(([, v]) => v.status === 'inactive'));
});
test('allocations activate only after bus, route and stop are active; over-capacity group is rejected whole', () => {
  const f = fixture(); run(f, ['--write']); run(f, ['--activate', '--approve-eligible']);
  let r = run(f, ['--allocations', 'activate', '--write']); assert.equal(r.code, 0, r.out);
  assert.equal(Object.keys(db(f)).filter((k) => k.startsWith('allocations/')).length, 0, 'bus B1 has no driver so it is inactive');
  const s = db(f); s['drivers/drv_x'] = { name: 'X', assignedBusId: null, permittedRegionIds: ['north'], status: 'active' }; fs.writeFileSync(f.state, JSON.stringify(s));
  fs.writeFileSync(path.join(f.IN, 'bus_driver_assignments_TO_FILL.csv'), csv([['bus_number', 'registration_number', 'bus_region_id', 'driver_name', 'driver_phone', 'permitted_region_ids', 'driver_email_optional', 'driver_id'], ['B1', 'TN1', 'north', 'X', '', 'north', '', 'drv_x']]));
  r = run(f, ['--drivers', '--write']); assert.equal(r.code, 0, r.out); assert.equal(db(f)['buses/B1'].driverId, 'drv_x');
  assert.equal(Object.keys(db(f)).filter((k) => k.startsWith('driverAssignmentHistory/')).length, 1);
  run(f, ['--activate', '--approve-eligible']); assert.equal(db(f)['buses/B1'].status, 'active');
  r = run(f, ['--allocations', 'activate', '--write']); assert.equal(r.code, 0, r.out);
  const al = Object.keys(db(f)).filter((k) => k.startsWith('allocations/'));
  assert.deepEqual(al, ['allocations/S1_2026-27']);
  assert.equal(db(f)['buses/B1'].allocated, 1);
  r = run(f, ['--allocations', 'activate', '--write']); assert.equal(Object.keys(db(f)).filter((k) => k.startsWith('allocations/')).length, 1, 'idempotent');
});
test('driver conflicts are reported, never resolved silently', () => {
  const f = fixture(); run(f, ['--write']);
  fs.writeFileSync(path.join(f.IN, 'bus_driver_assignments_TO_FILL.csv'), csv([['bus_number', 'registration_number', 'bus_region_id', 'driver_name', 'driver_phone', 'permitted_region_ids', 'driver_email_optional'],
    ['B1', 'TN1', 'north', 'Ravi', '9', 'north', ''], ['B2', 'TN2', 'north', 'Ravi', '9', 'north', ''], ['B9', 'TN9', 'north', 'Sam', '1', 'north', ''], ['B2', 'TN2', 'north', 'Lee', '2', 'south', '']]));
  const r = run(f, ['--drivers']); assert.match(r.out, /one active bus per driver/); assert.match(r.out, /bus does not exist/); assert.match(r.out, /listed twice|not permitted/);
  assert.equal(Object.keys(db(f)).filter((k) => k.startsWith('driverAssignmentHistory/')).length, 0);
});
