const { cityById } = require('../lib/routePricing');
const express  = require('express');
const router   = express.Router();
const supabase = require('../lib/supabase');
const { verifyAuth } = require('../middleware/auth');

// The old app sent a placeholder link instead of a file. Refuse it so nothing is marked "uploaded" without a file.
router.post('/verify', verifyAuth, (req, res) => {
  res.status(410).json({ code: 'UPDATE_APP', error: 'Please update ConcordXpress to upload your documents. · Mettez à jour ConcordXpress pour téléverser vos documents.' });
});

// ── Driver documents (real files, private bucket driver-docs) ─────────────────
const multer = require('multer');
const { DOCS, DOC_LABEL, MIN_VEHICLE_YEAR, complianceOf, isEnforced } = require('../lib/driverCompliance');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/heic': 'heic', 'image/webp': 'webp', 'application/pdf': 'pdf' };

// GET /api/driver/documents — status of every requirement
router.get('/documents', verifyAuth, async (req, res) => {
  const [{ data: p }, { data: u }] = await Promise.all([
    supabase.from('driver_profiles').select('*').eq('user_id', req.userId).maybeSingle(),
    supabase.from('users').select('identity_verified').eq('id', req.userId).maybeSingle(),
  ]);
  const c = complianceOf(p, u);
  res.json({
    ok: c.ok, missing: c.missing, enforced: await isEnforced(p), min_vehicle_year: MIN_VEHICLE_YEAR,
    vehicle_year: p?.vehicle_year ?? null, face_scan: !c.missing.includes('face_scan'),
    documents: DOCS.map(d => ({ doc: d, label: DOC_LABEL[d], status: c.docs[d], note: p?.[`${d}_note`] || null,
      expires_at: p?.[`${d}_expires_at`] || null, has_file: !!p?.[`${d}_url`] })),
  });
});

// POST /api/driver/documents/:doc — multipart field "file" (photo or PDF, max 10 MB)
router.post('/documents/:doc', verifyAuth, (req, res, next) => upload.single('file')(req, res, err => {
  if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'File too large (max 10 MB) · Fichier trop volumineux (10 Mo max)' : 'Upload failed' });
  next();
}), async (req, res) => {
  const doc = req.params.doc;
  if (!DOCS.includes(doc)) return res.status(400).json({ error: 'Unknown document' });
  const f = req.file;
  if (!f || !EXT[f.mimetype]) return res.status(400).json({ error: 'Send a photo (JPG, PNG, HEIC) or a PDF · Envoyez une photo ou un PDF' });
  const path = `${req.userId}/${doc}-${Date.now()}.${EXT[f.mimetype]}`;
  const { error: upErr } = await supabase.storage.from('driver-docs').upload(path, f.buffer, { contentType: f.mimetype, upsert: false });
  if (upErr) { console.error('[docs] upload', upErr.message); return res.status(500).json({ error: 'Upload failed' }); }
  const { error } = await supabase.from('driver_profiles').upsert({
    user_id: req.userId, [`${doc}_status`]: 'uploaded', [`${doc}_url`]: path, [`${doc}_note`]: null,
    [`${doc}_reviewed_at`]: null, [`${doc}_expires_at`]: null,
  }, { onConflict: 'user_id' });
  if (error) return res.status(500).json({ error: 'Failed to save document' });
  await supabase.from('driver_doc_reviews').insert({ user_id: req.userId, doc, action: 'uploaded', actor_id: req.userId });
  res.json({ success: true, status: 'uploaded' });
});

// POST /api/driver/vehicle — save vehicle info
router.post('/vehicle', verifyAuth, async (req, res) => {
  const {
    vehicle_make, vehicle_model, vehicle_year, vehicle_color,
    vehicle_plate, vehicle_province, vehicle_seats, vehicle_image_url,
  } = req.body;
  if (vehicle_year != null && vehicle_year !== '' && Number(vehicle_year) < 2015) {
    return res.status(400).json({ code: 'VEHICLE_TOO_OLD', error: 'Vehicles must be 2015 or newer · Le véhicule doit être de 2015 ou plus récent' });
  }
  const { error } = await supabase.from('driver_profiles').upsert({
    user_id: req.userId,
    vehicle_make, vehicle_model, vehicle_year, vehicle_color,
    vehicle_plate, vehicle_province, vehicle_seats, vehicle_image_url,
  }, { onConflict: 'user_id' });
  if (error) return res.status(500).json({ error: 'Failed to save vehicle info' });
  res.json({ success: true });
});

