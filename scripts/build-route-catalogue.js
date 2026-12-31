// Builds public.route_catalogue: for every served city pair ≤ MAX_KM apart (straight line),
// up to 3 Mapbox driving alternatives and the served cities each one passes, in order.
// Phase 2 samples the routes of the priced pairs (ROUTE_PRICES) and reverse-geocodes
// towns we don't serve yet into public.route_unserved_towns.
// Resumable: pairs already in the table are skipped. Needs MAPBOX_TOKEN + Supabase env:
//   railway run node scripts/build-route-catalogue.js [--phase2-only]
const supabase = require('../src/lib/supabase');
const { CITIES, ROUTE_PRICES } = require('../src/lib/routePricing');

const MAX_KM = 1000, NEAR_KM = 4, TOWN_SAMPLE_KM = 30, SERVED_RADIUS_KM = 10;
const TOKEN = process.env.MAPBOX_TOKEN;
if (!TOKEN) { console.error('MAPBOX_TOKEN missing'); process.exit(1); }

const sleep = ms => new Promise(r => setTimeout(r, ms));
const rad = x => x * Math.PI / 180;
function hav(a, b) {
  const d = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(d));
}
function decode(str, precision = 6) {
  let i = 0, lat = 0, lng = 0; const out = [], f = 10 ** precision;
  while (i < str.length) {
    for (const k of [0, 1]) {
      let shift = 0, result = 0, b;
      do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      const d = (result & 1) ? ~(result >> 1) : (result >> 1);
      if (k === 0) lat += d; else lng += d;
    }
    out.push({ lat: lat / f, lng: lng / f });
  }
  return out;
}

function encode(points, precision = 6) {
  const f = 10 ** precision; let plat = 0, plng = 0, out = '';
  const enc = v => { v = v < 0 ? ~(v << 1) : (v << 1); let s = ''; while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); };
  for (const p of points) { const la = Math.round(p.lat * f), ln = Math.round(p.lng * f); out += enc(la - plat) + enc(ln - plng); plat = la; plng = ln; }
  return out;
}
// Keep one point every ~2 km (plus the last) so a route stores in ~2 KB instead of ~40 KB.
function thin(points, km = 2) {
  const out = [points[0]]; let acc = 0;
  for (let i = 1; i < points.length; i++) { acc += hav(points[i - 1], points[i]); if (acc >= km) { out.push(points[i]); acc = 0; } }
  if (out[out.length - 1] !== points[points.length - 1]) out.push(points[points.length - 1]);
  return out;
}

let calls = 0;
async function getJSON(url) {
  for (let attempt = 0; attempt < 4; attempt++) {
    calls++;
    const r = await fetch(url, { signal: AbortSignal.timeout(15000) }).catch(() => null);
    if (r && r.status === 429) { await sleep(5000 * (attempt + 1)); continue; }
    if (r && r.ok) return r.json();
    await sleep(1500);
  }
  return null;
}

// Served cities passed by a route, ordered by position along it (endpoints excluded).
function viaCities(points, from, to) {
  const hits = [];
  for (const c of CITIES) {
    if (c.id === from.id || c.id === to.id) continue;
    if (c.lat < Math.min(from.lat, to.lat) - 3 || c.lat > Math.max(from.lat, to.lat) + 3) continue;
    let best = Infinity, idx = -1;
    for (let i = 0; i < points.length; i += 2) {
      const d = hav(c, points[i]); if (d < best) { best = d; idx = i; }
    }
    if (best <= NEAR_KM) hits.push({ id: c.id, idx });
  }
  return hits.sort((a, b) => a.idx - b.idx).map(h => h.id);
}

