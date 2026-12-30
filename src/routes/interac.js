// Interac e-Transfer deposits → bookings.
// The Gmail Apps Script on the ConcordXpress Interac inbox posts every
// "you received $X" email here: POST /api/interac/inbound?key=<INTERAC_INBOUND_TOKEN>
//   { text, amount | amount_cents, sender_name?, sender_email?, reference? }
// Logs first, matches second, so a deposit is never lost.
const express  = require('express');
const router   = express.Router();
const supabase = require('../lib/supabase');
const { sendNotification } = require('../lib/notifications');
const { extendOneYear } = require('../lib/driverSubscription');

const TOKEN = process.env.INTERAC_INBOUND_TOKEN || '';

router.post('/inbound', async (req, res) => {
  const key = String(req.headers['x-interac-key'] || (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim() || req.query.key || '');
  const a = Buffer.from(key), b = Buffer.from(TOKEN);
  if (!TOKEN || a.length !== b.length || !require('crypto').timingSafeEqual(a, b)) return res.status(401).json({ error: 'unauthorized' });
  try {
    const b = req.body || {};
    const text = typeof b.text === 'string' ? b.text.slice(0, 4000) : null;
    let reference = b.reference || null;
    if (!reference && text) { const m = text.match(/\bCX[-\s]?([A-Z0-9]{5})\b/i); if (m) reference = 'CX-' + m[1]; }
    reference = reference ? String(reference).toUpperCase().replace(/^CX\s?/, 'CX-').replace('CX--', 'CX-') : null;
    const amount_cents = b.amount_cents != null ? Math.round(Number(b.amount_cents))
      : (b.amount != null ? Math.round(Number(String(b.amount).replace(',', '.')) * 100) : null);
    // No amount → never auto-match (security audit 2026-12-30: any forwarded mail with a CX- reference marked a booking paid)
    if (!(amount_cents > 0)) {
      await supabase.from('interac_inbound').insert({ amount_cents: null, reference, sender_name: b.sender_name || null, sender_email: b.sender_email || null, raw_text: text, matched: false, note: 'no amount — review by hand' });
      return res.json({ matched: false, reason: 'no_amount', reference });
    }

    const { data: log } = await supabase.from('interac_inbound').insert({
      amount_cents, reference, raw_text: text,
      sender_name: b.sender_name || null, sender_email: b.sender_email || null,
    }).select('id').single();
    const done = (patch) => log && supabase.from('interac_inbound').update(patch).eq('id', log.id);

    if (!reference) { await done({ note: 'no_reference' }); return res.json({ matched: false, reason: 'no_reference' }); }

    const { data: bk } = await supabase.from('bookings')
      .select('id, passenger_id, status, interac_amount_cents, interac_paid_at')
      .eq('interac_reference', reference).maybeSingle();
    if (!bk) {
      // Not a booking: maybe a driver's yearly subscription.
      const { data: sp } = await supabase.from('driver_subscription_payments')
        .select('id, user_id, status, total_cents, subtotal_cents').eq('interac_reference', reference).maybeSingle();
      if (!sp) { await done({ note: 'unknown_reference' }); return res.json({ matched: false, reason: 'unknown_reference', reference }); }
      if (sp.status === 'paid') { await done({ note: `already_paid subscription ${sp.id}` }); return res.json({ matched: true, already: true, reference }); }
      if (amount_cents != null && amount_cents < sp.total_cents) {
        await done({ note: `subscription short: got ${amount_cents}, owed ${sp.total_cents}` });
        return res.json({ matched: false, reason: 'amount_short', reference });
      }
      const period_end = await extendOneYear(sp.user_id, sp.subtotal_cents);
      await supabase.from('driver_subscription_payments').update({ status: 'paid', paid_at: new Date().toISOString(), period_end }).eq('id', sp.id);
      await done({ matched: true, note: `driver subscription ${sp.id}` });
      sendNotification({
        userId: sp.user_id, category: 'payments', icon: '✅',
        title: 'Abonnement conducteur payé · Driver subscription paid',
        body: `${reference} · ${new Date(period_end).toISOString().slice(0, 10)}`, actionUrl: '/driver-subscription', relatedId: sp.id,
      }).catch(() => {});
      return res.json({ matched: true, subscription_id: sp.id, reference });
    }
    if (bk.interac_paid_at) { await done({ booking_id: bk.id, note: 'already_paid' }); return res.json({ matched: true, already: true, reference }); }
    if (amount_cents != null && bk.interac_amount_cents != null && amount_cents < bk.interac_amount_cents) {
      await done({ booking_id: bk.id, note: `short: got ${amount_cents}, owed ${bk.interac_amount_cents}` });
      return res.json({ matched: false, reason: 'amount_short', reference });
    }

    await supabase.from('bookings').update({ interac_paid_at: new Date().toISOString() }).eq('id', bk.id);
    await done({ booking_id: bk.id, matched: true });
    sendNotification({
      userId: bk.passenger_id, category: 'payments', icon: '✅',
      title: 'Paiement Interac reçu · Interac payment received',
      body:  `${reference}`, actionUrl: '/passenger/home', relatedId: bk.id,
    }).catch(() => {});
    res.json({ matched: true, booking_id: bk.id, reference });
  } catch (err) {
    console.error('[Interac inbound]', err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