// POST /api/driver/fee — record driver fee payment
router.post('/fee', verifyAuth, async (req, res) => {
  const { payment_intent_id, amount } = req.body;
  try {
    // Check founding member count
    const { data: config } = await supabase
      .from('app_config').select('value').eq('key', 'founding_driver_count').single();
    const count = parseInt(config?.value || '0');
    const isFounder = count < 100;
    const now = new Date();
    const expires = new Date(now);
    expires.setFullYear(expires.getFullYear() + 1);

    const { error } = await supabase.from('driver_profiles').upsert({
      user_id:            req.userId,
      fee_paid:           true,
      fee_paid_at:        now.toISOString(),
      fee_expires_at:     expires.toISOString(),
      fee_amount:         amount,
      is_founding_member: isFounder,
      driver_status:      'pending',
    }, { onConflict: 'user_id' });
    if (error) return res.status(500).json({ error: 'Failed to record fee' });

    // Increment founding count if founder
    if (isFounder) {
      await supabase.from('app_config')
        .update({ value: String(count + 1) })
        .eq('key', 'founding_driver_count');
    }
    res.json({ success: true, is_founding_member: isFounder, founding_count: count + 1 });
  } catch (err) {
    res.status(500).json({ error: 'Failed to process fee' });
  }
});

// GET /api/driver/passenger-count — get current free passenger count
router.get('/passenger-count', async (req, res) => {
  try {
    const { data } = await supabase
      .from('app_config').select('value').eq('key', 'founding_passenger_count').single();
    const count = parseInt(data?.value || '0');
    res.json({ count, is_free: count < 500, spots_left: Math.max(0, 500 - count) });
  } catch { res.json({ count: 0, is_free: true, spots_left: 500 }); }
});

// GET /api/driver/founding-count — get current founding member count
router.get('/founding-count', async (req, res) => {
  const { data } = await supabase
    .from('app_config').select('value').eq('key', 'founding_driver_count').single();
  res.json({ count: parseInt(data?.value || '0'), limit: 100 });
});

router.get('/verification', verifyAuth, async (req, res) => {
  const { data, error } = await supabase.from('driver_profiles').select('*').eq('user_id', req.userId).single();
  if (error) return res.json({ profile: null });
  res.json({ profile: data });
});

