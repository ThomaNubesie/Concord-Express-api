// POST /api/events — in-house analytics from the app (batched).
// Anonymous allowed (sign-in funnel happens before login). Names are whitelisted,
// props are small and scrubbed of anything that looks like contact details.
const router = require('express').Router();
const jwt = require('jsonwebtoken');
const supabase = require('../lib/supabase');

const ALLOWED = new Set([
  'app_open',
  'auth_open', 'auth_code_sent', 'auth_verified', 'auth_signup_done', 'auth_error', 'auth_not_me',
  'dc_open', 'dc_step_open', 'dc_step_done', 'dc_later', 'dc_start_driving',
  'search_done', 'booking_started', 'booking_paid', 'booking_failed',
  'trip_started', 'trip_arrived', 'nav_reroute', 'trip_share_link', 'trip_tracking_mode', 'mode_switch', 'chat_open', 'chat_quick_reply',
  'driver_subscription_paid', 'driver_subscription_interac_code', 'driver_subscription_checkout', 'invite_share', 'invite_dismiss',
]);
const BAD_KEY = /phone|email|name|address|token|code|otp|card|lat|lng/i;
const BAD_VAL = /@|\+?\d[\d\s().-]{7,}/;

function scrub(props) {
  const out = {};
  if (!props || typeof props !== 'object') return out;
  for (const [k, v] of Object.entries(props).slice(0, 12)) {
    if (BAD_KEY.test(k)) continue;
    if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'string' && v.length <= 60 && !BAD_VAL.test(v)) out[k] = v;
  }
  return out;
}

function userIdFrom(req) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Bearer ')) return null;
  try {
    const d = jwt.verify(h.slice(7), process.env.JWT_SECRET);
    if (d.purpose) return null;
    return d.userId || d.id || d.sub || null;
  } catch { return null; }    // expired token → still record, anonymously
}

router.post('/', async (req, res) => {
  try {
    const { device_id, platform, app_version, events } = req.body || {};
    if (!Array.isArray(events) || !events.length) return res.status(400).json({ error: 'events required' });
    const uid = userIdFrom(req);
    const now = Date.now();
    const rows = events.slice(0, 50)
      .filter(e => e && ALLOWED.has(e.name))
      .map(e => {
        const t = Date.parse(e.at);
        const at = Number.isFinite(t) && Math.abs(now - t) < 7 * 864e5 ? new Date(t).toISOString() : new Date(now).toISOString();
        return {
          at, name: e.name, user_id: uid,
          device_id: typeof device_id === 'string' ? device_id.slice(0, 64) : null,
          platform: typeof platform === 'string' ? platform.slice(0, 16) : null,
          app_version: typeof app_version === 'string' ? app_version.slice(0, 24) : null,
          props: scrub(e.props),
        };
      });
    if (rows.length) {
      const { error } = await supabase.from('app_events').insert(rows);
      if (error) console.error('[events] insert', error.message);
    }
    res.json({ ok: true, stored: rows.length });
  } catch (err) {
    console.error('[events]', err.message);
    res.json({ ok: false });   // analytics must never break the app
  }
});

module.exports = router;
module.exports._scrub = scrub;
