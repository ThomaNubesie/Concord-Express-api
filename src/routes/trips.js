require('dotenv').config();
const express    = require('express');
const router     = express.Router();
const supabase   = require('../lib/supabase');
const { verifyAuth, optionalAuth } = require('../middleware/auth');
const { Notif, sendNotification } = require('../lib/notifications');
const { formatTimeInZone } = require('../lib/timezone');

// Route price bounds — synced with constants/cities.ts ROUTES array
const { routeQuote, cityById } = require('../lib/routePricing');
const { complianceOf, isEnforced, MIN_VEHICLE_YEAR } = require('../lib/driverCompliance');
const { refundCharged } = require('../lib/refunds');


function getTripAvailability(trip) {
  const minsUntil = (new Date(trip.departure_at) - Date.now()) / 60000;
  const seatsLeft = trip.seats_total - trip.seats_booked;
  if (minsUntil < 10)  return 'closed';
  if (minsUntil < 15)  return 'last_chance';
  if (minsUntil < 30)  return 'closing_soon';
  if (seatsLeft === 1) return 'one_left';
  return 'open';
}

function getComfortScore(trip) {
  let score = trip.driver?.rating_as_driver || 3.0;
  if (trip.pref_ac)          score += 0.2;
  if (trip.pref_music)       score += 0.1;
  if (!trip.pref_smoking)    score += 0.2;
  if (!trip.pref_no_eating)  score += 0.1;
  if (trip.pref_luggage === 'all' || trip.pref_luggage === 'large') score += 0.2;
  if (trip.driver?.total_trips_driver > 100) score += 0.3;
  if (trip.driver?.total_trips_driver > 300) score += 0.2;
  return score;
}

// Who is asking about this trip/booking? (Audit 2026-12-30: several trip actions had no ownership check.)
async function roleOn(tripId, bookingId, userId) {
  const { data: t } = await supabase.from('trips').select('driver_id').eq('id', tripId).maybeSingle();
  let b = null;
  if (bookingId) ({ data: b } = await supabase.from('bookings').select('passenger_id, trip_id').eq('id', bookingId).maybeSingle());
  return {
    exists: !!t && (!bookingId || (!!b && b.trip_id === tripId)),
    isDriver: !!t && t.driver_id === userId,
    isPassenger: !!b && b.trip_id === tripId && b.passenger_id === userId,
  };
}

// UTC instant of local midnight for YYYY-MM-DD in a time zone.
function zonedDayStart(ymd, tz) {
  const [y, m, d] = ymd.split('-').map(Number);
  if (!y || !m || !d) return new Date(ymd);
  const guess = Date.UTC(y, m - 1, d);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(guess)).map(p => [p.type, p.value]));
  const asLocal = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
  return new Date(guess - (asLocal - guess));
}

// GET /api/trips - Search with priority sorting
router.get('/', async (req, res) => {
  try {
    const {
      from_city, to_city, date,
      seats   = 1,
      priority = 'time',  // time | price | comfort
      page    = 1,
      limit   = 50,
    } = req.query;

    if (!from_city || !to_city) {
      return res.status(400).json({ error: 'from_city and to_city are required' });
    }

    // Build base query
    let query = supabase
      .from('trips')
      .select(`
        *,
        driver:users!trips_driver_id_fkey(
          id, full_name, avatar_url, email,
          rating_as_driver, total_trips_driver,
          is_verified,
          driver_profile:driver_profiles(
            vehicle_make, vehicle_model, vehicle_year, vehicle_color, vehicle_image_url, vehicle_seats
          )
        ),
        pickup_stops(*),
        dropoff_stops(*),
        bookings(
          status,
          passenger:users!bookings_passenger_id_fkey(id, full_name, avatar_url)
        )
      `)
      .eq('from_city', from_city.toLowerCase())
      .eq('to_city', to_city.toLowerCase())
      .eq('status', 'upcoming')
      .gte('departure_at', new Date(Date.now() + 10 * 60000).toISOString())
      .gte('seats_total', 1) // fetch all, filter by availability below
      .in('bookings.status', ['confirmed', 'active', 'pending'])  // only live bookings in the payload (perf audit)
      .limit(300);

    // Date filter
    if (date) {
      // The day in the departure city's time zone, not UTC (audit 2026-12-30: trips after 7 pm Eastern fell
      // onto the next day). date = YYYY-MM-DD (a full ISO time also works: its first 10 chars are used).
      const tz = cityById(from_city.toLowerCase())?.tz || 'America/Toronto';
      const start = zonedDayStart(String(date).slice(0, 10), tz);
      const end = new Date(start.getTime() + 24 * 3600 * 1000 - 1);
      query = query
        .gte('departure_at', start.toISOString())
        .lte('departure_at', end.toISOString());
    } else {
      // Default: next 30 days
      const future = new Date();
      future.setDate(future.getDate() + 30);
      query = query.lte('departure_at', future.toISOString());
    }

    // Base sort by departure time always
    query = query.order('departure_at', { ascending: true });

    const { data: trips, error } = await query;
    if (error) throw error;

    // Filter trips with available seats
    let filtered = trips || [];
    const seatsNeeded = parseInt(seats) || 1;
    filtered = filtered.filter(t => {
      const avail = t.seats_total - t.seats_booked;
      // Always show full trips (greyed out) and trips with enough seats
      return avail === 0 || avail >= seatsNeeded;
    });

    // Apply priority sorting
    // Always boost real driver trips to top within same hour.
    // Seeded drivers use @concordxpress.ca emails — treat those as fake (real
    // drivers, incl. phone-only signups without an email, count as real).
    const isFakeDriver = (t) => /@concordxpress\.ca$/i.test(t.driver?.email || '');
    const isRealDriver = (t) => !isFakeDriver(t);
    if (priority === 'price') {
      filtered.sort((a, b) => {
        if (isRealDriver(a) !== isRealDriver(b)) return isRealDriver(a) ? -1 : 1;
        return a.price_per_seat - b.price_per_seat;
      });
    } else if (priority === 'comfort') {
      filtered.sort((a, b) => {
        if (isRealDriver(a) !== isRealDriver(b)) return isRealDriver(a) ? -1 : 1;
        return getComfortScore(b) - getComfortScore(a);
      });
    } else {
      // time priority — real drivers first within same hour bucket
      filtered.sort((a, b) => {
        const aReal = isRealDriver(a);
        const bReal = isRealDriver(b);
        if (aReal !== bReal) return aReal ? -1 : 1;
        return new Date(a.departure_at).getTime() - new Date(b.departure_at).getTime();
      });
    }

    // Paginate
    const start = (parseInt(page) - 1) * parseInt(limit);
    const paginated = filtered.slice(start, start + parseInt(limit));
    // The driver's email was only needed to spot seeded drivers — never send it.
    paginated.forEach(t => { if (t.driver) delete t.driver.email; });
    // Search is public: show only initials + photo of booked passengers, never names or ids (security audit 2026-12-30).
    const initials = (n) => String(n || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase() + '.').join(' ');
    paginated.forEach(t => (t.bookings || []).forEach(b => {
      if (b.passenger) b.passenger = { full_name: initials(b.passenger.full_name), avatar_url: b.passenger.avatar_url || null };
    }));

    // Add metadata
    const withMeta = paginated.map(trip => ({
      ...trip,
      seats_available: trip.seats_total - trip.seats_booked,
      availability:    getTripAvailability(trip),
      comfort_score:   getComfortScore(trip),
      is_fake: isFakeDriver(trip), // true for seeded @concordxpress.ca drivers
      avatar_url: trip.driver?.avatar_url || null, // app shows initials (the old SVG fallback can't render in RN and was malformed)
    }));

    // Smart suggestions based on priority
    const suggestions = buildSuggestions(filtered, priority, from_city, to_city);

    res.json({
      trips:       withMeta,
      total:       filtered.length,
      page:        parseInt(page),
      priority,
      suggestions,
    });
  } catch (err) {
    console.error('[Trips] search error:', err);
    res.status(500).json({ error: 'Failed to search trips' });
  }
});

