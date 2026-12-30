const supabase = require('./supabase');

// Who may see a trip's live location: its driver, and passengers booked on it.
async function canSeeTripLocation(tripId, userId) {
  if (!tripId || !userId) return false;
  const { data: trip } = await supabase.from('trips').select('id, driver_id').eq('id', tripId).maybeSingle();
  if (!trip) return false;
  if (trip.driver_id === userId) return true;
  const { data: bk } = await supabase.from('bookings').select('id')
    .eq('trip_id', tripId).eq('passenger_id', userId)
    .in('status', ['confirmed', 'active', 'completed']).limit(1);
  return !!(bk && bk.length);
}

module.exports = { canSeeTripLocation };
