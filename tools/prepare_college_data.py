#!/usr/bin/env python3
"""Builds import-ready files from the college's buses.csv / students.csv.
Reads data/import and data/source, writes data/import_ready. Nothing is invented:
coordinates, driver identities and stop order are left blank and flagged.
Run: python3 tools/prepare_college_data.py
"""
import csv, json, re, sys, collections
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC, PRIV, OUT = ROOT / 'data' / 'import', ROOT / 'data' / 'private', ROOT / 'data' / 'import_ready'
OUT.mkdir(parents=True, exist_ok=True)
TEST_POINT_IDS = {'bp_20_new_bus_stand', 'bp_22_new_bus_stand', 'bp_8_new_bus_stand'}
YEAR = {'I YEAR': 1, 'II YEAR': 2, 'III YEAR': 3, 'IV YEAR': 4, 'M.E I': 1, 'M.E II': 2, 'PHD': 1}
PROGRAMME = {'M.E I': 'PG', 'M.E II': 'PG', 'PHD': 'PHD'}


def sid(s):
    return re.sub(r'[^A-Za-z0-9_-]', '_', s.strip())


def slug(s):
    return re.sub(r'_+', '_', re.sub(r'[^a-z0-9]+', '_', s.lower())).strip('_')


def read(name):
    base = PRIV if (PRIV / name).exists() else SRC
    with open(base / name, encoding='utf-8-sig', newline='') as f:
        return list(csv.DictReader(f))


def write(name, rows, cols):
    with open(OUT / name, 'w', encoding='utf-8', newline='') as f:
        w = csv.DictWriter(f, fieldnames=cols)
        w.writeheader()
        for r in rows:
            w.writerow({c: r.get(c, '') for c in cols})


buses, students = read('buses.csv'), read('students.csv')
bus_by_no = {b['bus_number'].strip(): b for b in buses}
cap = {n: int(b['seating_capacity']) for n, b in bus_by_no.items()}

# ---- boarding points: one per (bus, place, name) ----
groups = collections.OrderedDict()
for s in students:
    k = (s['bus_number'].strip(), s['place'].strip().upper(), s['boarding_point'].strip().upper())
    groups.setdefault(k, []).append(s)
base = collections.Counter((b, n) for b, p, n in groups)
point_id = {}
for (b, p, n) in groups:
    pid = f'bp_{sid(b).lower()}_{slug(n)}'
    if base[(b, n)] > 1:
        pid += f'_{slug(p)}'
    point_id[(b, p, n)] = pid
assert len(set(point_id.values())) == len(point_id), 'boarding point id collision'

points = []
for (b, p, n), rows in groups.items():
    pid = point_id[(b, p, n)]
    test = pid in TEST_POINT_IDS
    points.append({
        'boarding_point_id': pid, 'name': n, 'place': p, 'bus_number': b,
        'students': len(rows), 'latitude': '', 'longitude': '',
        'import_status': 'imported', 'geo_lookup_status': 'not_run', 'coordinate_confidence': 'none',
        'college_confirmation_status': 'unconfirmed', 'approval_status': 'pending',
        'operational_status': 'inactive',
        'data_status': 'TEST_DATA' if test else 'SUPPLIED_NAME',
    })
write('boarding_points.csv', points, list(points[0]))

# ---- routes: one per bus (stops belong to a single bus), order unconfirmed ----
routes, stops = [], []
for b, bus in bus_by_no.items():
    mine = sorted([pt for pt in points if pt['bus_number'] == b], key=lambda x: (x['place'], x['name']))
    rid = f'route_{sid(b).lower()}'
    corridor = bus['route'].strip()
    routes.append({'route_id': rid, 'route_name': f"{corridor or 'Unassigned'} - Bus {b}",
                   'bus_number': b, 'corridor': corridor, 'stop_count': len(mine),
                   'region_id': slug(corridor), 'region_source': 'derived_from_supplied_route_name' if corridor else 'unresolved',
                   'operational_status': 'inactive'})
    for pt in mine:
        stops.append({'route_id': rid, 'stop_sequence': '', 'sequence_source': 'none_supplied',
                      'boarding_point_id': pt['boarding_point_id'], 'stop_name': pt['name'], 'place': pt['place']})
write('routes.csv', routes, list(routes[0]))
write('route_stops.csv', stops, ['route_id', 'stop_sequence', 'sequence_source', 'boarding_point_id', 'stop_name', 'place'])

# ---- buses ----
out_buses = []
for b, bus in bus_by_no.items():
    out_buses.append({'bus_id': sid(b), 'bus_number': b, 'registration_number': bus['registration_number'].strip(),
                      'capacity': cap[b], 'make': bus['make'].strip(), 'model': bus['model'].strip(),
                      'route_id': f'route_{sid(b).lower()}', 'region_id': slug(bus['route'].strip()),
                      'default_driver_name': bus['driver_name'].strip(),
                      'default_driver_phone': bus['driver_phone'].strip()})