function buildSuggestions(trips, priority, fromCity, toCity) {
  const suggestions = [];
  if (!trips.length) return suggestions;

  if (priority === 'time') {
    // Find cheapest trip and suggest it
    const cheapest = [...trips].sort((a, b) => a.price_per_seat - b.price_per_seat)[0];
    const earliest = trips[0];
    if (cheapest.id !== earliest.id) {
      suggestions.push({
        type: 'price_tip',
        text: 'Leaving ' + getTimeDiff(earliest.departure_at, cheapest.departure_at) + ' later saves you C$' + (cheapest.price_per_seat - earliest.price_per_seat).toFixed(0),
        trip_id: cheapest.id,
      });
    }
  }

  if (priority === 'price') {
    // Find most comfortable and suggest it
    const comfort = [...trips].sort((a, b) => getComfortScore(b) - getComfortScore(a))[0];
    const cheapest = trips[0];
    if (comfort.id !== cheapest.id) {
      const diff = comfort.price_per_seat - cheapest.price_per_seat;
      suggestions.push({
        type: 'comfort_tip',
        text: 'C$' + diff.toFixed(0) + ' more gets you a top-rated driver (' + (comfort.driver?.rating_as_driver || 4.5).toFixed(1) + ' stars)',
        trip_id: comfort.id,
      });
    }
  }

  if (priority === 'comfort') {
    const topComfort = trips[0];
    if (topComfort) {
      suggestions.push({
        type: 'comfort_leader',
        text: (topComfort.driver?.full_name || 'Top driver') + ' is the highest rated on this route with ' + (topComfort.driver?.total_trips_driver || 0) + ' completed trips',
        trip_id: topComfort.id,
      });
    }
  }

  // Always add seat urgency if applicable
  const oneSeatLeft = trips.find(t => (t.seats_total - t.seats_booked) === 1);
  if (oneSeatLeft) {
    suggestions.push({
      type: 'urgency',
      text: 'One seat left on the ' + new Date(oneSeatLeft.departure_at).toLocaleTimeString('en-CA', { timeZone: 'America/Toronto', hour: '2-digit', minute: '2-digit', hour12: true }) + ' departure',
      trip_id: oneSeatLeft.id,
    });
  }

  return suggestions;
}

function getTimeDiff(date1, date2) {
  const diff = Math.abs(new Date(date2) - new Date(date1)) / 60000;
  if (diff < 60) return Math.round(diff) + ' minutes';
  return Math.round(diff / 60) + ' hours';
}

// GET /api/trips/driver/mine
router.get('/driver/mine', verifyAuth, async (req, res) => {
  try {
    const { status, page = 1, limit = 20 } = req.query;
    console.log('[driver/mine] userId:', req.userId, 'status:', status);
    let query = supabase
      .from('trips')
      .select(`*, pickup_stops(*), dropoff_stops(*), break_stops(*), packages(id, package_type, size, sender_name, sender_phone, recipient_name, recipient_phone, pickup_area, delivery_area, status, price, is_fragile, notes), bookings(
        id, status, approval_status, seats, fare_amount,
        passenger:users!bookings_passenger_id_fkey(id, full_name, avatar_url, rating_as_passenger),
        pickup_stop:pickup_stops(area),
        dropoff_stop:dropoff_stops(area)
      )`)
      .eq('driver_id', req.userId)
      .order('departure_at', { ascending: false })
      .range((page - 1) * limit, page * limit - 1);
    if (status) query = query.eq('status', status);
    const { data: trips, error } = await query;
    if (error) throw error;
    console.log('[driver/mine] found trips:', trips?.length, 'for userId:', req.userId);
    res.json({ trips });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch trips' });
  }
});

// GET /api/trips/:id — public, but only the trip's driver sees booking ids and package contacts;
// a signed-in passenger also sees their own booking in full (security audit 2026-12-30).
router.get('/:id', optionalAuth, async (req, res) => {
  try {
    const { data: trip, error } = await supabase
      .from('trips')
      .select(`*, driver:users!trips_driver_id_fkey(
        id, full_name, avatar_url, rating_as_driver, total_trips_driver, is_verified,
        driver_profile:driver_profiles(vehicle_make, vehicle_model, vehicle_year, vehicle_color, vehicle_image_url, vehicle_seats)
      ), pickup_stops(*), dropoff_stops(*), break_stops(*),
      packages(id, package_type, size, sender_name, sender_phone, recipient_name, recipient_phone, pickup_area, delivery_area, status, price, is_fragile, notes),
      bookings(
        id, status, seats, fare_amount, approval_status, pickup_stop_id, dropoff_stop_id, checked_in_at, checkin_extended_mins,
        passenger:users!bookings_passenger_id_fkey(id, full_name, avatar_url, rating_as_passenger),
        pickup_stop:pickup_stops(area),
        dropoff_stop:dropoff_stops(area)
      )`)
      .eq('id', req.params.id)
      .single();
    if (error || !trip) return res.status(404).json({ error: 'Trip not found' });
    const availability = getTripAvailability(trip);
    if (req.userId !== trip.driver_id) {
      trip.packages = (trip.packages || []).map(p => ({ id: p.id, package_type: p.package_type, size: p.size, status: p.status, is_fragile: p.is_fragile }));
      trip.bookings = (trip.bookings || []).map(b => b.passenger?.id === req.userId ? b : {
        status: b.status, seats: b.seats, approval_status: b.approval_status,
        pickup_stop_id: b.pickup_stop_id, dropoff_stop_id: b.dropoff_stop_id,
        passenger: b.passenger, pickup_stop: b.pickup_stop, dropoff_stop: b.dropoff_stop,
      });
    }
    res.json({ trip: { ...trip, availability } });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch trip' });
  }
});

// GET /api/trips/:id/contacts — phone numbers of trip counterparts.
// Privacy-gated: only returns numbers once the driver has started the trip
// (trip.status === 'active'), and only to participants of that trip.
// Driver → active passengers' numbers; passenger → the driver's number.
router.get('/:id/contacts', verifyAuth, async (req, res) => {
  try {
    const { data: trip, error } = await supabase
      .from('trips')
      .select(`id, driver_id, status,
        driver:users!trips_driver_id_fkey(id, full_name, phone),
        bookings(id, status, passenger:users!bookings_passenger_id_fkey(id, full_name, phone))`)
      .eq('id', req.params.id)
      .single();
    if (error || !trip) return res.status(404).json({ error: 'Trip not found' });

    const isDriver = trip.driver_id === req.userId;
    const activeBookings = (trip.bookings || []).filter(b => ['confirmed', 'active'].includes(b.status));
    const isPassenger = activeBookings.some(b => b.passenger?.id === req.userId);
    if (!isDriver && !isPassenger) return res.status(403).json({ error: 'Not a trip participant' });

    // Calling is only enabled once the trip is underway.
    if (trip.status !== 'active') {
      return res.json({ started: false, role: isDriver ? 'driver' : 'passenger', contacts: [] });
    }

    let contacts = [];
    if (isDriver) {
      contacts = activeBookings
        .map(b => b.passenger)
        .filter(p => p && p.phone)
        .map(p => ({ id: p.id, full_name: p.full_name, phone: p.phone, role: 'passenger' }));
    } else if (trip.driver?.phone) {
      contacts = [{ id: trip.driver.id, full_name: trip.driver.full_name, phone: trip.driver.phone, role: 'driver' }];
    }

    res.json({ started: true, role: isDriver ? 'driver' : 'passenger', contacts });
  } catch (err) {
    console.error('[trips] contacts error:', err.message);
    res.status(500).json({ error: 'Failed to fetch contacts' });
  }
});