router.get('/analytics', verifyAuth, async (req, res) => {
  try {
    const { period = 'week' } = req.query;
    const now = new Date(); const startDate = new Date();
    if (period === 'week')  startDate.setDate(now.getDate() - 7);
    if (period === 'month') startDate.setDate(now.getDate() - 30);
    if (period === 'year')  startDate.setFullYear(now.getFullYear() - 1);

    // Get completed trips driven by this driver in period
    const { data: trips, error: tripsErr } = await supabase
      .from('trips')
      .select('id, departure_at, cash_only, bookings(id, fare_amount, seats, status)')
      .eq('driver_id', req.userId)
      .in('status', ['completed', 'active'])
      .gte('departure_at', startDate.toISOString());
    if (tripsErr) throw tripsErr;

    // Get package earnings for same trips
    const tripIds = (trips || []).map(t => t.id);
    let pkgEarnings = 0;
    if (tripIds.length) {
      const { data: pkgs } = await supabase
        .from('packages')
        .select('price, status')
        .in('trip_id', tripIds)
        .neq('status', 'cancelled');
      pkgEarnings = (pkgs || []).reduce((s, p) => s + parseFloat(p.price || 0) * 0.75, 0);
    }

    // Get all-time trip count
    const { count: allTimeTrips } = await supabase
      .from('trips')
      .select('id', { count: 'exact', head: true })
      .eq('driver_id', req.userId)
      .eq('status', 'completed');

    // Split fares by how they were paid: cash is collected directly by the
    // driver (kept 100%, not cashable); electronic goes through Stripe escrow
    // (driver nets 90%, cashable). Package earnings are electronic.
    let cashGross = 0, electronicGross = 0, passengers = 0, uniqueTrips = 0;
    for (const trip of trips || []) {
      const completedBookings = (trip.bookings || []).filter(b =>
        ['confirmed', 'active', 'completed'].includes(b.status)
      );
      if (completedBookings.length > 0 || true) uniqueTrips++;
      for (const b of completedBookings) {
        const fare = parseFloat(b.fare_amount || 0);
        if (trip.cash_only) cashGross += fare; else electronicGross += fare;
        passengers += b.seats || 1;
      }
    }
    // Driver-facing totals
    const cashEarnings   = +cashGross.toFixed(2);                          // cash in hand, 100%
    const electronicNet  = +(electronicGross * 0.9 + pkgEarnings).toFixed(2); // cashable payout
    const gross = +(cashGross + electronicGross + pkgEarnings).toFixed(2); // total tabulated (legacy)
    const net   = +(gross * 0.9).toFixed(2);                              // legacy field, kept for compat

    // Build daily earnings breakdown
    const dailyMap = {};
    for (const trip of trips || []) {
      const day = trip.departure_at?.slice(0, 10);
      if (!day) continue;
      for (const b of (trip.bookings || []).filter((b) => ['confirmed','active','completed'].includes(b.status))) {
        dailyMap[day] = (dailyMap[day] || 0) + parseFloat(b.fare_amount || 0) * 0.9;
      }
    }
    const daily = Object.entries(dailyMap).map(([date, amount]) => ({ date, amount: +amount.toFixed(2) })).sort((a,b) => a.date.localeCompare(b.date));

    // Get ratings breakdown
    const { data: ratings } = await supabase.from('ratings').select('stars').eq('rated_user_id', req.userId);
    const ratingBreakdown = [5,4,3,2,1].map(s => ({
      stars: s,
      count: (ratings || []).filter((r) => r.stars === s).length,
    }));
    const avgRating = ratings?.length ? (ratings.reduce((s,r) => s+r.stars, 0) / ratings.length).toFixed(1) : '5.0';

    // Get cancellation count
    const { count: cancelCount } = await supabase.from('trips').select('id', { count:'exact', head:true })
      .eq('driver_id', req.userId).eq('status', 'cancelled');

    // Get package stats
    const { data: pkgStats } = await supabase.from('packages')
      .select('status, price').in('trip_id', tripIds.length ? tripIds : ['00000000-0000-0000-0000-000000000000']);
    const pkgDelivered = (pkgStats || []).filter((p) => p.status === 'delivered').length;
    const pkgPending   = (pkgStats || []).filter((p) => p.status === 'in_transit').length;

    // Get pending balance
    const { data: dp } = await supabase.from('driver_profiles').select('pending_balance, total_paid_out').eq('user_id', req.userId).single();

    res.json({
      gross, net,
      cash_earnings: cashEarnings,        // collected in cash, kept 100%, NOT cashable
      electronic_net: electronicNet,      // cashable payout (90% of electronic fares + packages)
      electronic_gross: +electronicGross.toFixed(2),
      trips: uniqueTrips, passengers, pkg_earnings: pkgEarnings,
      all_time_trips: allTimeTrips || 0, daily, rating_breakdown: ratingBreakdown,
      avg_rating: avgRating, cancellation_count: cancelCount || 0,
      pkg_delivered: pkgDelivered, pkg_pending: pkgPending,
      pending_balance: dp?.pending_balance || 0,
      total_paid_out: dp?.total_paid_out || 0,
    });
  } catch (err) {
    console.error('[analytics]', err);
    res.status(500).json({ error: 'Failed to fetch analytics' });
  }
});

// POST /api/driver/location — Update driver location
const { canSeeTripLocation } = require('../lib/tripAccess');

// Route history: keep a point every ~15 s or 40 m (in-memory throttle per trip).
const lastTrail = new Map();
const metres = (a, b) => { const R = 6371000, r = Math.PI / 180; const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };

router.post('/location', verifyAuth, async (req, res) => {
  const { trip_id, lat, lng, heading, speed } = req.body;
  if (!trip_id || !lat || !lng) return res.status(400).json({ error: 'trip_id, lat, lng required' });
  // Only the trip's own driver can move its car on the map.
  const { data: trip } = await supabase.from('trips').select('driver_id').eq('id', trip_id).maybeSingle();
  if (!trip || trip.driver_id !== req.userId) return res.status(403).json({ error: 'Not your trip' });
  const { error } = await supabase.from('driver_locations').upsert(
    { trip_id, driver_id: req.userId, lat, lng, heading, speed, updated_at: new Date().toISOString() },
    { onConflict: 'trip_id,driver_id' }
  );
  if (error) return res.status(500).json({ error: 'Failed to update location' });
  const prev = lastTrail.get(trip_id);
  const here = { lat: Number(lat), lng: Number(lng) };
  if (!prev || Date.now() - prev.at > 15000 || metres(prev, here) > 40) {
    lastTrail.set(trip_id, { ...here, at: Date.now() });
    supabase.from('driver_location_trail').insert({ trip_id, driver_id: req.userId, lat: here.lat, lng: here.lng, speed, heading })
      .then(({ error: e }) => { if (e) console.error('[trail]', e.message); });
    if (lastTrail.size > 2000) lastTrail.clear();
  }
  res.json({ success: true });
});

// GET /api/driver/location/:tripId — Get driver's current location for a trip
router.get('/location/:tripId', verifyAuth, async (req, res) => {
  try {
    if (!(await canSeeTripLocation(req.params.tripId, req.userId))) return res.status(403).json({ error: 'Not your trip' });
    const { data, error } = await supabase
      .from('driver_locations')
      .select('*')
      .eq('trip_id', req.params.tripId)
      .order('updated_at', { ascending: false })
      .limit(1)
      .single();

    if (error) return res.json({ location: null });
    res.json({ location: data });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch location' });
  }
});

