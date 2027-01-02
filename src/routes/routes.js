// GET /api/routes/quote?from=ottawa&to=sudbury — the seat-price range, driving distance and time
// the server will accept for a trip on that route (see lib/routePricing.js). Same numbers POST /api/trips enforces.
const express = require('express');
const { routeQuote, cityById } = require('../lib/routePricing');
const supabase = require('../lib/supabase');
const { verifyAuth } = require('../middleware/auth');
const CITIES = require('../data/cities.json');
const router = express.Router();

const placesKey = () => process.env.GOOGLE_PLACES_KEY || process.env.Google_Placs_KEY;
const metres = (a, b) => {
  const r = x => (x * Math.PI) / 180, R = 6371000;
  const d = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(d)));
};
// Mapbox polyline, precision 6 → [{lat,lng}]
function decodePolyline6(str) {
  const pts = []; let i = 0, lat = 0, lng = 0;
  while (i < str.length) {
    for (const k of [0, 1]) {
      let b, shift = 0, result = 0;
      do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      const d = result & 1 ? ~(result >> 1) : result >> 1;
      if (k === 0) lat += d; else lng += d;
    }
    pts.push({ lat: lat / 1e6, lng: lng / 1e6 });
  }
  return pts;
}
// The point halfway along a route by distance, named after the nearest town on our list (within 30 km)
function halfway(poly) {
  const pts = decodePolyline6(poly || '');
  if (pts.length < 2) return null;
  let total = 0; const seg = [];
  for (let i = 1; i < pts.length; i++) { const d = metres(pts[i - 1], pts[i]); seg.push(d); total += d; }
  let acc = 0, at = pts[0];
  for (let i = 0; i < seg.length; i++) { if (acc + seg[i] >= total / 2) { at = pts[i + 1]; break; } acc += seg[i]; }
  let best = null, bd = Infinity;
  for (const c of CITIES) { const d = metres(at, c); if (d < bd) { bd = d; best = c; } }
  return { lat: at.lat, lng: at.lng, near: bd <= 30000 ? { id: best.id, name: best.name, km: Math.round(bd / 1000) } : null };
}

router.get('/quote', async (req, res) => {
  const { from, to } = req.query;
  if (!from || !to || from === to) return res.status(400).json({ error: 'from and to required' });
  if (!cityById(from) || !cityById(to)) return res.status(404).json({ error: 'Unknown city' });
  res.json(await routeQuote(from, to));
});

// GET /api/routes/ways?from=ottawa&to=quebec — the real road routes between two cities (route_catalogue,
// built from Mapbox): distance, drive time and the cities each one passes, in travel order. Fastest first.
router.get('/ways', async (req, res) => {
  const { from, to } = req.query;
  if (!from || !to || from === to) return res.status(400).json({ error: 'from and to required' });
  if (!cityById(from) || !cityById(to)) return res.status(404).json({ error: 'Unknown city' });
  const { data, error } = await supabase.from('route_catalogue').select('from_id, alt, km, minutes, via, polyline6')
    .or(`and(from_id.eq.${from},to_id.eq.${to}),and(from_id.eq.${to},to_id.eq.${from})`);
  if (error) return res.status(500).json({ error: 'Could not load routes' });
  const ways = (data || []).map(r => {
    const via = (r.from_id === from ? r.via : [...(r.via || [])].reverse()) || [];
    return { km: r.km, minutes: r.minutes, via: via.map(id => ({ id, name: cityById(id)?.name || id })), poly: r.polyline6 };
  }).sort((a, b) => a.minutes - b.minutes);
  // Halfway point of the fastest route (for the driver's break suggestions)
  const mid = ways[0] ? halfway(ways[0].poly) : null;
  res.json({ ways: ways.map(({ poly, ...w }) => w), mid });
});