// Card / Interac / Cash accepted on a trip. cash_only is kept for older app versions
// (true only when cash is the sole method).
function tripPayFields(methods, cashOnlyLegacy) {
  let m = Array.isArray(methods) ? methods.filter(x => ['card', 'interac', 'cash'].includes(x)) : null;
  if (!m || !m.length) m = cashOnlyLegacy ? ['cash'] : ['card'];
  return {
    accepts_card:    m.includes('card'),
    accepts_interac: m.includes('interac'),
    accepts_cash:    m.includes('cash'),
    cash_only:       m.length === 1 && m[0] === 'cash',
  };
}

// POST /api/trips
const { subscriptionOf } = require('../lib/driverSubscription');
const verGte = (v, min) => { const a = String(v || '0').split('.').map(Number), b = min.split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0); } return true; };
async function mustHaveSubscription(req) {
  if (verGte(req.headers['x-app-version'], '1.1.0')) return true;
  const { data } = await supabase.from('app_config').select('value').eq('key', 'driver_subscription_enforce_all').maybeSingle();
  return data?.value === 'true';
}

router.post('/', verifyAuth, async (req, res) => {
  try {
    const { from_city, to_city, departure_at, seats_total, price_per_seat,
            pickup_stops, dropoff_stops, preferences = {}, notes, accepts_packages, package_types, max_package_kg,
            booking_type = 'direct',
    cashOnly = false, payment_methods,
            is_transit = false, is_recurring = false, recurring_days,
            // Per-trip vehicle snapshot — the car the driver chose for THIS trip.
            // Falls back to the driver's profile vehicle when omitted.
            vehicle_make, vehicle_model, vehicle_year, vehicle_color,
            vehicle_plate, vehicle_province, vehicle_seats } = req.body;

    if (!from_city || !to_city || !departure_at || !seats_total || !price_per_seat) {
      return res.status(400).json({ error: 'Missing required trip fields' });
    }

    // Yearly driver subscription required to post (Thomas, 2026-12-30). Enforced for app 1.1.0+;
    // set app_config driver_subscription_enforce_all = 'true' to include older builds.
    if (await mustHaveSubscription(req)) {
      const sub = await subscriptionOf(req.userId);
      if (!sub.active) {
        return res.status(402).json({ code: 'SUBSCRIPTION_REQUIRED', expires_at: sub.expires_at,
          error: 'Your driver subscription is not active. Renew it to post trips. · Votre abonnement conducteur n’est pas actif. Renouvelez-le pour publier des trajets.' });
      }
    }

    // Driver requirements (Thomas, 2026-12-30): face scan, 2015+ vehicle, licence, registration, insurance,
    // safety certificate, vulnerable sector check — new drivers now, existing drivers from driver_docs_deadline.
    if (vehicle_year != null && vehicle_year !== '' && Number(vehicle_year) < MIN_VEHICLE_YEAR) {
      return res.status(400).json({ code: 'VEHICLE_TOO_OLD', error: 'Vehicles must be 2015 or newer · Le véhicule doit être de 2015 ou plus récent' });
    }
    let profileCarImage = null; // the driver's approved car photo
    {
      const [{ data: dp }, { data: du }] = await Promise.all([
        supabase.from('driver_profiles').select('*').eq('user_id', req.userId).maybeSingle(),
        supabase.from('users').select('identity_verified').eq('id', req.userId).maybeSingle(),
      ]);
      // Only the approved photo is shown, and only for the car on the driver's profile (same plate or no plate given).
      const samePlate = !vehicle_plate || String(vehicle_plate).replace(/\s/g, '').toLowerCase() === String(dp?.vehicle_plate || '').replace(/\s/g, '').toLowerCase();
      if (dp?.car_photo_status === 'approved' && samePlate) profileCarImage = dp.vehicle_image_url || null;
      if (await isEnforced(dp)) {
        const c = complianceOf(dp, du);
        if (!c.ok) return res.status(403).json({ code: 'DRIVER_DOCS_REQUIRED', missing: c.missing,
          error: 'Finish your driver documents before posting a trip. · Complétez vos documents de conducteur avant de publier un trajet.' });
      }
    }

    const bounds = await routeQuote(from_city, to_city);
    if (price_per_seat < bounds.floor || price_per_seat > bounds.ceiling) {
      return res.status(400).json({
        error: 'Price must be between $' + bounds.floor + ' and $' + bounds.ceiling + ' for this route · Le prix doit être entre ' + bounds.floor + ' $ et ' + bounds.ceiling + ' $ pour ce trajet',
      });
    }

    // Check max 20 trips per day (dev)
    const dayStart = new Date(departure_at); dayStart.setHours(0,0,0,0);
    const dayEnd   = new Date(departure_at); dayEnd.setHours(23,59,59,999);
    const { count } = await supabase.from('trips').select('*', { count: 'exact', head: true })
      .eq('driver_id', req.userId)
      .gte('departure_at', dayStart.toISOString())
      .lte('departure_at', dayEnd.toISOString())
      .in('status', ['upcoming', 'active']);
    if (count >= 20) return res.status(400).json({ error: 'You already have 20 trips on this day' });

    const { data: trip, error: tripError } = await supabase.from('trips').insert({
      driver_id: req.userId, from_city: from_city.toLowerCase(), to_city: to_city.toLowerCase(),
      departure_at, seats_total, price_per_seat,
      price_floor: bounds.floor, price_ceiling: bounds.ceiling,
      notes, booking_type, is_transit, is_recurring, recurring_days,
      accepts_packages: accepts_packages ?? false,
      package_types:    package_types    ?? [],
      max_package_kg:   max_package_kg   ?? 10,
      status:           'upcoming',
      pref_ac:          preferences.ac           ?? true,
      pref_music:       preferences.music        ?? true,
      pref_pets:        preferences.pets         ?? false,
      pref_smoking:     preferences.smoking      ?? false,
      pref_no_eating:   preferences.noEating     ?? false,
      pref_no_drinks:   preferences.noDrinks     ?? false,
      pref_shoes_on:    preferences.shoesOn      ?? false,
      pref_quiet_ride:  preferences.quietRide    ?? false,
      pref_brief_calls: preferences.briefCalls   ?? false,
      pref_temperature: preferences.temperature  ?? 'any',
      pref_extra_stops: preferences.extraStops   ?? 'none',
      pref_children:    preferences.children     ?? 'welcome',
      pref_wait_mins:   [3, 5, 10].includes(preferences.waitMins) ? preferences.waitMins : 3,
      ...tripPayFields(payment_methods, cashOnly),
      pref_luggage:     Array.isArray(preferences.luggage) ? preferences.luggage : (preferences.luggage ? [preferences.luggage] : ['all']),
      vehicle_make:      vehicle_make      ?? null,
      vehicle_model:     vehicle_model     ?? null,
      vehicle_year:      vehicle_year      ?? null,
      vehicle_color:     vehicle_color     ?? null,
      vehicle_plate:     vehicle_plate     ?? null,
      vehicle_province:  vehicle_province  ?? null,
      vehicle_seats:     vehicle_seats     ?? null,
      vehicle_image_url: profileCarImage, // never the app's stock picture
    }).select().single();
    if (tripError) throw tripError;

    if (pickup_stops?.length) {
      await supabase.from('pickup_stops').insert(
        pickup_stops.map((s, i) => ({
          trip_id: trip.id, area: s.area, lat: s.lat, lng: s.lng,
          is_custom: s.isCustom ?? s.is_custom ?? false, custom_addr: s.customAddr,
          departs_at: s.time, stop_order: i,
          meeting_point: s.meeting_point ?? s.meetingPoint ?? null, building: s.building ?? null,
          place_id: s.place_id ?? s.placeId ?? null,
        }))
      );
    }

    if (dropoff_stops?.length) {
      await supabase.from('dropoff_stops').insert(
        dropoff_stops.map((s, i) => ({
          trip_id: trip.id, area: s.area, lat: s.lat, lng: s.lng,
          is_custom: s.isCustom ?? s.is_custom ?? false, custom_addr: s.customAddr,
          stop_order: i,
          meeting_point: s.meeting_point ?? s.meetingPoint ?? null, building: s.building ?? null,
          place_id: s.place_id ?? s.placeId ?? null,
        }))
      );
    }

    const { data: fullTrip } = await supabase.from('trips')
      .select('*, pickup_stops(*), dropoff_stops(*)')
      .eq('id', trip.id).single();

    res.status(201).json({ trip: fullTrip });
  } catch (err) {
    console.error('[Trips] create error:', err);
    res.status(500).json({ error: 'Failed to create trip' });
  }
});

