const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

test('geocode and roads stages run end to end against fake services', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-'));
  const IN = path.join(tmp, 'in'); fs.mkdirSync(IN);
  fs.writeFileSync(path.join(IN, 'boarding_points.csv'), [
    'boarding_point_id,name,place,bus_number,data_status',
    'bp_1_a,SPIC NAGAR,KOVILPATTI,1,SUPPLIED_NAME',
    'bp_1_b,GANDHI MAIDAN,KOVILPATTI,1,SUPPLIED_NAME',
    'bp_2_t,NEW BUS STAND,KOVILPATTI,2,TEST_DATA',
    'bp_2_n,NOWHERE STOP,KOVILPATTI,2,SUPPLIED_NAME',
  ].join('\n'));
  fs.writeFileSync(path.join(IN, 'routes.csv'), 'route_id,route_name,bus_number,corridor,stop_count,region_id,region_source,operational_status\nroute_1,R1,1,A,2,a,derived,inactive\nroute_2,R2,2,A,2,a,derived,inactive\n');
  fs.writeFileSync(path.join(IN, 'route_stops.csv'), 'route_id,stop_sequence,sequence_source,boarding_point_id,stop_name,place\nroute_1,,none_supplied,bp_1_a,SPIC NAGAR,KOVILPATTI\nroute_1,,none_supplied,bp_1_b,GANDHI MAIDAN,KOVILPATTI\nroute_2,,none_supplied,bp_2_t,NEW BUS STAND,KOVILPATTI\nroute_2,,none_supplied,bp_2_n,NOWHERE STOP,KOVILPATTI\n');
  const env = { ...process.env, GEO_IN: IN, GEO_OUT: path.join(tmp, 'out'), GEO_CACHE: path.join(tmp, 'cache'), GEO_NO_DELAY: '1' };
  const run = (c) => execFileSync('node', ['-r', path.join(__dirname, 'fake_fetch.js'), path.join(__dirname, '..', 'geocode_boarding_points.js'), c], { env }).toString();
  run('geocode'); run('roads');
  const geo = fs.readFileSync(path.join(tmp, 'out', 'boarding_points_geo.csv'), 'utf8').split('\n');
  const row = (id) => geo.find((l) => l.startsWith(id));
  assert.match(row('bp_2_t'), /skipped_test_data/);
  assert.match(row('bp_2_t'), /true/);
  assert.match(row('bp_2_n'), /not_found/);
  const val = fs.readFileSync(path.join(tmp, 'out', 'route_validation.csv'), 'utf8');
  assert.match(val, /route_2.*false/);
  const stops = fs.readFileSync(path.join(tmp, 'out', 'route_stops_derived.csv'), 'utf8');
  assert.match(stops, /unresolved/);
  assert.ok(fs.existsSync(path.join(tmp, 'out', 'route_geometry.json')));
});
