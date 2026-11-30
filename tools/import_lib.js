// Pure planning logic for the staged college import. No Firebase and no file access here.
const { norm } = require('./geo_lib');
const safeId = (s) => String(s).trim().replace(/[^A-Za-z0-9_-]/g, '_');
const PROTECTED_ON_UPDATE = ['allocationId', 'approvedBoardingPointId', 'allocationStatus', 'authUid', 'email', 'mobile', 'registrationStatus', 'approvalStatus', 'status', 'collegeConfirmationStatus', 'availability', 'driverId', 'driverName', 'driverContact', 'allocated', 'createdAt'];
const GOOD_CONFIDENCE = new Set(['high', 'medium']);

// geo: Map(boarding_point_id -> row of boarding_points_geo.csv) (may be empty)
function buildBoardingPoints(points, geo, importId) {
  return points.map((p) => {
    const test = p.data_status === 'TEST_DATA', g = geo.get(p.boarding_point_id);
    const lat = g && g.latitude !== '' ? Number(g.latitude) : null, lng = g && g.longitude !== '' ? Number(g.longitude) : null;
    const has = Number.isFinite(lat) && Number.isFinite(lng);
    const conf = test ? 'none' : g ? g.coordinate_confidence : 'none';
    return {
      id: p.boarding_point_id,
      data: {
        boardingPointId: p.boarding_point_id, name: p.name, place: p.place, district: p.place, address: '', busNumber: p.bus_number,
        latitude: has && !test ? lat : null, longitude: has && !test ? lng : null,
        importStatus: 'imported', geoLookupStatus: test ? 'skipped_test_data' : g ? g.geo_lookup_status : 'not_run',
        coordinateConfidence: conf, coordinateDerived: !!(has && !test), coordinateSource: has && !test ? g.coordinate_source : null,
        coordinateLookupQuery: g ? g.lookup_query || null : null, coordinateLookupDate: g ? g.lookup_date || null : null,
        collegeConfirmationStatus: 'unconfirmed', approvalStatus: 'pending', status: 'inactive',
        isTestData: test, reviewRequired: test || !g || g.needs_review !== 'false', dataStatus: p.data_status,
        source: 'college_allocation_workbook', importId,
      },
    };
  });
}

function pointEligible(bp) {
  const reasons = [];
  if (bp.isTestData) reasons.push('test data');
  if (bp.latitude == null || bp.longitude == null) reasons.push('no coordinate');
  if (!GOOD_CONFIDENCE.has(bp.coordinateConfidence)) reasons.push(`confidence ${bp.coordinateConfidence}`);
  if (['duplicate_coordinate', 'ambiguous', 'implausible', 'place_centroid_only', 'not_found'].includes(bp.geoLookupStatus)) reasons.push(`lookup ${bp.geoLookupStatus}`);
  return reasons;
}

// derivedStops: rows of route_stops_derived.csv (may be empty). Supplied order does not exist; derived order is labelled.
function buildRoutes(routes, stops, derivedStops, geometry, importId, points) {
  const test = new Set((points || []).filter((p) => p.data_status === 'TEST_DATA').map((p) => p.boarding_point_id));
  const live = (s) => !test.has(s.boarding_point_id);
  const derivedBy = {}; for (const s of derivedStops.filter(live)) (derivedBy[s.route_id] ??= []).push(s);
  const supplied = {}; for (const s of stops.filter(live)) (supplied[s.route_id] ??= []).push(s);
  return routes.map((r) => {
    const d = (derivedBy[r.route_id] || []).filter((s) => s.stop_sequence !== '').sort((a, b) => Number(a.stop_sequence) - Number(b.stop_sequence));
    const unresolved = (derivedBy[r.route_id] || []).filter((s) => s.stop_sequence === '');
    const all = supplied[r.route_id] || [];
    const ordered = d.length && !unresolved.length;
    const stopIds = ordered ? d.map((s) => s.boarding_point_id) : all.map((s) => s.boarding_point_id);
    const geom = geometry[r.route_id];
    return {
      id: r.route_id,
      data: {
        routeId: r.route_id, routeName: r.route_name, corridor: r.corridor, busNumber: r.bus_number, stopIds,
        excludedTestStopIds: stops.filter((s) => s.route_id === r.route_id && test.has(s.boarding_point_id)).map((s) => s.boarding_point_id),
        stopSequenceStatus: ordered ? 'derived_road_distance_to_college' : 'unresolved',
        permittedRegionId: r.region_id || null, regionSource: r.region_source, arrivalBy: null,
        routeGeometry: geom ? geom.routeGeometry : [], routeKm: geom ? geom.routeKm : null,
        importStatus: 'imported', status: 'inactive', version: 1, source: 'college_allocation_workbook', importId,
      },
    };
  });
}