// PATCH /api/trips/:id
router.patch('/:id', verifyAuth, async (req, res) => {
  try {
    const { data: trip, error: fetchError } = await supabase.from('trips')
      .select('*, bookings(id, status, passenger_id)')
      .eq('id', req.params.id).eq('driver_id', req.userId).single();
    if (fetchError || !trip) return res.status(404).json({ error: 'Trip not found' });
    const hasBookings  = trip.bookings?.some(b => ['confirmed','active'].includes(b.status));
    const minsUntilDep = (new Date(trip.departure_at) - Date.now()) / 60000;
    const lockState    = minsUntilDep < 0 ? 'active' : minsUntilDep < 60 ? 'locked' : hasBookings ? 'partial' : 'unlocked';
    if (lockState === 'locked' || lockState === 'active') {
      return res.status(400).json({ error: 'Trip is locked and cannot be edited' });
    }
    const allowedFields = lockState === 'unlocked'
      ? ['seats_total','price_per_seat','departure_at','notes','booking_closes_at',
         'pref_ac','pref_music','pref_pets','pref_smoking','pref_no_eating',
         'pref_no_drinks','pref_shoes_on','pref_quiet_ride','pref_brief_calls',
         'pref_temperature','pref_extra_stops','pref_children','pref_wait_mins','pref_luggage',
         'vehicle_make','vehicle_model','vehicle_year','vehicle_color',
         'vehicle_plate','vehicle_province','vehicle_seats']
      : ['notes','pref_ac','pref_music','pref_pets','pref_smoking','pref_no_eating',
         'pref_no_drinks','pref_shoes_on','pref_quiet_ride','pref_brief_calls',
         'pref_temperature','pref_extra_stops','pref_children','pref_wait_mins','pref_luggage'];
    const updates = {};
    for (const field of allowedFields) {
      if (req.body[field] !== undefined) updates[field] = req.body[field];
    }
    // Same rules as posting (audit 2026-12-30: edits skipped the price range and 2015+ car rule)
    if (updates.price_per_seat !== undefined) {
      const bounds = await routeQuote(trip.from_city, trip.to_city);
      const p = Number(updates.price_per_seat);
      if (!Number.isFinite(p) || p < bounds.floor || p > bounds.ceiling) {
        return res.status(400).json({ error: `Price must be between $${bounds.floor} and $${bounds.ceiling} for this route · Le prix doit être entre ${bounds.floor} $ et ${bounds.ceiling} $ pour ce trajet` });
      }
    }
    if (updates.vehicle_year != null && updates.vehicle_year !== '' && Number(updates.vehicle_year) < MIN_VEHICLE_YEAR) {
      return res.status(400).json({ code: 'VEHICLE_TOO_OLD', error: 'Vehicles must be 2015 or newer · Le véhicule doit être de 2015 ou plus récent' });
    }
    if (updates.seats_total !== undefined && (!Number.isInteger(Number(updates.seats_total)) || Number(updates.seats_total) < 1 || Number(updates.seats_total) > 8)) {
      return res.status(400).json({ error: 'Seats must be 1 to 8' });
    }
    // Payment types can change only while nobody has booked (lockState 'unlocked').
    if (lockState === 'unlocked' && Array.isArray(req.body.payment_methods)) {
      Object.assign(updates, tripPayFields(req.body.payment_methods, false));
    }
    const { data: updated, error } = await supabase.from('trips')
      .update(updates).eq('id', req.params.id).select().single();
    if (error) throw error;

    // Update pickup stops if provided and trip is unlocked
    if (lockState === 'unlocked' && req.body.pickup_stops?.length) {
      await supabase.from('pickup_stops').delete().eq('trip_id', req.params.id);
      await supabase.from('pickup_stops').insert(
        req.body.pickup_stops.map((s, i) => ({
          trip_id:    req.params.id,
          area:       s.area,
          lat:        s.lat || 45.4215,
          lng:        s.lng || -75.6972,
          departs_at: s.time || s.departs_at || req.body.departure_at,
          stop_order: i,
          meeting_point: s.meeting_point ?? s.meetingPoint ?? null, building: s.building ?? null,
          place_id: s.place_id ?? s.placeId ?? null,
        }))
      );
    }

    // Update dropoff stops if provided and trip is unlocked
    if (lockState === 'unlocked' && req.body.dropoff_stops?.length) {
      await supabase.from('dropoff_stops').delete().eq('trip_id', req.params.id);
      await supabase.from('dropoff_stops').insert(
        req.body.dropoff_stops.map((s, i) => ({
          trip_id:    req.params.id,
          area:       s.area,
          lat:        s.lat || 45.4215,
          lng:        s.lng || -75.6972,
          stop_order: i,
          meeting_point: s.meeting_point ?? s.meetingPoint ?? null, building: s.building ?? null,
          place_id: s.place_id ?? s.placeId ?? null,
        }))
      );
    }

    const { data: fullTrip } = await supabase.from('trips')
      .select('*, pickup_stops(*), dropoff_stops(*)')
      .eq('id', req.params.id).single();

    res.json({ trip: fullTrip || updated });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update trip' });
  }
});

// DELETE /api/trips/:id
router.delete('/:id', verifyAuth, async (req, res) => {
  try {
    const { data: trip } = await supabase.from('trips')
      .select('*, bookings(id, status, passenger_id, stripe_payment_intent_id, total_amount)')
      .eq('id', req.params.id).eq('driver_id', req.userId).single();
    if (!trip) return res.status(404).json({ error: 'Trip not found' });
    if (trip.status !== 'upcoming') return res.status(400).json({ error: 'Only upcoming trips can be cancelled' });  // not active ones (audit 2026-12-30)
    const activeBookings = trip.bookings?.filter(b => ['confirmed','active','pending'].includes(b.status)  /* pending requests were charged too */) ?? [];
    for (const booking of activeBookings) {
      // Really refund the passenger (audit 2026-12-30: this only wrote refund_amount, no money moved).
      let refunded = 0;
      try { refunded = await refundCharged(booking.stripe_payment_intent_id, null); } catch (e) { console.error('[trip cancel] refund', e.message); }
      await supabase.from('bookings').update({
        status: 'cancelled', cancelled_at: new Date().toISOString(),
        cancel_by: 'driver', refund_amount: refunded, refund_pct: 100,
      }).eq('id', booking.id);
      sendNotification({ userId: booking.passenger_id, category: 'cancel', icon: '❌', isUrgent: true,
        title: 'Trip cancelled · Trajet annulé',
        body: refunded > 0 ? `The driver cancelled. C$${refunded.toFixed(2)} is refunded to your card. · Le conducteur a annulé. ${refunded.toFixed(2)} $ remboursés sur votre carte.`
                           : 'The driver cancelled this trip. · Le conducteur a annulé ce trajet.',
        relatedId: req.params.id }).catch(() => {});
    }
    await supabase.from('trips').update({ status: 'cancelled' }).eq('id', req.params.id);
    res.json({ success: true, refunds_issued: activeBookings.length });
  } catch (err) {
    res.status(500).json({ error: 'Failed to cancel trip' });
  }
});