// GET /api/routes/nearby?city=quebec — popular places around a city's drop-off point, from Google Places (New):
// name, type, rating and one photo (Google's own photo URL + author, which must be shown with it).
// Kept in memory for 30 minutes per city so a busy page doesn't call Google on every view.
const NEARBY_TTL = 30 * 60 * 1000;
const nearbyCache = new Map();
router.get('/nearby', async (req, res) => {
  const city = cityById(String(req.query.city || ''));
  if (!city) return res.status(404).json({ error: 'Unknown city' });
  const key = process.env.GOOGLE_PLACES_KEY || process.env.Google_Placs_KEY;
  if (!key) return res.status(503).json({ error: 'Places not configured' });
  const lang = String(req.query.lang || '').startsWith('fr') ? 'fr' : 'en';
  const ck = `${city.id}|${lang}`;
  const hit = nearbyCache.get(ck);
  if (hit && Date.now() - hit.at < NEARBY_TTL) return res.json({ places: hit.places });
  try {
    const r = await fetch('https://places.googleapis.com/v1/places:searchNearby', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key,
        'X-Goog-FieldMask': 'places.id,places.displayName,places.primaryTypeDisplayName,places.rating,places.userRatingCount,places.photos,places.location' },
      body: JSON.stringify({
        includedTypes: ['restaurant', 'cafe', 'hotel', 'museum', 'tourist_attraction', 'shopping_mall'],
        maxResultCount: 10, rankPreference: 'POPULARITY', languageCode: lang,
        locationRestriction: { circle: { center: { latitude: city.lat, longitude: city.lng }, radius: 1500 } },
      }),
    });
    const j = await r.json();
    if (!r.ok) return res.status(502).json({ error: 'Places lookup failed' });
    const places = await Promise.all((j.places || []).map(async p => {
      const ph = p.photos?.[0];
      let photo_url = null;
      if (ph?.name) {
        const m = await fetch(`https://places.googleapis.com/v1/${ph.name}/media?maxWidthPx=400&skipHttpRedirect=true&key=${key}`)
          .then(x => x.json()).catch(() => null);
        photo_url = m?.photoUri || null;
      }
      return { id: p.id, name: p.displayName?.text, type: p.primaryTypeDisplayName?.text || null,
        rating: p.rating || null, ratings: p.userRatingCount || 0, photo_url,
        photo_by: (ph?.authorAttributions || []).map(a => a.displayName).filter(Boolean).join(', ') || null,
        lat: p.location?.latitude, lng: p.location?.longitude };
    }));
    nearbyCache.set(ck, { at: Date.now(), places });
    res.json({ places });
  } catch (e) {
    res.status(502).json({ error: 'Places lookup failed' });
  }
});

// GET /api/routes/place/:id — one Google place for the place sheet: photos (with authors, which must be shown),
// rating, type, price level, Google's summary, address, phone, website, open now and weekly hours.
// Cached 30 minutes per place, like /nearby.
const placeCache = new Map();
const PRICE = { PRICE_LEVEL_INEXPENSIVE: 1, PRICE_LEVEL_MODERATE: 2, PRICE_LEVEL_EXPENSIVE: 3, PRICE_LEVEL_VERY_EXPENSIVE: 4 };
router.get('/place/:id', async (req, res) => {
  const nPhotos = Math.min(4, Math.max(0, parseInt(req.query.photos ?? '4', 10) || 0));
  const id = String(req.params.id || '');
  if (!/^[A-Za-z0-9_-]{10,300}$/.test(id)) return res.status(400).json({ error: 'Bad place id' });
  const key = process.env.GOOGLE_PLACES_KEY || process.env.Google_Placs_KEY;
  if (!key) return res.status(503).json({ error: 'Places not configured' });
  const lang = String(req.query.lang || '').startsWith('fr') ? 'fr' : 'en';
  const ck = `${id}|${lang}|${nPhotos}`;
  const hit = placeCache.get(ck);
  if (hit && Date.now() - hit.at < NEARBY_TTL) return res.json({ place: hit.place });
  try {
    const r = await fetch(`https://places.googleapis.com/v1/places/${id}?languageCode=${lang}`, {
      headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask':
        'id,displayName,primaryTypeDisplayName,rating,userRatingCount,priceLevel,editorialSummary,formattedAddress,shortFormattedAddress,nationalPhoneNumber,internationalPhoneNumber,websiteUri,currentOpeningHours.openNow,regularOpeningHours.weekdayDescriptions,location,photos,googleMapsUri' },
    });
    const p = await r.json();
    if (!r.ok) return res.status(r.status === 404 ? 404 : 502).json({ error: 'Place lookup failed' });
    const photos = (await Promise.all((p.photos || []).slice(0, nPhotos).map(async ph => {
      const m = await fetch(`https://places.googleapis.com/v1/${ph.name}/media?maxWidthPx=700&skipHttpRedirect=true&key=${key}`)
        .then(x => (x.ok ? x.json() : null)).catch(() => null);
      return m?.photoUri ? { url: m.photoUri, by: (ph.authorAttributions || []).map(a => a.displayName).filter(Boolean).join(', ') || null } : null;
    }))).filter(Boolean);
    const place = {
      id: p.id, name: p.displayName?.text, type: p.primaryTypeDisplayName?.text || null,
      rating: p.rating || null, ratings: p.userRatingCount || 0, price_level: PRICE[p.priceLevel] || null,
      summary: p.editorialSummary?.text || null,
      address: p.shortFormattedAddress || p.formattedAddress || null,
      phone: p.nationalPhoneNumber || null, phone_intl: p.internationalPhoneNumber || null,
      website: p.websiteUri || null, maps_url: p.googleMapsUri || null,
      open_now: p.currentOpeningHours?.openNow ?? null, hours: p.regularOpeningHours?.weekdayDescriptions || null,
      lat: p.location?.latitude, lng: p.location?.longitude, photos,
    };
    placeCache.set(ck, { at: Date.now(), place });
    res.json({ place });
  } catch (e) {
    res.status(502).json({ error: 'Place lookup failed' });
  }
});