async function phase1() {
  const { data: done } = await supabase.from('route_catalogue').select('from_id,to_id');
  const doneSet = new Set((done || []).map(r => `${r.from_id}|${r.to_id}`));
  const pairs = [];
  for (let i = 0; i < CITIES.length; i++) for (let j = i + 1; j < CITIES.length; j++) {
    const a = CITIES[i], b = CITIES[j];
    if (hav(a, b) <= MAX_KM && !doneSet.has(`${a.id}|${b.id}`)) pairs.push([a, b]);
  }
  console.log(`phase 1: ${pairs.length} pairs to fetch`);
  let n = 0, noRoute = 0;
  for (const [a, b] of pairs) {
    const url = `https://api.mapbox.com/directions/v5/mapbox/driving/${a.lng},${a.lat};${b.lng},${b.lat}` +
      `?alternatives=true&overview=full&geometries=polyline6&access_token=${TOKEN}`;
    const j = await getJSON(url);
    const routes = j?.routes || [];
    if (!routes.length) noRoute++;
    const rows = routes.slice(0, 3).map((r, alt) => {
      const pts = decode(r.geometry);
      return { from_id: a.id, to_id: b.id, alt, km: Math.round(r.distance / 1000), minutes: Math.round(r.duration / 60),
        via: viaCities(pts, a, b), polyline6: encode(thin(pts)) };
    });
    if (rows.length) {
      const { error } = await supabase.from('route_catalogue').upsert(rows);
      if (error) console.error('upsert', a.id, b.id, error.message);
    }
    if (++n % 200 === 0) console.log(`  ${n}/${pairs.length} pairs · ${calls} calls · ${noRoute} without a road route`);
    await sleep(220); // stays well under Mapbox's 300 requests/minute
  }
  console.log(`phase 1 done: ${n} pairs, ${noRoute} without a road route`);
}

async function phase2() {
  // Keys are "<from>-<to>" and city ids can contain hyphens (trois-rivieres), so match against known ids
  const ids = new Set(CITIES.map(c => c.id));
  const seen = new Set(), keys = [];
  for (const k of Object.keys(ROUTE_PRICES)) {
    const parts = k.split('-');
    for (let i = 1; i < parts.length; i++) {
      const a = parts.slice(0, i).join('-'), b = parts.slice(i).join('-');
      if (!ids.has(a) || !ids.has(b)) continue;
      const pk = [a, b].sort().join('|');
      if (!seen.has(pk)) { seen.add(pk); keys.push([a, b]); }
      break;
    }
  }
  console.log(`phase 2: ${keys.length} priced pairs`);
  const towns = new Map();
  let sampled = 0;
  for (const [x, y] of keys) {
    // Phase 1 stores each pair once, in CITIES order: look it up both ways
    const { data: rows } = await supabase.from('route_catalogue').select('from_id,to_id,alt,polyline6')
      .or(`and(from_id.eq.${x},to_id.eq.${y}),and(from_id.eq.${y},to_id.eq.${x})`);
    const [f, t] = [x, y];
    for (const row of rows || []) {
      const pts = decode(row.polyline6 || '');
      let acc = 0, last = pts[0];
      for (const p of pts) {
        acc += hav(last, p); last = p;
        if (acc < TOWN_SAMPLE_KM) continue;
        acc = 0;
        if (CITIES.some(c => hav(c, p) <= SERVED_RADIUS_KM)) continue;
        const j = await getJSON(`https://api.mapbox.com/geocoding/v5/mapbox.places/${p.lng},${p.lat}.json?types=place&limit=1&access_token=${TOKEN}`);
        sampled++;
        const feat = j?.features?.[0]; if (!feat) continue;
        const [lng, lat] = feat.center;
        if (hav({ lat, lng }, p) > 12) continue; // the town itself must be on the road
        const prov = (feat.context || []).find(c => String(c.id).startsWith('region'))?.short_code?.split('-')[1] || '';
        const key = `${feat.text}|${prov}`;
        const cur = towns.get(key) || { name: feat.text, province: prov, lat, lng, routes: new Set() };
        cur.routes.add(`${f}-${t}`); towns.set(key, cur);
        await sleep(120);
      }
    }
  }
  const rows = [...towns.values()].map(t => ({ name: t.name, province: t.province, lat: t.lat, lng: t.lng,
    route_count: t.routes.size, sample_routes: [...t.routes].slice(0, 8) }));
  if (rows.length) {
    const { error } = await supabase.from('route_unserved_towns').upsert(rows);
    if (error) console.error('towns upsert', error.message);
  }
  console.log(`phase 2 done: ${sampled} samples, ${rows.length} unserved towns`);
}

(async () => {
  if (!process.argv.includes('--phase2-only')) await phase1();
  await phase2();
  console.log(`total Mapbox calls: ${calls}`);
})().catch(e => { console.error(e); process.exit(1); });