// PATCH /api/trips/:id/stops/:stopId/complete
router.patch('/:id/stops/:stopId/complete', verifyAuth, async (req, res) => {
  try {
    if (!(await roleOn(req.params.id, null, req.userId)).isDriver) return res.status(403).json({ error: 'Not your trip' });
    const { data: stop, error } = await supabase.from('pickup_stops')
      .update({ is_done: true, done_at: new Date().toISOString() })
      .eq('id', req.params.stopId).eq('trip_id', req.params.id).select().single();
    if (error) throw error;
    res.json({ stop });
  } catch (err) {
    res.status(500).json({ error: 'Failed to mark stop complete' });
  }
});


// POST /api/trips/:id/arrive — driver says they reached the destination (audit 2026-12-30: the app called this
// route but it never existed, so nothing was recorded and passengers got no notice).
router.post('/:id/arrive', verifyAuth, async (req, res) => {
  try {
    const { data: trip } = await supabase.from('trips')
      .select('id, driver_id, status, to_city, arrival_at, bookings(passenger_id, status)')
      .eq('id', req.params.id).single();
    if (!trip) return res.status(404).json({ error: 'Trip not found' });
    if (trip.driver_id !== req.userId) return res.status(403).json({ error: 'Not your trip' });
    if (trip.arrival_at) return res.json({ success: true, arrival_at: trip.arrival_at });
    const now = new Date().toISOString();
    const { error } = await supabase.from('trips').update({ arrival_at: now }).eq('id', trip.id);
    if (error) throw error;
    const city = trip.to_city ? trip.to_city.charAt(0).toUpperCase() + trip.to_city.slice(1) : '';
    await Promise.all((trip.bookings || []).filter(b => b.status === 'active' || b.status === 'confirmed').map(b =>
      sendNotification({ userId: b.passenger_id, category: 'trips', icon: '📍',
        title: `Arrived in ${city} · Arrivé à ${city}`,
        body: 'Your driver says you have arrived. Thanks for riding with ConcordXpress! · Votre conducteur indique que vous êtes arrivé. Merci d’avoir voyagé avec ConcordXpress!',
        relatedId: trip.id }).catch(() => {})));
    res.json({ success: true, arrival_at: now });
  } catch (err) {
    console.error('[arrive]', err.message);
    res.status(500).json({ error: 'Failed to record arrival' });
  }
});

// POST /api/trips/:id/start — Driver starts the trip
router.post('/:id/start', verifyAuth, async (req, res) => {
  try {
    const { data: trip, error } = await supabase
      .from('trips').select('driver_id, status, departure_at').eq('id', req.params.id).single();
    if (error || !trip) return res.status(404).json({ error: 'Trip not found' });
    if (trip.driver_id !== req.userId) return res.status(403).json({ error: 'Not your trip' });
    if (trip.status !== 'upcoming') return res.status(400).json({ error: 'Trip cannot be started' });

    // Hard cutoff: trip can no longer be started 5 min past departure (after grace).
    // Past this point the scheduler will mark the trip cancelled with a strike.
    const minsLate = (Date.now() - new Date(trip.departure_at).getTime()) / 60000;
    if (minsLate > 5) {
      return res.status(400).json({ error: 'Trip can no longer be started — grace period has passed.' });
    }

    await supabase.from('trips').update({ status: 'active' }).eq('id', req.params.id);
    await supabase.from('bookings').update({ status: 'active' })
      .eq('trip_id', req.params.id).in('status', ['confirmed']);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to start trip' });
  }
});

// GET /api/trips/:id/alternatives — find trips matching a stranded passenger's
// route and time window. Used after the original trip is no-show cancelled.
router.get('/:id/alternatives', verifyAuth, async (req, res) => {
  try {
    const { data: orig } = await supabase
      .from('trips')
      .select('from_city, to_city, departure_at, driver_id')
      .eq('id', req.params.id)
      .single();
    if (!orig) return res.status(404).json({ error: 'Trip not found' });

    // ±6h window around the original departure (configurable)
    const dep = new Date(orig.departure_at);
    const start = new Date(dep.getTime() - 6 * 60 * 60000);
    const end   = new Date(dep.getTime() + 6 * 60 * 60000);
    const now   = new Date();

    const { data: alternatives } = await supabase
      .from('trips')
      .select(`
        id, from_city, to_city, departure_at, price_per_seat, seats_total, seats_booked,
        driver:users!trips_driver_id_fkey(id, full_name, avatar_url, rating_as_driver),
        pickup_stops(area)
      `)
      .eq('from_city', orig.from_city)
      .eq('to_city', orig.to_city)
      .eq('status', 'upcoming')
      .neq('id', req.params.id)
      .neq('driver_id', orig.driver_id)
      .gte('departure_at', new Date(Math.max(start.getTime(), now.getTime())).toISOString())
      .lte('departure_at', end.toISOString())
      .order('departure_at', { ascending: true })
      .limit(10);

    // Only those with seats remaining
    const available = (alternatives || []).filter(t =>
      (t.seats_total || 0) - (t.seats_booked || 0) > 0
    );

    res.json({ alternatives: available });
  } catch (err) {
    console.error('[alternatives]', err);
    res.status(500).json({ error: 'Failed to fetch alternatives' });
  }
});

// POST /api/trips/:id/schedule-rating-reminders (internal — called after complete)
async function scheduleRatingReminders(tripId, supabase, sendNotification) {
  const delays = [0, 5 * 3600000, 10 * 3600000]; // 0h, 5h, 10h
  const messages = [
    'How was your trip? Rate your driver now.',
    'Still time to rate your driver — your feedback helps the community.',
    'Last chance to rate your driver before the window closes.',
  ];
  // Get all completed bookings for this trip
  const { data: bookings } = await supabase
    .from('bookings')
    .select('id, passenger_id, rated_at')
    .eq('trip_id', tripId)
    .eq('status', 'completed');

  for (let i = 0; i < delays.length; i++) {
    setTimeout(async () => {
      for (const b of (bookings || [])) {
        // Recheck if still unrated
        const { data: fresh } = await supabase.from('bookings').select('rated_at').eq('id', b.id).single();
        if (fresh?.rated_at) continue;
        await sendNotification({
          userId:    b.passenger_id,
          category:  'trips',
          icon:      '⭐',
          isUrgent:  false,
          title:     'Rate your driver',
          body:      messages[i],
          relatedId: tripId,
        });
        // Update notified count
        await supabase.from('bookings').update({
          rating_notified_count: (i + 1)
        }).eq('id', b.id);
      }
    }, delays[i]);
  }
}

