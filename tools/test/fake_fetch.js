// TEST ONLY: replaces fetch with deterministic fake Nominatim/OSRM answers. Coordinates here are not real data.
const crypto = require('crypto');
const h = (s) => parseInt(crypto.createHash('md5').update(s).digest('hex').slice(0, 8), 16);
const centre = { lat: 9.17, lng: 77.87 };
global.fetch = async (url) => {
  const u = new URL(url), json = (b) => ({ status: 200, json: async () => b });
  if (u.hostname.includes('nominatim')) {
    const q = u.searchParams.get('q'), first = q.split(',')[0];
    if (/NOWHERE/i.test(q)) return json([]);
    if (/^Kovilpatti/i.test(first) || /National Engineering/i.test(q)) return json([{ lat: String(centre.lat), lon: String(centre.lng), name: first, display_name: q }]);
    if (!/Tamil Nadu/.test(q)) return json([]);
    if (/^[A-Z ]+$/.test(first) === false && !q.includes(' Kovilpatti')) { /* place lookup */ }
    const hh = h(first), lat = centre.lat + ((hh % 1000) / 1000 - 0.5) * 0.2, lng = centre.lng + (((hh >> 10) % 1000) / 1000 - 0.5) * 0.2;
    return json([{ lat: String(lat), lon: String(lng), name: first, display_name: q }]);
  }
  const m = u.pathname.match(/driving\/(.+)$/)[1].split(';').map((p) => p.split(',').map(Number));
  let km = 0; for (let i = 1; i < m.length; i++) km += Math.hypot((m[i][0] - m[i - 1][0]) * 108, (m[i][1] - m[i - 1][1]) * 111) * 1.3;
  const geometry = { coordinates: m };
  return json({ code: 'Ok', routes: [{ distance: km * 1000, geometry }], waypoints: m.map(() => ({ distance: 25 })) });
};