// GET /api/driver/traffic-conditions — real traffic data for a route by hour
router.get('/traffic-conditions', verifyAuth, async (req, res) => {
  try {
    const { from_city, to_city } = req.query;
    if (!from_city || !to_city) return res.status(400).json({ error: 'from_city and to_city required' });

    const CITY_COORDS = {
      ottawa:       { lat: 45.4215,  lng: -75.6972 },
      toronto:      { lat: 43.6532,  lng: -79.3832 },
      montreal:     { lat: 45.5017,  lng: -73.5673 },
      kingston:     { lat: 44.2312,  lng: -76.4860 },
      cornwall:     { lat: 45.0182,  lng: -74.7266 },
      peterborough: { lat: 44.3091,  lng: -78.3197 },
      quebec:       { lat: 46.8139,  lng: -71.2080 },
      chicoutimi:   { lat: 48.4279,  lng: -71.0683 },
      fredericton:  { lat: 45.9636,  lng: -66.6431 },
      gatineau:      { lat: 45.4765,  lng: -75.7013 },
      moncton:      { lat: 46.0878,  lng: -64.7782 },
      // France
      paris:        { lat: 48.8566,  lng: 2.3522   },
      lyon:         { lat: 45.7640,  lng: 4.8357   },
      marseille:    { lat: 43.2965,  lng: 5.3698   },
      // Senegal
      dakar:        { lat: 14.7167,  lng: -17.4677 },
      // Cameroon
      douala:       { lat: 4.0511,   lng: 9.7679   },
      yaounde:      { lat: 3.8480,   lng: 11.5021  },
      bafoussam:    { lat: 5.4737,   lng: 10.4176  },
      // Ivory Coast
      abidjan:      { lat: 5.3600,   lng: -4.0083  },
      yamoussoukro: { lat: 6.8276,   lng: -5.2893  },
      gatineau:      { lat: 45.4765,  lng: -75.7013 },
      moncton:      { lat: 46.0878,  lng: -64.7782 },
      fredericton:  { lat: 45.9636,  lng: -66.6431 },
    };

    const from = CITY_COORDS[from_city.toLowerCase()] || cityById(from_city);
    const to   = CITY_COORDS[to_city.toLowerCase()]   || cityById(to_city);
    if (!from || !to) return res.status(400).json({ error: 'Unknown city' });

    const MAPBOX_TOKEN = process.env.MAPBOX_TOKEN;

    // Fetch current route with traffic
    const url = `https://api.mapbox.com/directions/v5/mapbox/driving-traffic/${from.lng},${from.lat};${to.lng},${to.lat}?access_token=${MAPBOX_TOKEN}&annotations=duration,congestion&overview=full&geometries=geojson`;
    const response = await fetch(url);
    const data = await response.json();
    const route = data.routes?.[0];

    if (!route) return res.status(404).json({ error: 'No route found' });

    // Get typical duration (no traffic)
    const typicalUrl = `https://api.mapbox.com/directions/v5/mapbox/driving/${from.lng},${from.lat};${to.lng},${to.lat}?access_token=${MAPBOX_TOKEN}&overview=none`;
    const typicalRes = await fetch(typicalUrl);
    const typicalData = await typicalRes.json();
    const typicalDuration = typicalData.routes?.[0]?.duration || route.duration;

    // Congestion summary from leg annotations
    const congestion = route.legs?.[0]?.annotation?.congestion || [];
    const congestionCounts = { unknown:0, low:0, moderate:0, heavy:0, severe:0 };
    congestion.forEach(c => { if (congestionCounts[c] !== undefined) congestionCounts[c]++; });
    const totalSegments = congestion.length || 1;
    const congestionScore = (
      (congestionCounts.low * 1 + congestionCounts.moderate * 2 +
       congestionCounts.heavy * 3 + congestionCounts.severe * 4) / totalSegments
    ).toFixed(2);

    const delayMins = Math.round((route.duration - typicalDuration) / 60);
    const congestionLevel =
      parseFloat(congestionScore) < 1 ? 'clear' :
      parseFloat(congestionScore) < 2 ? 'light' :
      parseFloat(congestionScore) < 3 ? 'moderate' : 'heavy';

    // Get trip fill rate data for this route from DB
    const { data: routeTrips } = await supabase
      .from('trips')
      .select('departure_at, seats_total, seats_booked, bookings(status)')
      .eq('from_city', from_city.toLowerCase())
      .eq('to_city', to_city.toLowerCase())
      .eq('status', 'completed')
      .gte('departure_at', new Date(Date.now() - 90*24*60*60*1000).toISOString());

    // Fill rate by hour from historical data
    const hourlyFill = new Array(24).fill(null).map(() => ({ trips:0, booked:0, seats:0 }));
    for (const trip of routeTrips || []) {
      const h = new Date(trip.departure_at).getHours();
      const confirmed = (trip.bookings||[]).filter(b => ['confirmed','active','completed'].includes(b.status)).length;
      hourlyFill[h].trips++;
      hourlyFill[h].booked += confirmed;
      hourlyFill[h].seats  += trip.seats_total || 0;
    }

    const hourlyStats = hourlyFill.map((h, hour) => ({
      hour,
      label: hour === 0 ? '12am' : hour < 12 ? `${hour}am` : hour === 12 ? '12pm' : `${hour-12}pm`,
      fill_rate: h.seats > 0 ? Math.round((h.booked/h.seats)*100) : null,
      trip_count: h.trips,
    }));

    // Best times recommendation
    const bestTimes = hourlyStats
      .filter(h => h.trip_count >= 2 && h.fill_rate !== null)
      .sort((a,b) => (b.fill_rate||0) - (a.fill_rate||0))
      .slice(0,3)
      .map(h => h.label);

    res.json({
      route: { from: from_city, to: to_city },
      current_traffic: {
        duration_mins: Math.round(route.duration / 60),
        typical_mins:  Math.round(typicalDuration / 60),
        delay_mins:    Math.max(0, delayMins),
        congestion_level: congestionLevel,
        congestion_score: congestionScore,
        distance_km: Math.round(route.distance / 1000),
      },
      congestion_breakdown: {
        clear:    Math.round((congestionCounts.unknown + congestionCounts.low) / totalSegments * 100),
        moderate: Math.round(congestionCounts.moderate / totalSegments * 100),
        heavy:    Math.round((congestionCounts.heavy + congestionCounts.severe) / totalSegments * 100),
      },
      hourly_fill_rate: hourlyStats,
      best_departure_times: bestTimes,
      historical_trips: (routeTrips||[]).length,
    });
  } catch (err) {
    console.error('[traffic-conditions]', err);
    res.status(500).json({ error: 'Failed to fetch traffic data' });
  }
});