write('buses.csv', out_buses, list(out_buses[0]))
write('bus_driver_assignments_TO_FILL.csv',
      [{'bus_number': b['bus_number'], 'registration_number': b['registration_number'],
        'bus_region_id': b['region_id'], 'driver_name': b['default_driver_name'],
        'driver_phone': b['default_driver_phone'], 'permitted_region_ids': '', 'driver_email_optional': ''} for b in out_buses],
      ['bus_number', 'registration_number', 'bus_region_id', 'driver_name', 'driver_phone', 'permitted_region_ids', 'driver_email_optional'])

# ---- students and mapping: capacity is judged per bus group, never by picking students ----
rostered = collections.Counter(s['bus_number'].strip() for s in students)
over_groups = {b for b, n in rostered.items() if n > cap[b]}
seen = set()
roster, mapping, blocked_cap, blocked_test = [], [], [], []
for s in students:
    roll = s['roll_number'].strip()
    assert roll not in seen, f'duplicate roll {roll}'
    seen.add(roll)
    b = s['bus_number'].strip()
    pid = point_id[(b, s['place'].strip().upper(), s['boarding_point'].strip().upper())]
    label = s['academic_year'].strip()
    roster.append({'student_id': sid(roll), 'register_number': roll, 'name': s['student_name'].strip(),
                   'department': s['department'].strip(), 'academic_year': YEAR[label],
                   'academic_year_label': label, 'programme': PROGRAMME.get(label, 'UG'),
                   'place': s['place'].strip()})
    reasons = []
    if pid in TEST_POINT_IDS:
        reasons.append('BLOCKED_TEST_BOARDING_POINT')
    if b in over_groups:
        reasons.append('BLOCKED_OVER_CAPACITY_GROUP')
    row = {'student_id': sid(roll), 'register_number': roll, 'bus_number': b,
           'bus_registration': s['bus_registration_number'].strip(), 'boarding_point_id': pid,
           'proposal_status': ';'.join(reasons) if reasons else 'PROPOSE'}
    mapping.append(row)
    if 'BLOCKED_OVER_CAPACITY_GROUP' in reasons:
        blocked_cap.append(row)
    if 'BLOCKED_TEST_BOARDING_POINT' in reasons:
        blocked_test.append(row)
write('students_roster.csv', roster, list(roster[0]))
write('student_mappings.csv', mapping, list(mapping[0]))
write('REVIEW_over_capacity_students.csv', blocked_cap, list(mapping[0]))
write('REVIEW_test_boarding_point_students.csv', blocked_test, list(mapping[0]))
write('REPORT_over_capacity_groups.csv',
      [{'bus_number': b, 'registration_number': bus_by_no[b]['registration_number'].strip(), 'capacity': cap[b],
        'rostered_students': rostered[b], 'over_by': rostered[b] - cap[b]} for b in sorted(over_groups)],
      ['bus_number', 'registration_number', 'capacity', 'rostered_students', 'over_by'])

# ---- riders excluded by the college (no roll number) ----
excluded = []
try:
    import openpyxl
    ws = openpyxl.load_workbook(ROOT / 'data' / 'source' / 'validation_report.xlsx', read_only=True)['Excluded_Students']
    rows = [r for r in ws.iter_rows(values_only=True)]
    hdr = [str(h) for h in rows[0]]
    excluded = [dict(zip(hdr, [('' if v is None else str(v)) for v in r])) for r in rows[1:] if any(r)]
    write('REVIEW_excluded_no_roll.csv', excluded, hdr)
except Exception as e:  # report only, never block
    print('excluded sheet not read:', e, file=sys.stderr)
exc_by_bus = collections.Counter(e.get('Bus No', '') for e in excluded)

exc_by_bus = collections.Counter(e.get('Bus No', '') for e in excluded)
summary = {
    'buses': len(out_buses), 'routes': len(routes), 'route_stops': len(stops), 'boarding_points': len(points),
    'test_boarding_points': sorted(TEST_POINT_IDS & {p['boarding_point_id'] for p in points}),
    'stop_sequence_supplied': False,
    'regions_derived_from_route_names': sorted({r['region_id'] for r in routes if r['region_id']}),
    'students': len(roster),
    'proposable': sum(m['proposal_status'] == 'PROPOSE' for m in mapping),
    'blocked_test_boarding_point': len(blocked_test),
    'blocked_over_capacity_group': len(blocked_cap),
    'blocked_both': sum(1 for m in mapping if ';' in m['proposal_status']),
    'over_capacity_groups': {b: {'capacity': cap[b], 'rostered': rostered[b], 'excluded_no_roll': exc_by_bus.get(b, 0)} for b in sorted(over_groups)},
    'excluded_no_roll': len(excluded),
    'buses_without_students': sorted(b for b in bus_by_no if rostered[b] == 0),
    'buses_without_default_driver': sum(1 for b in out_buses if not b['default_driver_name']),
}
(OUT / 'SUMMARY.json').write_text(json.dumps(summary, indent=2), encoding='utf-8')
print(json.dumps(summary, indent=2))
