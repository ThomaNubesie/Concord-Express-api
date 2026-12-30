// Group trip chat + reactions (chat v2). Mounted inside routes/messages.js BEFORE the per-booking routes.
//   GET  /api/messages/trip/:tripId            → { messages, participants, pinned, reads, me }
//   POST /api/messages/trip/:tripId            { content }        → { message }
//   POST /api/messages/trip/:tripId/upload     multipart file     → { message }
//   POST /api/messages/trip/:tripId/pin        { note }  (driver) → { pinned }
//   POST /api/messages/react/:messageId        { emoji }  toggle  → { reactions }
const supabase = require('../lib/supabase');
const { verifyAuth } = require('../middleware/auth');
const { sendNotification } = require('../lib/notifications');

const MSG_SELECT = '*, sender:users!messages_sender_id_fkey(id, full_name, avatar_url), reactions:message_reactions(user_id, emoji), reply_to:messages!reply_to_id(id, sender_id, content, attachment_type)';
const REACTIONS = ['👍', '❤️', '😂', '🙏', '👏', '😮'];
const SEEN_STATUSES = ['confirmed', 'active', 'completed'];

/** Driver + booked passengers of a trip, or null if the user isn't one of them. */
async function tripRoster(tripId, userId) {
  if (!/^[0-9a-f-]{36}$/i.test(tripId || '')) return null;
  const { data: trip } = await supabase.from('trips')
    .select('id, driver_id, status, from_city, to_city, departure_at, chat_pinned_note, chat_pinned_at, driver:users!trips_driver_id_fkey(id, full_name, avatar_url, language)')
    .eq('id', tripId).maybeSingle();
  if (!trip) return null;
  const { data: bookings } = await supabase.from('bookings')
    .select('id, seats, status, package_type, passenger:users!bookings_passenger_id_fkey(id, full_name, avatar_url, language), pickup_stop:pickup_stops(area)')
    .eq('trip_id', tripId).in('status', SEEN_STATUSES);
  const people = [{ ...trip.driver, role: 'driver' }];
  for (const b of bookings || []) {
    if (!b.passenger || people.some(p => p.id === b.passenger.id)) continue;
    people.push({ ...b.passenger, role: b.package_type ? 'sender' : 'passenger', seats: b.seats || 1, pickup: b.pickup_stop?.area || null, booking_id: b.id });
  }
  if (!people.some(p => p.id === userId)) return null;
  return { trip, people };
}