// GET /api/driver/platform-insights — platform-wide traffic analytics
router.get('/platform-insights', verifyAuth, async (req, res) => {
  try {
    // Get all completed trips from last 90 days
    const since = new Date();
    since.setDate(since.getDate() - 90);

    const { data: trips } = await supabase
      .from('trips')
      .select('id, from_city, to_city, departure_at, seats_total, seats_booked, bookings(id, status)')
      .in('status', ['completed', 'active'])
      .gte('departure_at', since.toISOString());

    if (!trips || trips.length === 0) {
      return res.json({
        hourly: [], daily: [], routes: [], fill_rate_by_hour: [],
        best_hours: [], best_days: [], insights: []
      });
    }

    // ── Hourly demand (0–23) ─────────────────────────────────────────────
    const hourlyCount  = new Array(24).fill(0);
    const hourlyBooked = new Array(24).fill(0);
    const hourlySeats  = new Array(24).fill(0);
    const dailyCount   = new Array(7).fill(0);  // 0=Sun
    const dailyBooked  = new Array(7).fill(0);
    const routeMap     = {};

    for (const trip of trips) {
      const dep = new Date(trip.departure_at);
      const hour = dep.getHours();
      const day  = dep.getDay();
      const confirmed = (trip.bookings || []).filter(b =>
        ['confirmed','active','completed'].includes(b.status)
      ).length;

      hourlyCount[hour]++;
      hourlyBooked[hour] += confirmed;
      hourlySeats[hour]  += trip.seats_total || 0;
      dailyCount[day]++;
      dailyBooked[day]   += confirmed;

      // Route popularity
      const routeKey = `${trip.from_city}→${trip.to_city}`;
      if (!routeMap[routeKey]) routeMap[routeKey] = { route: routeKey, from: trip.from_city, to: trip.to_city, trips: 0, booked: 0, seats: 0 };
      routeMap[routeKey].trips++;
      routeMap[routeKey].booked += confirmed;
      routeMap[routeKey].seats  += trip.seats_total || 0;
    }

    // Build hourly data with fill rate
    const hourly = hourlyCount.map((count, h) => ({
      hour: h,
      label: h === 0 ? '12am' : h < 12 ? `${h}am` : h === 12 ? '12pm' : `${h-12}pm`,
      trips: count,
      fill_rate: hourlySeats[h] > 0 ? Math.round((hourlyBooked[h] / hourlySeats[h]) * 100) : 0,
      avg_booked: count > 0 ? +(hourlyBooked[h] / count).toFixed(1) : 0,
    }));

    // Build daily data
    const DAY_NAMES = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
    const daily = dailyCount.map((count, d) => ({
      day: d, label: DAY_NAMES[d], trips: count,
      fill_rate: dailyBooked[d] > 0 && count > 0 ? Math.round((dailyBooked[d] / count) * 10) / 10 : 0,
    }));

    // Top routes by fill rate
    const routes = Object.values(routeMap)
      .map((r) => ({
        ...r,
        fill_rate: r.seats > 0 ? Math.round((r.booked / r.seats) * 100) : 0,
      }))
      .sort((a, b) => b.trips - a.trips)
      .slice(0, 10);

    // Best hours (top 5 by fill rate, min 3 trips)
    const best_hours = [...hourly]
      .filter(h => h.trips >= 3)
      .sort((a, b) => b.fill_rate - a.fill_rate)
      .slice(0, 5)
      .map(h => h.label);

    // Best days
    const best_days = [...daily]
      .filter(d => d.trips >= 3)
      .sort((a, b) => b.fill_rate - a.fill_rate)
      .slice(0, 3)
      .map(d => d.label);

    // Human-readable insights
    const insights = [];
    if (best_hours.length) insights.push(`🕐 Best departure times: ${best_hours.slice(0,3).join(', ')}`);
    if (best_days.length)  insights.push(`📅 Busiest days: ${best_days.join(', ')}`);
    const topRoute = routes[0];
    if (topRoute) insights.push(`🔥 Most popular route: ${topRoute.from} → ${topRoute.to} (${topRoute.fill_rate}% fill rate)`);
    const peakHour = hourly.reduce((a, b) => b.trips > a.trips ? b : a, hourly[0]);
    if (peakHour?.trips > 0) insights.push(`⚡ Peak hour: ${peakHour.label} (${peakHour.trips} trips)`);

    res.json({ hourly, daily, routes, best_hours, best_days, insights, total_trips: trips.length });
  } catch (err) {
    console.error('[platform-insights]', err);
    res.status(500).json({ error: 'Failed to fetch insights' });
  }
});

