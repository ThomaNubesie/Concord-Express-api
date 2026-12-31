// Car photo (Thomas, 2026-12-31): a real photo of the driver's car is a required document.
// Uploaded to the private driver-docs bucket like the others; once approved it is copied to the public
// vehicle-photos bucket and becomes driver_profiles.vehicle_image_url, the picture passengers see.
const supabase = require('./supabase');

const norm = v => String(v ?? '').trim().toLowerCase().replace(/\s+/g, '');
// A different make, model or plate means a different car: its photo has to be taken again.
function carChanged(cur, next) {
  if (!cur) return false;
  return ['vehicle_make', 'vehicle_model', 'vehicle_plate'].some(k => next[k] !== undefined && norm(next[k]) !== norm(cur[k]));
}
const CAR_PHOTO_RESET = { car_photo_status: 'pending', car_photo_url: null, car_photo_note: null, car_photo_reviewed_at: null, vehicle_image_url: null };

/** Copy the approved private file to the public bucket; returns its public URL (or null). */
async function publishCarPhoto(userId, path) {
  const { data: file, error } = await supabase.storage.from('driver-docs').download(path);
  if (error || !file) return null;
  const ext = (path.split('.').pop() || 'jpg').toLowerCase();
  const dest = `${userId}/${Date.now()}.${ext}`;
  const buf = Buffer.from(await file.arrayBuffer());
  const { error: upErr } = await supabase.storage.from('vehicle-photos').upload(dest, buf, { contentType: file.type || 'image/jpeg', upsert: false });
  if (upErr) return null;
  return supabase.storage.from('vehicle-photos').getPublicUrl(dest).data.publicUrl;
}

module.exports = { carChanged, CAR_PHOTO_RESET, publishCarPhoto };