// POST /api/trips/:id/complete — Driver completes the trip + captures payments
router.post('/:id/complete', verifyAuth, async (req, res) => {
  try {
    const { data: trip, error } = await supabase
      .from('trips').select('driver_id, status, departure_at').eq('id', req.params.id).single();
    if (error || !trip) return res.status(404).json({ error: 'Trip not found' });
    if (trip.driver_id !== req.userId) return res.status(403).json({ error: 'Not your trip' });
    // Only a trip that has started (or whose departure time has passed) can be completed (security audit 2026-12-30).
    if (trip.status === 'completed') return res.json({ success: true, already: true });
    if (trip.status === 'cancelled') return res.status(409).json({ error: 'Trip was cancelled' });
    if (trip.status !== 'active' && new Date(trip.departure_at).getTime() > Date.now()) {
      return res.status(409).json({ error: 'Trip has not started yet', code: 'NOT_STARTED' });
    }

    // Mark trip completed
    await supabase.from('trips').update({ status: 'completed', updated_at: new Date().toISOString() }).eq('id', req.params.id);

    // Get all confirmed bookings with payment intents
    const { data: bookings } = await supabase
      .from('bookings')
      .select('id, stripe_payment_intent_id, fare_amount, seats, passenger_id, payment_provider, interac_paid_at')
      .eq('trip_id', req.params.id)
      .in('status', ['active', 'confirmed']);

    // Capture each payment intent (release from escrow)
    const stripe = require('../lib/stripe');
    for (const booking of bookings || []) {
      if (booking.stripe_payment_intent_id) {
        try {
          await stripe.paymentIntents.capture(booking.stripe_payment_intent_id);
        } catch (e) {
          console.log('[Stripe] Capture failed for booking', booking.id, e.message);
        }
      }
      // Mark booking completed
      await supabase.from('bookings')
        .update({ status: 'completed' })
        .eq('id', booking.id);

      // Notify passenger
      await supabase.from('notifications').insert({
        user_id: booking.passenger_id,
        type: 'trip',
        title: '🏁 Trip Completed',
        body: 'Your trip is complete. Payment has been processed. Thank you for riding with Concord!',
      });

      // An Interac booking never paid doesn't count as a completed paid trip: no trip credit, no referral release
      // (security audit 2026-12-30). The seat itself stays held until departure (owner's decision).
      if (booking.payment_provider === 'interac' && !booking.interac_paid_at) continue;

      // Increment passenger total_trips and check referral release
      // (rpc builders have no .catch — that threw and aborted completion after the first passenger; audit 2026-12-30)
      const { error: incErr } = await supabase.rpc('increment_total_trips', { uid: booking.passenger_id });
      if (incErr) console.warn('[complete] increment_total_trips', incErr.message);
      
      // Release referrer's pending credit if this passenger was referred
      try {
        const { data: pax } = await supabase.from('users')
          .select('referred_by, total_trips').eq('id', booking.passenger_id).single();
        if (pax?.referred_by && (pax.total_trips || 0) >= 1) {
          const { data: pending } = await supabase.from('loyalty_credits')
            .select('id, note').eq('user_id', pax.referred_by)
            .eq('type', 'referral_pending')
            .eq('referred_user_id', booking.passenger_id)
            .is('used_at', null).single();
          if (pending) {
            await supabase.from('loyalty_credits').update({
              type: 'referral',
              note: pending.note.replace('Pending: ', 'Earned: '),
            }).eq('id', pending.id);
            await supabase.from('notifications').insert({
              user_id: pax.referred_by, type: 'loyalty',
              title: '🎉 Referral reward unlocked!',
              body: 'Your referral completed their first trip! C$5 credit is now available.',
            });
          }
        }
      } catch (e) { console.log('[Referral] Release check error:', e.message); }
    }

    res.json({ success: true });
  } catch (err) {
    console.error('[Trips] complete error:', err);
    res.status(500).json({ error: 'Failed to complete trip' });
  }
});


// POST /api/trips/:id/checkin/:bookingId — Driver checks in a passenger
router.post('/:id/checkin/:bookingId', verifyAuth, async (req, res) => {
  try {
    const who = await roleOn(req.params.id, req.params.bookingId, req.userId);
    if (!who.exists) return res.status(404).json({ error: 'Booking not found' });
    if (!who.isDriver && !who.isPassenger) return res.status(403).json({ error: 'Not your trip' });
    const { data: booking, error } = await supabase
      .from('bookings')
      .update({ checked_in_at: new Date().toISOString(), status: 'active' })
      .eq('id', req.params.bookingId)
      .eq('trip_id', req.params.id)
      .in('status', ['confirmed', 'active'])   // a cancelled / no-show booking can't be revived by checking in
      .select().maybeSingle();
    if (error) throw error;
    if (!booking) return res.status(409).json({ error: 'This booking is not confirmed' });
    // Notify passenger they are checked in
    await sendNotification({
      userId:    booking.passenger_id,
      category:  'trips',
      icon:      '✅',
      isUrgent:  false,
      title:     'You are checked in!',
      body:      'The driver has confirmed your check-in. Enjoy your trip!',
      relatedId: req.params.id,
    });
    res.json({ success: true, booking });
  } catch (err) {
    res.status(500).json({ error: 'Failed to check in passenger' });
  }
});

// POST /api/trips/:id/noshow/:bookingId — Driver marks passenger as no-show
router.post('/:id/noshow/:bookingId', verifyAuth, async (req, res) => {
  try {
    const { data: trip } = await supabase.from('trips').select('from_city, to_city, driver:users!trips_driver_id_fkey(full_name), bookings(passenger_id, status)').eq('id', req.params.id).single();
    // Only the trip's driver can mark a no-show (security audit 2026-12-30).
    const { data: own } = await supabase.from('trips').select('driver_id').eq('id', req.params.id).single();
    if (!own || own.driver_id !== req.userId) return res.status(403).json({ error: 'Not your trip' });
    // Not before departure, and only for a booking that is still on (security audit 2026-12-30).
    const { data: dep } = await supabase.from('trips').select('departure_at').eq('id', req.params.id).single();
    if (dep && new Date(dep.departure_at).getTime() > Date.now()) {
      return res.status(409).json({ error: 'A no-show can only be marked after departure time', code: 'TOO_EARLY' });
    }
    const { data: marked, error } = await supabase
      .from('bookings')
      .update({ status: 'no_show', is_no_show: true })
      .eq('id', req.params.bookingId)
      .eq('trip_id', req.params.id)
      .in('status', ['confirmed', 'active'])
      .select('id');
    if (error) throw error;
    if (!marked?.length) return res.status(409).json({ error: 'This booking is not confirmed' });
    // Notify all active passengers anonymously
    const activePax = (trip?.bookings || []).filter(b => b.status === 'confirmed' || b.status === 'active');
    await Promise.all(activePax.map(b =>
      sendNotification({
        userId:    b.passenger_id,
        category:  'trips',
        icon:      '⏱',
        isUrgent:  false,
        title:     'Trip update',
        body:      'A passenger was unable to make it. The driver will proceed shortly.',
        relatedId: req.params.id,
      })
    ));
    // SMS all active passengers anonymously via Twilio
    try {
      const twilioClient = process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN
        ? require('twilio')(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN) : null;
      if (twilioClient && activePax.length) {
        const { data: passengers } = await supabase.from('users').select('phone, notification_prefs').in('id', activePax.map(b => b.passenger_id));
        await Promise.all((passengers || []).map(async p => {
          if (!p.phone || p.notification_prefs?.sms === false) return;
          await twilioClient.messages.create({
            from: process.env.TWILIO_PHONE_NUMBER,
            to:   p.phone,
            body: `ConcordXpress: A passenger was unable to make it to the pickup. The driver will proceed shortly.`,
          }).catch(() => {});
        }));
      }
    } catch {}
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to mark no-show' });
  }
});