// GET /api/driver/nearby-places — real places near a city
router.get('/nearby-places', verifyAuth, async (req, res) => {
  try {
    const { city, type = 'lodging' } = req.query;
    if (!city) return res.status(400).json({ error: 'city required' });

    const CITY_COORDS = {
      ottawa:       { lat: 45.4215,  lng: -75.6972 },
      toronto:      { lat: 43.6532,  lng: -79.3832 },
      montreal:     { lat: 45.5017,  lng: -73.5673 },
      kingston:     { lat: 44.2312,  lng: -76.4860 },
      cornwall:     { lat: 45.0182,  lng: -74.7266 },
      peterborough: { lat: 44.3091,  lng: -78.3197 },
      quebec:       { lat: 46.8139,  lng: -71.2080 },
      gatineau:      { lat: 45.4765,  lng: -75.7013 },
      moncton:      { lat: 46.0878,  lng: -64.7782 },
      fredericton:  { lat: 45.9636,  lng: -66.6431 },
      chicoutimi:   { lat: 48.4279,  lng: -71.0683 },
      fredericton:  { lat: 45.9636,  lng: -66.6431 },
      gatineau:      { lat: 45.4765,  lng: -75.7013 },
      moncton:      { lat: 46.0878,  lng: -64.7782 },
      // France
      paris:        { lat: 48.8566,  lng: 2.3522   },
      lyon:         { lat: 45.7640,  lng: 4.8357   },
      marseille:    { lat: 43.2965,  lng: 5.3698   },
      // Senegal
      dakar:        { lat: 14.7167,  lng: -17.4677 },
      // Cameroon
      douala:       { lat: 4.0511,   lng: 9.7679   },
      yaounde:      { lat: 3.8480,   lng: 11.5021  },
      bafoussam:    { lat: 5.4737,   lng: 10.4176  },
      // Ivory Coast
      abidjan:      { lat: 5.3600,   lng: -4.0083  },
      yamoussoukro: { lat: 6.8276,   lng: -5.2893  },
    };

    const coords = CITY_COORDS[city.toLowerCase()] || cityById(city);
    if (!coords) return res.status(400).json({ error: 'Unknown city' });

    const GOOGLE_KEY = process.env.GOOGLE_PLACES_KEY;
    if (!GOOGLE_KEY) return res.status(500).json({ error: 'Places API not configured' });

    const url = `https://maps.googleapis.com/maps/api/place/nearbysearch/json?location=${coords.lat},${coords.lng}&radius=2000&type=${type}&key=${GOOGLE_KEY}`;
    const response = await fetch(url);
    const data = await response.json();

    const places = (data.results || []).slice(0, 8).map(p => ({
      id:         p.place_id,
      name:       p.name,
      address:    p.vicinity,
      rating:     p.rating,
      user_ratings_total: p.user_ratings_total,
      price_level: p.price_level,
      open_now:   p.opening_hours?.open_now,
      photo_ref:  p.photos?.[0]?.photo_reference,
      lat:        p.geometry.location.lat,
      lng:        p.geometry.location.lng,
      types:      p.types,
    }));

    res.json({ places, city, type });
  } catch (err) {
    console.error('[nearby-places]', err);
    res.status(500).json({ error: 'Failed to fetch places' });
  }
});

module.exports = router;

// POST /api/driver/support/ticket
router.post('/support/ticket', verifyAuth, async (req, res) => {
  try {
    const { category, subject, message } = req.body;
    if (!subject || !message) return res.status(400).json({ error: 'Subject and message required' });
    const { data: user } = await supabase.from('users').select('full_name, email, phone').eq('id', req.userId).single();
    await supabase.from('support_tickets').insert({
      user_id: req.userId, category, subject, message,
      user_name: user?.full_name, user_email: user?.email,
    }).select();
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: 'Failed to submit ticket' }); }
});

// POST /api/driver/support/report
router.post('/support/report', verifyAuth, async (req, res) => {
  try {
    const { type, severity, description, trip_id } = req.body;
    if (!description) return res.status(400).json({ error: 'Description required' });
    await supabase.from('problem_reports').insert({
      user_id: req.userId, type, severity, description, trip_id: trip_id || null,
    }).select();
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: 'Failed to submit report' }); }
});
