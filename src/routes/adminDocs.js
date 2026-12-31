// Driver document review (Thomas, 2026-12-30). API: /api/admin/driver-docs (admins only), used by the
// ConcordXpress web admin (apps/concordxpress-web → admin → Driver documents).
// Files live in the private driver-docs bucket; the reviewer opens them through 60-second signed links.
const express = require('express');
const supabase = require('../lib/supabase');
const { verifyAuth } = require('../middleware/auth');
const { sendPushNotification } = require('../lib/push');
const { DOCS, DOC_LABEL, complianceOf } = require('../lib/driverCompliance');
const { publishCarPhoto } = require('../lib/carPhoto');

const api = express.Router();

async function requireAdmin(req, res, next) {
  const { data } = await supabase.from('users').select('is_admin').eq('id', req.userId).maybeSingle();
  if (!data?.is_admin) return res.status(403).json({ error: 'Admin access required' });
  next();
}

// GET /api/admin/driver-docs?q=&queue=1 — drivers with documents waiting (default) or matching a search
api.get('/', verifyAuth, requireAdmin, async (req, res) => {
  const q = String(req.query.q || '').trim();
  let userIds = null;
  if (q) {
    const { data: us } = await supabase.from('users').select('id')
      .or(`full_name.ilike.%${q.replace(/[%,()]/g, '')}%,email.ilike.%${q.replace(/[%,()]/g, '')}%,phone.ilike.%${q.replace(/[%,()]/g, '')}%`).limit(50);
    userIds = (us || []).map(u => u.id);
    if (!userIds.length) return res.json({ drivers: [] });
  }
  let query = supabase.from('driver_profiles').select('*').order('updated_at', { ascending: false }).limit(100);
  if (userIds) query = query.in('user_id', userIds);
  else query = query.or(DOCS.map(d => `${d}_status.eq.uploaded`).join(','));
  const { data: profiles, error } = await query;
  if (error) return res.status(500).json({ error: error.message });
  const ids = (profiles || []).map(p => p.user_id);
  const { data: users } = ids.length ? await supabase.from('users').select('id, full_name, email, phone, identity_verified, created_at').in('id', ids) : { data: [] };
  const byId = new Map((users || []).map(u => [u.id, u]));
  res.json({ drivers: (profiles || []).map(p => {
    const u = byId.get(p.user_id) || {};
    const c = complianceOf(p, u);
    return {
      user_id: p.user_id, name: u.full_name, email: u.email, phone: u.phone,
      vehicle: [p.vehicle_year, p.vehicle_make, p.vehicle_model].filter(Boolean).join(' '), vehicle_year: p.vehicle_year,
      face_scan: !c.missing.includes('face_scan'), ok: c.ok, missing: c.missing,
      docs: DOCS.map(d => ({ doc: d, label: DOC_LABEL[d][0], status: c.docs[d], has_file: !!p[`${d}_url`],
        note: p[`${d}_note`] || null, expires_at: p[`${d}_expires_at`] || null })),
    };
  }) });
});

// GET /api/admin/driver-docs/:userId/:doc/file — 60-second private link to the file
api.get('/:userId/:doc/file', verifyAuth, requireAdmin, async (req, res) => {
  const { userId, doc } = req.params;
  if (!DOCS.includes(doc)) return res.status(400).json({ error: 'Unknown document' });
  const { data: p } = await supabase.from('driver_profiles').select(`${doc}_url`).eq('user_id', userId).maybeSingle();
  const path = p?.[`${doc}_url`];
  if (!path || /^https?:/.test(path)) return res.status(404).json({ error: 'No file uploaded' });
  const { data, error } = await supabase.storage.from('driver-docs').createSignedUrl(path, 60);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ url: data.signedUrl });
});

// POST /api/admin/driver-docs/:userId/:doc  { action: 'approve'|'reject', note?, expires_at? (YYYY-MM-DD) }
api.post('/:userId/:doc', verifyAuth, requireAdmin, express.json(), async (req, res) => {
  const { userId, doc } = req.params;
  const { action, note, expires_at } = req.body || {};
  if (!DOCS.includes(doc) || !['approve', 'reject'].includes(action)) return res.status(400).json({ error: 'Bad request' });
  if (action === 'reject' && !String(note || '').trim()) return res.status(400).json({ error: 'Say why it is rejected' });
  if (expires_at && !/^\d{4}-\d{2}-\d{2}$/.test(expires_at)) return res.status(400).json({ error: 'Expiry must be YYYY-MM-DD' });
  const approved = action === 'approve';
  // An approved car photo becomes the picture passengers see.
  let carImage = {};
  if (doc === 'car_photo' && approved) {
    const { data: p } = await supabase.from('driver_profiles').select('car_photo_url').eq('user_id', userId).maybeSingle();
    const url = p?.car_photo_url ? await publishCarPhoto(userId, p.car_photo_url) : null;
    if (!url) return res.status(500).json({ error: 'Could not publish the car photo — try again' });
    carImage = { vehicle_image_url: url };
  }
  const { error } = await supabase.from('driver_profiles').update({
    ...carImage,
    [`${doc}_status`]: approved ? 'approved' : 'rejected',
    [`${doc}_note`]: approved ? null : String(note).trim().slice(0, 500),
    [`${doc}_expires_at`]: approved ? (expires_at || null) : null,
    [`${doc}_reviewed_at`]: new Date().toISOString(),
  }).eq('user_id', userId);
  if (error) return res.status(500).json({ error: error.message });
  await supabase.from('driver_doc_reviews').insert({ user_id: userId, doc, action: approved ? 'approved' : 'rejected',
    note: approved ? null : String(note).trim().slice(0, 500), expires_at: approved ? (expires_at || null) : null, actor_id: req.userId });
  const [en, fr] = DOC_LABEL[doc];
  const title = approved ? `✅ ${en} approved · ${fr} approuvé` : `⚠️ ${en} needs a new upload · ${fr} à renvoyer`;
  const body = approved ? 'Thanks — it’s on file. · Merci, c’est enregistré.' : String(note).trim().slice(0, 180);
  await supabase.from('notifications').insert({ user_id: userId, type: 'driver_docs', title, body, is_read: false }).then(() => {}, () => {});
  sendPushNotification(userId, { title, body, data: { screen: '/driver-verification' } }).catch(() => {});
  res.json({ success: true });
});

module.exports = { api };
