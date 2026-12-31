// GET /api/routes/quote?from=ottawa&to=sudbury — the seat-price range, driving distance and time
// the server will accept for a trip on that route (see lib/routePricing.js). Same numbers POST /api/trips enforces.
const express = require('express');
const { routeQuote, cityById } = require('../lib/routePricing');
const supabase = require('../lib/supabase');
const router = express.Router();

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
  const { data, error } = await supabase.from('route_catalogue').select('from_id, alt, km, minutes, via')
    .or(`and(from_id.eq.${from},to_id.eq.${to}),and(from_id.eq.${to},to_id.eq.${from})`);
  if (error) return res.status(500).json({ error: 'Could not load routes' });
  const ways = (data || []).map(r => {
    const via = (r.from_id === from ? r.via : [...(r.via || [])].reverse()) || [];
    return { km: r.km, minutes: r.minutes, via: via.map(id => ({ id, name: cityById(id)?.name || id })) };
  }).sort((a, b) => a.minutes - b.minutes);
  res.json({ ways });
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
  const id = String(req.params.id || '');
  if (!/^[A-Za-z0-9_-]{10,300}$/.test(id)) return res.status(400).json({ error: 'Bad place id' });
  const key = process.env.GOOGLE_PLACES_KEY || process.env.Google_Placs_KEY;
  if (!key) return res.status(503).json({ error: 'Places not configured' });
  const lang = String(req.query.lang || '').startsWith('fr') ? 'fr' : 'en';
  const ck = `${id}|${lang}`;
  const hit = placeCache.get(ck);
  if (hit && Date.now() - hit.at < NEARBY_TTL) return res.json({ place: hit.place });
  try {
    const r = await fetch(`https://places.googleapis.com/v1/places/${id}?languageCode=${lang}`, {
      headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask':
        'id,displayName,primaryTypeDisplayName,rating,userRatingCount,priceLevel,editorialSummary,formattedAddress,shortFormattedAddress,nationalPhoneNumber,internationalPhoneNumber,websiteUri,currentOpeningHours.openNow,regularOpeningHours.weekdayDescriptions,location,photos,googleMapsUri' },
    });
    const p = await r.json();
    if (!r.ok) return res.status(r.status === 404 ? 404 : 502).json({ error: 'Place lookup failed' });
    const photos = (await Promise.all((p.photos || []).slice(0, 4).map(async ph => {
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

module.exports = router;