// POST /api/trips/:id/extend-checkin/:bookingId — Passenger requests more time
router.post('/:id/extend-checkin/:bookingId', verifyAuth, async (req, res) => {
  try {
    const who = await roleOn(req.params.id, req.params.bookingId, req.userId);
    if (!who.exists) return res.status(404).json({ error: 'Booking not found' });
    if (!who.isDriver && !who.isPassenger) return res.status(403).json({ error: 'Not your trip' });
    const { mins = 5 } = req.body;
    const safeMins = [5, 10].includes(parseInt(mins)) ? parseInt(mins) : 5;
    // Get current extension
    const { data: booking } = await supabase.from('bookings')
      .select('checkin_extended_mins, passenger_id, trip_id').eq('id', req.params.bookingId).single();
    const currentExt = booking?.checkin_extended_mins || 0;
    const newExt = Math.min(currentExt + safeMins, 10);
    if (newExt <= currentExt) return res.status(400).json({ error: 'Maximum extension reached (10 min)' });
    await supabase.from('bookings').update({ checkin_extended_mins: newExt }).eq('id', req.params.bookingId);
    // Notify driver
    const { data: trip } = await supabase.from('trips').select('driver_id').eq('id', req.params.id).single();
    if (trip?.driver_id) {
      await sendNotification({
        userId:    trip.driver_id,
        category:  'trips',
        icon:      '⏱',
        isUrgent:  true,
        title:     'Passenger needs more time',
        body:      `A passenger has requested +${safeMins} more minutes. New total extension: ${newExt} min.`,
        relatedId: req.params.id,
      });
    }
    res.json({ success: true, extended_mins: newExt, added_mins: safeMins });
  } catch (err) {
    res.status(500).json({ error: 'Failed to extend check-in time' });
  }
});

// POST /api/trips/:id/passenger-running-late — passenger notifies driver they're running late
router.post('/:id/passenger-running-late', verifyAuth, async (req, res) => {
  try {
    const { booking_id } = req.body;
    if (!(await roleOn(req.params.id, booking_id, req.userId)).isPassenger) return res.status(403).json({ error: 'Not your booking' });
    const { data: trip } = await supabase
      .from('trips')
      .select('driver_id, from_city, driver:users!trips_driver_id_fkey(full_name, fcm_token)')
      .eq('id', req.params.id).single();

    if (!trip) return res.status(404).json({ error: 'Trip not found' });

    // Get passenger name
    const { data: passenger } = await supabase
      .from('users').select('full_name').eq('id', req.userId).single();
    const passengerName = passenger?.full_name || 'A passenger';

    // Notify driver
    await sendNotification({
      userId:    trip.driver_id,
      category:  'trips',
      icon:      '🏃',
      isUrgent:  true,
      title:     `${passengerName} is running late`,
      body:      `They're on their way to the pickup stop. Consider waiting a moment.`,
      relatedId: req.params.id,
    });

    res.json({ success: true });
  } catch (err) {
    console.error('[passenger-running-late]', err);
    res.status(500).json({ error: 'Failed to notify driver' });
  }
});

// POST /api/trips/:id/notify-checkin — notify passengers driver has arrived at pickup
router.post('/:id/notify-checkin', verifyAuth, async (req, res) => {
  try {
    const { stop_name = 'your pickup stop', wait_mins = 5 } = req.body;
    const { data: trip } = await supabase
      .from('trips')
      .select('driver_id, from_city, to_city, bookings(passenger_id, status), driver:users!trips_driver_id_fkey(full_name)')
      .eq('id', req.params.id).single();

    if (!trip) return res.status(404).json({ error: 'Trip not found' });
    if (trip.driver_id !== req.userId) return res.status(403).json({ error: 'Not your trip' });

    const driverName = trip.driver?.full_name || 'Your driver';
    const bookings = (trip.bookings || []).filter(b => ['confirmed','active'].includes(b.status));

    await Promise.all(bookings.map(b =>
      sendNotification({
        userId:    b.passenger_id,
        category:  'trips',
        icon:      '📍',
        isUrgent:  true,
        title:     `${driverName} has arrived!`,
        body:      `Your driver is at ${stop_name}. Please head to the pickup point now. You have ${wait_mins} minutes.`,
        relatedId: req.params.id,
      })
    ));

    res.json({ success: true, notified: bookings.length });
  } catch (err) {
    console.error('[notify-checkin]', err);
    res.status(500).json({ error: 'Failed to notify passengers' });
  }
});

// POST /api/trips/:id/running-late — Driver notifies passengers they are running late
router.post('/:id/running-late', verifyAuth, async (req, res) => {
  try {
    const { delay_mins = 20, reason = 'Traffic' } = req.body;
    const delayMins = Math.max(1, Math.min(180, parseInt(delay_mins) || 20));

    const { data: trip } = await supabase
      .from('trips').select('driver_id, from_city, to_city, departure_at, driver:users!trips_driver_id_fkey(full_name)')
      .eq('id', req.params.id).single();
    if (!trip) return res.status(404).json({ error: 'Trip not found' });
    if (trip.driver_id !== req.userId) return res.status(403).json({ error: 'Not your trip' });

    // Update departure_at by delay_mins
    const oldDep    = new Date(trip.departure_at);
    const newDep    = new Date(oldDep.getTime() + delayMins * 60000);
    const newDepISO = newDep.toISOString();
    // Get driver's country for timezone
    const { data: driver } = await supabase.from('users').select('country').eq('id', req.userId).single();
    const newDepFmt = formatTimeInZone(newDep, driver?.country, trip.from_city);

    // Store original only on first delay (don't overwrite if already delayed)
    const updateFields = { departure_at: newDepISO, delay_reason: reason };
    if (!trip.original_departure_at) {
      updateFields.original_departure_at = trip.departure_at;
    }
    await supabase.from('trips')
      .update(updateFields)
      .eq('id', req.params.id);

    const { data: bookings } = await supabase
      .from('bookings').select('passenger_id')
      .eq('trip_id', req.params.id)
      .in('status', ['confirmed', 'active']);

    const driverName = trip.driver?.full_name || 'Your driver';
    const fromCity   = trip.from_city;
    const toCity     = trip.to_city;

    if (bookings?.length) {
      await Promise.all(bookings.map(b =>
        sendNotification({
          userId:    b.passenger_id,
          category:  'trips',
          icon:      '⏱',
          isUrgent:  true,
          title:     `Driver running late — +${delayMins} min`,
          body:      `${driverName} is delayed (${reason}). New departure: ${newDepFmt}. Sorry for the inconvenience.`,
          relatedId: req.params.id,
        })
      ));
    }

    // Send SMS to passengers
    if (bookings?.length) {
      const twilioClient = process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN
        ? require('twilio')(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN)
        : null;
      if (twilioClient) {
        const passengerIds = bookings.map((b) => b.passenger_id);
        const { data: passengers } = await supabase
          .from('users').select('phone, full_name, notification_prefs').in('id', passengerIds);
        if (passengers) {
          await Promise.all(passengers.map(async (p) => {
            if (!p.phone || p.notification_prefs?.sms === false) return;
            try {
              await twilioClient.messages.create({
                from: process.env.TWILIO_PHONE_NUMBER,
                to:   p.phone,
                // No driver free text in an SMS from our number (security audit 2026-12-30: phishing risk); the reason is in the app.
                body: `ConcordXpress: ${driverName} is running late (+${delayMins} min). New departure: ${newDepFmt}. Details in the app. · ${driverName} est en retard (+${delayMins} min). Nouveau départ : ${newDepFmt}.`,
              });
            } catch (smsErr) {
              console.error('[running-late SMS]', smsErr.message);
            }
          }));
        }
      }
    }

    res.json({ success: true, notified: bookings?.length || 0, new_departure_at: newDepISO, delay_mins: delayMins });
  } catch (err) {
    console.error('[running-late]', err);
    res.status(500).json({ error: 'Failed to notify passengers' });
  }
});