function routeEligible(route, pointsById) {
  const r = [];
  if (route.stopSequenceStatus === 'unresolved') r.push('stop sequence unresolved');
  if (!route.permittedRegionId) r.push('region unresolved');
  if (!route.routeGeometry || !route.routeGeometry.length || route.routeKm == null) r.push('no road geometry');
  for (const id of route.stopIds) { const p = pointsById.get(id); if (!p) r.push(`stop ${id} missing`); else if (p.isTestData) r.push(`test stop ${id}`); else if (pointEligible(p).length) r.push(`stop ${id} not eligible`); }
  return r;
}

function buildBuses(buses, perBusRostered, importId) {
  return buses.map((b) => ({
    id: b.bus_id,
    data: {
      busId: b.bus_id, busNumber: b.bus_number, registrationNumber: b.registration_number, capacity: Number(b.capacity), make: b.make, model: b.model,
      permittedRegionId: b.region_id || null, routeId: b.route_id, availability: false, maintenanceStatus: 'ok', status: 'inactive',
      driverId: null, driverName: null, driverContact: null, trackingStatus: 'offline', gpsDeviceId: null, allocated: 0,
      rosteredStudents: perBusRostered[b.bus_number] || 0, importStatus: 'imported', version: 1, source: 'college_allocation_workbook', importId,
    },
  }));
}

function busEligible(bus, route) {
  const r = [];
  if (!bus.driverId) r.push('no default driver');
  if (!bus.permittedRegionId) r.push('region unresolved');
  if (!route || route.status !== 'active') r.push('route not active');
  if (!(bus.capacity >= 1)) r.push('capacity invalid');
  return r;
}

function buildStudents(roster, map, year, importId) {
  const m = new Map(map.map((x) => [x.student_id, x]));
  return roster.map((s) => {
    const x = m.get(s.student_id);
    return {
      id: s.student_id,
      data: {
        studentId: s.student_id, registerNumber: s.register_number, name: s.name, departmentId: s.department, academicYear: Number(s.academic_year),
        academicYearLabel: s.academic_year_label, programme: s.programme, place: s.place, email: '', mobile: '', authUid: null,
        registrationStatus: 'imported', availableBoardingPointIds: [], approvedBoardingPointId: null, allocationId: null, allocationStatus: 'none',
        importBusId: x ? safeId(x.bus_number) : '', importBusNumber: x ? x.bus_number : '', importBoardingPointId: x ? x.boarding_point_id : '',
        importStatus: 'imported', source: 'college_allocation_workbook', importId,
      },
    };
  });
}

function buildProposals(map, year, importId) {
  return map.map((x) => {
    const blocked = x.proposal_status !== 'PROPOSE';
    return {
      id: `${x.student_id}_${year}`,
      data: {
        proposalId: `${x.student_id}_${year}`, studentId: x.student_id, busId: safeId(x.bus_number), routeId: `route_${safeId(x.bus_number).toLowerCase()}`,
        boardingPointId: x.boarding_point_id, academicYear: year, status: blocked ? 'blocked' : 'proposed',
        blockedReasons: blocked ? x.proposal_status.split(';') : [], source: 'college_allocation_workbook', importId,
      },
    };
  });
}