function mount(router, translateMessage) {
  router.get('/trip/:tripId', verifyAuth, async (req, res) => {
    try {
      const r = await tripRoster(req.params.tripId, req.userId);
      if (!r) return res.status(403).json({ error: 'Not a trip participant' });
      const { data: newestFirst, error } = await supabase.from('messages').select(MSG_SELECT)
        .eq('trip_id', r.trip.id).order('created_at', { ascending: false }).limit(200);
      if (error) throw error;
      const messages = (newestFirst || []).reverse();
      await supabase.from('chat_reads').upsert({ trip_id: r.trip.id, user_id: req.userId, last_read_at: new Date().toISOString() });
      const { data: reads } = await supabase.from('chat_reads').select('user_id, last_read_at').eq('trip_id', r.trip.id);
      res.json({
        messages: messages || [],
        participants: r.people.map(({ language, booking_id, ...p }) => (r.trip.driver_id === req.userId || p.id === req.userId ? { ...p, booking_id } : p)),
        pinned: r.trip.chat_pinned_note ? { note: r.trip.chat_pinned_note, at: r.trip.chat_pinned_at } : null,
        reads: reads || [],
        trip: { id: r.trip.id, status: r.trip.status, from_city: r.trip.from_city, to_city: r.trip.to_city, departure_at: r.trip.departure_at, driver_id: r.trip.driver_id },
      });
    } catch (err) {
      console.error('[chat trip GET]', err.message);
      res.status(500).json({ error: 'Failed to fetch messages' });
    }
  });

  // Translate for every other language in the group, then notify each reader in theirs.
  async function fanOut(r, message, senderId, text, title, replyToUserId) {
    try {
      const others = r.people.filter(p => p.id !== senderId);
      const langs = [...new Set(others.map(p => p.language || 'en'))].slice(0, 5);
      const translations = {};
      if (text) {
        await Promise.all(langs.map(async l => { const t = await translateMessage(text, l); if (t) translations[l] = t; }));
        if (Object.keys(translations).length) await supabase.from('messages').update({ translations }).eq('id', message.id);
      }
      await Promise.all(others.map(p => sendNotification({
        userId: p.id, category: 'messages', icon: '💬',
        title: p.id === replyToUserId ? `${title.split(' · ')[0]} replied to you` : title,
        body: (translations[p.language || 'en'] || text || '').slice(0, 240),
        relatedId: r.trip.id, actionUrl: `/chat?tripId=${r.trip.id}&groupMode=true`,
      }).catch(() => {})));
    } catch (e) { console.error('[chat fanOut]', e.message); }
  }

  router.post('/trip/:tripId', verifyAuth, async (req, res) => {
    try {
      const content = String(req.body?.content || '').trim();
      if (!content) return res.status(400).json({ error: 'Message content required' });
      if (content.length > 1000) return res.status(400).json({ error: 'Message too long' });
      const r = await tripRoster(req.params.tripId, req.userId);
      if (!r) return res.status(403).json({ error: 'Not a trip participant' });
      // Optional quoted reply: must be a message of this same trip chat.
      let replyTo = null;
      if (req.body?.reply_to_id) {
        const { data: q } = await supabase.from('messages').select('id, sender_id, trip_id').eq('id', req.body.reply_to_id).maybeSingle();
        if (q && q.trip_id === r.trip.id) replyTo = q;
      }
      const { data: message, error } = await supabase.from('messages')
        .insert({ trip_id: r.trip.id, sender_id: req.userId, content, reply_to_id: replyTo?.id || null }).select(MSG_SELECT).single();
      if (error) throw error;
      res.status(201).json({ message });
      const me = r.people.find(p => p.id === req.userId);
      const route = `${r.trip.from_city || ''} → ${r.trip.to_city || ''}`.trim();
      const isLoc = content.startsWith('{') && /"type"\s*:\s*"location"/.test(content);   // shared location: don't translate the JSON
      fanOut(r, message, req.userId, isLoc ? '' : content,
        `${me?.full_name?.split(' ')[0] || 'Someone'} ${isLoc ? 'shared a location' : '· ' + route}`, replyTo?.sender_id);
    } catch (err) {
      console.error('[chat trip POST]', err.message);
      res.status(500).json({ error: 'Failed to send message' });
    }
  });

  const multer = require('multer');
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
  router.post('/trip/:tripId/upload', verifyAuth, upload.single('file'), async (req, res) => {
    try {
      const r = await tripRoster(req.params.tripId, req.userId);
      if (!r) return res.status(403).json({ error: 'Not a trip participant' });
      if (!req.file || !/^image\//.test(req.file.mimetype)) return res.status(400).json({ error: 'Image required' });
      const type = ['photo', 'package_label'].includes(req.body?.attachment_type) ? req.body.attachment_type : 'photo';
      const ext = (req.file.mimetype.split('/')[1] || 'jpg').replace(/[^a-z0-9]/gi, '');
      const path = `trip-${r.trip.id}/${req.userId}/${Date.now()}.${ext}`;
      const { error: upErr } = await supabase.storage.from('chat-attachments').upload(path, req.file.buffer, { contentType: req.file.mimetype });
      if (upErr) throw upErr;
      const { data: { publicUrl } } = supabase.storage.from('chat-attachments').getPublicUrl(path);
      let meta = {}; try { meta = req.body?.meta ? JSON.parse(req.body.meta) : {}; } catch {}
      const { data: message, error } = await supabase.from('messages').insert({
        trip_id: r.trip.id, sender_id: req.userId, content: String(meta.caption || ''), attachment_type: type,
        attachment_url: publicUrl, attachment_meta: meta,
      }).select(MSG_SELECT).single();
      if (error) throw error;
      res.status(201).json({ message });
      const me = r.people.find(p => p.id === req.userId);
      fanOut(r, message, req.userId, '', `${me?.full_name?.split(' ')[0] || 'Someone'} sent a photo`);
    } catch (err) {
      console.error('[chat trip upload]', err.message);
      res.status(500).json({ error: 'Upload failed' });
    }
  });

  router.post('/trip/:tripId/pin', verifyAuth, async (req, res) => {
    try {
      const r = await tripRoster(req.params.tripId, req.userId);
      if (!r) return res.status(403).json({ error: 'Not a trip participant' });
      if (r.trip.driver_id !== req.userId) return res.status(403).json({ error: 'Only the driver can pin' });
      const note = String(req.body?.note || '').trim().slice(0, 280) || null;
      const at = note ? new Date().toISOString() : null;
      const { error } = await supabase.from('trips').update({ chat_pinned_note: note, chat_pinned_at: at }).eq('id', r.trip.id);
      if (error) throw error;
      res.json({ pinned: note ? { note, at } : null });
    } catch (err) {
      console.error('[chat pin]', err.message);
      res.status(500).json({ error: 'Could not pin' });
    }
  });

  router.post('/react/:messageId', verifyAuth, async (req, res) => {
    try {
      const emoji = String(req.body?.emoji || '');
      if (!REACTIONS.includes(emoji)) return res.status(400).json({ error: 'Unsupported reaction' });
      const { data: msg } = await supabase.from('messages').select('id, booking_id, trip_id').eq('id', req.params.messageId).maybeSingle();
      if (!msg) return res.status(404).json({ error: 'Message not found' });
      let allowed = false;
      if (msg.trip_id) allowed = !!(await tripRoster(msg.trip_id, req.userId));
      else {
        const { data: b } = await supabase.from('bookings').select('passenger_id, trip:trips(driver_id)').eq('id', msg.booking_id).maybeSingle();
        allowed = !!b && (b.passenger_id === req.userId || b.trip?.driver_id === req.userId);
      }
      if (!allowed) return res.status(403).json({ error: 'Not authorized' });
      const { data: mine } = await supabase.from('message_reactions').select('emoji').eq('message_id', msg.id).eq('user_id', req.userId).maybeSingle();
      if (mine?.emoji === emoji) await supabase.from('message_reactions').delete().eq('message_id', msg.id).eq('user_id', req.userId);
      else await supabase.from('message_reactions').upsert({ message_id: msg.id, user_id: req.userId, emoji });
      const { data: reactions } = await supabase.from('message_reactions').select('user_id, emoji').eq('message_id', msg.id);
      res.json({ reactions: reactions || [] });
    } catch (err) {
      console.error('[chat react]', err.message);
      res.status(500).json({ error: 'Could not react' });
    }
  });
}

module.exports = { mount, tripRoster, REACTIONS };