// POST /api/trips/:id/close — Driver closes trip from new bookings
router.post('/:id/close', verifyAuth, async (req, res) => {
  try {
    const { data: trip, error } = await supabase
      .from('trips').select('driver_id, status').eq('id', req.params.id).single();
    if (error || !trip) return res.status(404).json({ error: 'Trip not found' });
    if (trip.driver_id !== req.userId) return res.status(403).json({ error: 'Not your trip' });
    await supabase.from('trips')
      .update({ booking_closes_at: new Date().toISOString() })
      .eq('id', req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to close trip' });
  }
});

router.post('/:id/cancel', verifyAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const { reason, note } = req.body;

    if (!reason) return res.status(400).json({ error: 'Cancellation reason is required' });

    // Get trip with bookings
    const { data: trip, error: tripErr } = await supabase
      .from('trips')
      .select('*, bookings(id, passenger_id, status, fare_amount, seats, stripe_payment_intent_id)')
      .eq('id', id)
      .eq('driver_id', req.userId)
      .single();

    if (tripErr || !trip) return res.status(404).json({ error: 'Trip not found' });
    if (trip.status !== 'upcoming') return res.status(400).json({ error: 'Only upcoming trips can be cancelled' });

    // Determine quarter
    const now = new Date();
    const month = now.getMonth(); // 0-11
    const quarter = month < 3 ? 'q1' : month < 6 ? 'q2' : month < 9 ? 'q3' : 'q4';
    const col = `cancellations_${quarter}`;

    // Get driver cancellation count
    const { data: driver } = await supabase
      .from('users').select(`id, ${col}, account_suspended`).eq('id', req.userId).single();

    const currentCount = driver?.[col] || 0;
    const isLate = (new Date(trip.departure_at) - now) < 24 * 60 * 60 * 1000;

    // Check if limit exceeded
    if (currentCount >= 7) {
      return res.status(403).json({
        error: 'Quarterly cancellation limit reached. Pay C$25 reinstatement fee to continue.',
        code: 'CANCELLATION_LIMIT',
        requires_payment: true,
      });
    }

    // Refund and notify all confirmed passengers
    const confirmedBookings = (trip.bookings || []).filter(b => ['confirmed','active','pending'].includes(b.status)  /* pending requests were charged too */);

    // Cancel the trip
    await supabase.from('trips').update({
      status: 'cancelled',
      cancellation_reason: reason,
      cancellation_note: note || null,
      cancelled_at: now.toISOString(),
      had_passengers: confirmedBookings.length > 0,
    }).eq('id', id);

    // Only increment cancellation counter if there were passengers
    if (confirmedBookings.length > 0) {
      await supabase.from('users').update({ [col]: currentCount + 1 }).eq('id', req.userId);
    }

    for (const booking of confirmedBookings) {
      // Cancel booking
      let refunded = 0;
      try { refunded = await refundCharged(booking.stripe_payment_intent_id, null); } catch (e) { console.error('[trip cancel] refund', e.message); }
      await supabase.from('bookings').update({ status: 'cancelled', cancellation_reason: 'driver_cancelled', cancel_by: 'driver',
        cancelled_at: new Date().toISOString(), refund_amount: refunded, refund_pct: 100 }).eq('id', booking.id);

      // Find alternative trips on same route
      const { data: altTrips } = await supabase
        .from('trips')
        .select('id, departure_at, price_per_seat, seats_total, seats_booked, driver:driver_id(full_name, rating_as_driver, total_trips_driver)')
        .eq('from_city', trip.from_city)
        .eq('to_city', trip.to_city)
        .eq('status', 'upcoming')
        .neq('driver_id', req.userId)
        .gte('departure_at', now.toISOString())
        .order('departure_at', { ascending: true })
        .limit(3);

      // Send notification to passenger
      await supabase.from('notifications').insert({
        user_id: booking.passenger_id,
        type: 'trip_cancelled',
        title: 'Your trip was cancelled',
        body: `${trip.from_city} → ${trip.to_city} on ${new Date(trip.departure_at).toLocaleDateString('en-CA', { timeZone: 'America/Toronto' })} was cancelled. Reason: ${reason}. You have been fully refunded.`,
        data: JSON.stringify({
          trip_id: trip.id,
          reason,
          note: note || null,
          alternative_trips: (altTrips || []).map(t => t.id),
          is_late: isLate,
        }),
        read: false,
      });
    }

    res.json({
      success: true,
      cancellations_used: currentCount + 1,
      cancellations_remaining: 7 - (currentCount + 1),
      quarter,
      passengers_notified: confirmedBookings.length,
    });
  } catch (err) {
    console.error('[Cancel trip]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/trips/:id/break-stops
router.get('/:id/break-stops', async (req, res) => {
  const { data, error } = await supabase
    .from('break_stops')
    .select('*')
    .eq('trip_id', req.params.id)
    .order('stop_order');
  if (error) return res.status(500).json({ error: 'Failed to fetch break stops' });
  res.json({ break_stops: data });
});

// POST /api/trips/:id/break-stops
router.post('/:id/break-stops', verifyAuth, async (req, res) => {
  const { location, duration_mins, notes, stop_order, lat, lng } = req.body;
  if (!location || !duration_mins) return res.status(400).json({ error: 'location and duration_mins required' });
  const { data: trip } = await supabase.from('trips').select('driver_id').eq('id', req.params.id).single();
  if (!trip) return res.status(404).json({ error: 'Trip not found' });
  if (trip.driver_id !== req.userId) return res.status(403).json({ error: 'Not your trip' });
  const { data, error } = await supabase.from('break_stops').insert({
    trip_id: req.params.id, location, duration_mins, notes, stop_order: stop_order || 0,
    lat: Number.isFinite(+lat) && lat !== null && lat !== '' ? +lat : null,
    lng: Number.isFinite(+lng) && lng !== null && lng !== '' ? +lng : null,
  }).select().single();
  if (error) return res.status(500).json({ error: 'Failed to add break stop' });
  res.status(201).json({ break_stop: data });
});

// DELETE /api/trips/:id/break-stops/:stopId
router.delete('/:id/break-stops/:stopId', verifyAuth, async (req, res) => {
  const { data: trip } = await supabase.from('trips').select('driver_id').eq('id', req.params.id).single();
  if (!trip) return res.status(404).json({ error: 'Trip not found' });
  if (trip.driver_id !== req.userId) return res.status(403).json({ error: 'Not your trip' });
  await supabase.from('break_stops').delete().eq('id', req.params.stopId).eq('trip_id', req.params.id);
  res.json({ success: true });
});

module.exports = router;

// POST /api/trips/:id/suggestions — Passenger submits improvement suggestion
router.post('/:id/suggestions', verifyAuth, async (req, res) => {
  const { booking_id, tags, message } = req.body;
  if (!message && (!tags || tags.length === 0)) return res.status(400).json({ error: 'tags or message required' });
  const who = await roleOn(req.params.id, booking_id || null, req.userId);
  if (!who.isDriver && !who.isPassenger) {
    const { count } = await supabase.from('bookings').select('id', { count: 'exact', head: true })
      .eq('trip_id', req.params.id).eq('passenger_id', req.userId);
    if (!count) return res.status(403).json({ error: 'Not your trip' });
  }
  const { data, error } = await supabase.from('trip_suggestions').insert({
    trip_id:    req.params.id,
    booking_id: booking_id || null,
    user_id:    req.userId,
    tags:       tags || [],
    message:    message || null,
  }).select().single();
  if (error) return res.status(500).json({ error: 'Failed to save suggestion' });
  res.status(201).json({ suggestion: data });
});