// Capacity is judged per bus. If proposed + already-active seats exceed capacity, NO student of that bus is activated.
function planActivations({ proposals, buses, routes, points, students, activeCounts, existingAllocations }) {
  const out = { activate: [], rejected: [], groups: {} };
  const byBus = {};
  for (const p of proposals) (byBus[p.busId] ??= []).push(p);
  for (const [busId, list] of Object.entries(byBus)) {
    const bus = buses.get(busId), route = bus && routes.get(bus.routeId), eligible = list.filter((p) => p.status === 'proposed');
    const reject = (p, why) => out.rejected.push({ studentId: p.studentId, busId, reason: why });
    for (const p of list.filter((x) => x.status !== 'proposed')) reject(p, p.blockedReasons.join(';') || 'blocked');
    if (!bus) { eligible.forEach((p) => reject(p, 'bus not found')); continue; }
    const busWhy = bus.status === 'active' ? [] : ['bus not active'];
    if (route && route.status !== 'active') busWhy.push('route not active');
    if (!route) busWhy.push('route not found');
    const seats = (activeCounts[busId] || 0) + eligible.length, over = seats > bus.capacity;
    out.groups[busId] = { capacity: bus.capacity, activeAlready: activeCounts[busId] || 0, proposed: eligible.length, over };
    if (over) { eligible.forEach((p) => reject(p, `over capacity group (${seats} seats for ${bus.capacity})`)); continue; }
    for (const p of eligible) {
      const st = students.get(p.studentId), bp = points.get(p.boardingPointId);
      if (busWhy.length) { reject(p, busWhy.join(';')); continue; }
      if (!st) { reject(p, 'student not imported'); continue; }
      if (st.allocationId || existingAllocations.has(`${p.studentId}_${p.academicYear}`)) { reject(p, 'student already has an allocation (never overwritten)'); continue; }
      if (!bp || bp.status !== 'active' || bp.approvalStatus !== 'approved' || bp.isTestData) { reject(p, 'boarding point not active and approved'); continue; }
      if (!route.stopIds.includes(p.boardingPointId)) { reject(p, 'stop is not on the bus route'); continue; }
      out.activate.push(p);
    }
  }
  return out;
}

// Driver assignment checks against what already exists. Returns conflicts instead of choosing.
function validateAssignments(rows, ctx) {
  const conflicts = [], ok = [], seenDriver = new Map(), seenBus = new Map();
  for (const r of rows) {
    const busId = safeId(r.bus_number), bus = ctx.buses.get(busId), key = `${norm(r.driver_name)}|${String(r.driver_phone).replace(/\D/g, '')}`;
    const driverId = r.driver_id || 'drv_' + safeId(r.driver_name).toLowerCase() + (r.driver_phone ? '_' + String(r.driver_phone).replace(/\D/g, '') : '');
    const bad = (why) => conflicts.push({ bus: r.bus_number, driver: r.driver_name, driverId, why });
    if (!r.driver_name) continue;
    if (!bus) { bad('bus does not exist'); continue; }
    if (seenBus.has(busId)) { bad(`bus listed twice in the file (also ${seenBus.get(busId)})`); continue; }
    if (seenDriver.has(key)) { bad(`driver listed for bus ${seenDriver.get(key)} as well - one active bus per driver`); continue; }
    seenBus.set(busId, r.driver_name); seenDriver.set(key, r.bus_number);
    const existing = ctx.drivers.get(driverId);
    if (bus.driverId && bus.driverId === driverId) { conflicts.push({ bus: r.bus_number, driver: r.driver_name, driverId, why: 'already the active driver of this bus (nothing to do)', info: true }); continue; }
    if (bus.driverId && !ctx.updateAssignment) { bad(`bus already has active driver ${bus.driverName || bus.driverId}; use --update-assignment to replace`); continue; }
    if (existing && existing.assignedBusId && existing.assignedBusId !== busId) { bad(`driver already active on bus ${existing.assignedBusId}`); continue; }
    const regions = existing ? existing.permittedRegionIds || [] : String(r.permitted_region_ids || '').split(/[;,]/).map((x) => x.trim()).filter(Boolean);
    const region = bus.permittedRegionId || r.bus_region_id || null;
    if (!region) { bad('bus region unresolved'); continue; }
    if (!regions.includes(region)) { bad(`driver is not permitted in region "${region}" (permitted: ${regions.join(', ') || 'none listed'})`); continue; }
    ok.push({ ...r, busId, driverId, exists: !!existing, regions, replaces: bus.driverId || null });
  }
  return { ok, conflicts };
}
module.exports = { safeId, PROTECTED_ON_UPDATE, buildBoardingPoints, pointEligible, buildRoutes, routeEligible, buildBuses, busEligible, buildStudents, buildProposals, planActivations, validateAssignments };