// ── Driver tools (Google Places, 2027-01-01). Signed-in users only: every call is billed by Google. ──
const PLACE_FIELDS = 'places.id,places.displayName,places.shortFormattedAddress,places.formattedAddress,places.primaryTypeDisplayName,'
  + 'places.rating,places.userRatingCount,places.location,places.photos,places.parkingOptions,places.restroom,places.evChargeOptions,places.fuelOptions';
const shortCache = new Map();
const cached = (k) => { const h = shortCache.get(k); return h && Date.now() - h.at < NEARBY_TTL ? h.v : null; };
const remember = (k, v) => { if (shortCache.size > 2000) shortCache.clear(); shortCache.set(k, { at: Date.now(), v }); };
async function firstPhoto(p, key) {
  const ph = p.photos?.[0];
  if (!ph?.name) return { photo_url: null, photo_by: null };
  const m = await fetch(`https://places.googleapis.com/v1/${ph.name}/media?maxWidthPx=500&skipHttpRedirect=true&key=${key}`)
    .then(x => (x.ok ? x.json() : null)).catch(() => null);
  return { photo_url: m?.photoUri || null,
    photo_by: (ph.authorAttributions || []).map(a => a.displayName).filter(Boolean).join(', ') || null };
}
function shape(p, from) {
  const po = p.parkingOptions || {};
  const parking = po.freeParkingLot || po.freeStreetParking || po.freeGarageParking ? 'free'
    : po.paidParkingLot || po.paidStreetParking || po.paidGarageParking || po.valetParking ? 'paid' : null;
  const ev = p.evChargeOptions ? {
    connectors: p.evChargeOptions.connectorCount || null,
    max_kw: Math.max(0, ...(p.evChargeOptions.connectorAggregation || []).map(c => c.maxChargeRateKw || 0)) || null,
  } : null;
  // 2027-01-02: fuel prices per litre from Google (fuelOptions), where the station reports them
  const fp = {};
  for (const f of p.fuelOptions?.fuelPrices || []) {
    const v = Number(f.price?.units || 0) + Number(f.price?.nanos || 0) / 1e9;
    if (v > 0 && f.price?.currencyCode === 'CAD') fp[f.type] = { v: Math.round(v * 1000) / 1000, at: f.updateTime || null };
  }
  const pick = (t) => fp[t]?.v ?? null;
  const fuel = Object.keys(fp).length ? {
    regular: pick('REGULAR_UNLEADED'), premium: pick('PREMIUM'), diesel: pick('DIESEL'),
    updated_at: Object.values(fp).map(x => x.at).filter(Boolean).sort().pop() || null,
  } : null;
  const lat = p.location?.latitude, lng = p.location?.longitude;
  return { id: p.id, name: p.displayName?.text, address: p.shortFormattedAddress || p.formattedAddress || null,
    type: p.primaryTypeDisplayName?.text || null, rating: p.rating || null, ratings: p.userRatingCount || 0,
    lat, lng, parking, restroom: p.restroom === true, ev, fuel,
    distance_m: from && lat != null ? metres(from, { lat, lng }) : null };
}
const langOf = (q) => (String(q || '').startsWith('fr') ? 'fr' : 'en');
const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };

// GET /api/routes/find?q=VIA Rail&lat=45.42&lng=-75.69 — search a place by name near a city (driver choosing a stop)
router.get('/find', verifyAuth, async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 120);
  const lat = num(req.query.lat), lng = num(req.query.lng);
  if (q.length < 3 || lat == null || lng == null) return res.status(400).json({ error: 'q (3+ letters), lat and lng required' });
  const key = placesKey(); if (!key) return res.status(503).json({ error: 'Places not configured' });
  const lang = langOf(req.query.lang);
  const ck = `find|${q.toLowerCase()}|${lat.toFixed(2)}|${lng.toFixed(2)}|${lang}`;
  const hit = cached(ck); if (hit) return res.json({ places: hit });
  try {
    const r = await fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': PLACE_FIELDS },
      body: JSON.stringify({ textQuery: q, maxResultCount: 5, languageCode: lang,
        locationBias: { circle: { center: { latitude: lat, longitude: lng }, radius: 25000 } } }),
    });
    const j = await r.json();
    if (!r.ok) return res.status(502).json({ error: 'Places lookup failed' });
    const places = await Promise.all((j.places || []).map(async p => ({ ...shape(p, { lat, lng }), ...(await firstPhoto(p, key)) })));
    remember(ck, places);
    res.json({ places });
  } catch { res.status(502).json({ error: 'Places lookup failed' }); }
});

// GET /api/routes/around?lat&lng&kind=gas|coffee|ev|restroom|parking|food — closest first (driver's break / drop-off)
const KINDS = {
  gas: ['gas_station'], coffee: ['coffee_shop', 'cafe'], ev: ['electric_vehicle_charging_station'],
  restroom: ['gas_station', 'coffee_shop', 'fast_food_restaurant', 'public_bathroom'],
  parking: ['parking'], food: ['restaurant', 'fast_food_restaurant'],
};
router.get('/around', verifyAuth, async (req, res) => {
  const kind = String(req.query.kind || '');
  const lat = num(req.query.lat), lng = num(req.query.lng);
  if (!KINDS[kind] || lat == null || lng == null) return res.status(400).json({ error: 'kind, lat and lng required' });
  const radius = Math.min(10000, Math.max(200, parseInt(req.query.radius || '3000', 10) || 3000));
  const key = placesKey(); if (!key) return res.status(503).json({ error: 'Places not configured' });
  const lang = langOf(req.query.lang);
  const ck = `around|${kind}|${lat.toFixed(3)}|${lng.toFixed(3)}|${radius}|${lang}`;
  const hit = cached(ck); if (hit) return res.json({ places: hit });
  try {
    const r = await fetch('https://places.googleapis.com/v1/places:searchNearby', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': PLACE_FIELDS },
      body: JSON.stringify({ includedTypes: KINDS[kind], maxResultCount: kind === 'restroom' ? 15 : 8, rankPreference: 'DISTANCE', languageCode: lang,
        locationRestriction: { circle: { center: { latitude: lat, longitude: lng }, radius } } }),
    });
    const j = await r.json();
    if (!r.ok) return res.status(502).json({ error: 'Places lookup failed' });
    let list = (j.places || []).map(p => ({ p, s: shape(p, { lat, lng }) }));
    if (kind === 'restroom') list = list.filter(x => x.s.restroom || (x.p.primaryTypeDisplayName?.text || '').match(/toilet|bathroom|restroom/i));
    const places = await Promise.all(list.slice(0, 6).map(async x => ({ ...x.s, ...(await firstPhoto(x.p, key)) })));
    remember(ck, places);
    res.json({ places });
  } catch { res.status(502).json({ error: 'Places lookup failed' }); }
});

module.exports = router;
