// Driver subscription ($20 + tax / year; founders $10 + tax). Interac or card.
//   GET  /api/driver/subscription                 → { active, expires_at, founder, price, pending_interac }
//   POST /api/driver/subscription/card    { payment_method_id, province }  → { active, expires_at }
//   POST /api/driver/subscription/interac { province }                     → { reference, email, amount_cents }
const express = require('express');
const supabase = require('../lib/supabase');
const stripe = require('../lib/stripe');
const { verifyAuth } = require('../middleware/auth');
const { getOrCreateStripeCustomer } = require('../lib/stripeCustomer');
const { subscriptionOf, priceFor, extendOneYear } = require('../lib/driverSubscription');

const router = express.Router();
const INTERAC_EMAIL = process.env.INTERAC_EMAIL || 'concordexpress26@gmail.com';

async function newReference() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let i = 0; i < 8; i++) {
    let r = 'CX-'; for (let j = 0; j < 5; j++) r += A[Math.floor(Math.random() * A.length)];
    const [{ data: b }, { data: s }] = await Promise.all([
      supabase.from('bookings').select('id').eq('interac_reference', r).maybeSingle(),
      supabase.from('driver_subscription_payments').select('id').eq('interac_reference', r).maybeSingle(),
    ]);
    if (!b && !s) return r;
  }
  throw new Error('Could not create a payment reference. Please try again.');
}

router.get('/', verifyAuth, async (req, res) => {
  try {
    const sub = await subscriptionOf(req.userId);
    const price = priceFor(sub.founder, req.query.province || sub.province);
    const { data: pend } = await supabase.from('driver_subscription_payments')
      .select('interac_reference, total_cents, created_at').eq('user_id', req.userId).eq('method', 'interac').eq('status', 'pending')
      .order('created_at', { ascending: false }).limit(1);
    res.json({ ...sub, price, interac_email: INTERAC_EMAIL,
      pending_interac: pend?.[0] ? { reference: pend[0].interac_reference, amount_cents: pend[0].total_cents, created_at: pend[0].created_at } : null });
  } catch (err) {
    console.error('[subscription GET]', err.message);
    res.status(500).json({ error: 'Could not load the subscription' });
  }
});

router.post('/card', verifyAuth, async (req, res) => {
  try {
    const { payment_method_id, province } = req.body || {};
    if (!payment_method_id) return res.status(400).json({ error: 'A card is required.' });
    const sub = await subscriptionOf(req.userId);
    const price = priceFor(sub.founder, province || sub.province);
    const customer = await getOrCreateStripeCustomer(req.userId);
    const pi = await stripe.paymentIntents.create({
      amount: price.total_cents, currency: 'cad', customer, payment_method: payment_method_id, confirm: true,
      automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
      description: `ConcordXpress driver subscription — 1 year${sub.founder ? ' (founder)' : ''}`,
      metadata: { user_id: req.userId, kind: 'driver_subscription', subtotal_cents: String(price.subtotal_cents), tax_cents: String(price.tax_cents), province: price.province },
    // Same card within a minute = the same charge (double tap). Audit 2026-12-30: the key used to be per user per
    // hour, so a second payment reused the first charge but still added another year, and a new card failed.
    }, { idempotencyKey: `drvsub-${req.userId}-${payment_method_id}-${new Date().toISOString().slice(0, 16)}` });
    if (!['succeeded', 'processing'].includes(pi.status)) return res.status(400).json({ error: 'Payment failed. Please check your card.' });
    // A replayed charge must never add a year twice.
    const { data: seen } = await supabase.from('driver_subscription_payments').select('period_end').eq('stripe_payment_intent_id', pi.id).maybeSingle();
    if (seen) return res.json({ active: true, expires_at: seen.period_end });
    const period_end = await extendOneYear(req.userId, price.subtotal_cents);
    await supabase.from('driver_subscription_payments').insert({
      user_id: req.userId, method: 'card', status: 'paid', ...pick(price), founder: sub.founder,
      stripe_payment_intent_id: pi.id, period_end, paid_at: new Date().toISOString(),
    });
    res.json({ active: true, expires_at: period_end });
  } catch (err) {
    console.error('[subscription card]', err.message);
    res.status(err.type === 'StripeCardError' ? 400 : 500).json({ error: err.type === 'StripeCardError' ? err.message : 'Payment failed. Please try again.' });
  }
});

router.post('/interac', verifyAuth, async (req, res) => {
  try {
    const sub = await subscriptionOf(req.userId);
    const price = priceFor(sub.founder, req.body?.province || sub.province);
    // Reuse an open reference for the same amount, so a driver who comes back sees the same code.
    const { data: open } = await supabase.from('driver_subscription_payments')
      .select('interac_reference, total_cents').eq('user_id', req.userId).eq('method', 'interac').eq('status', 'pending')
      .eq('total_cents', price.total_cents).limit(1);
    let reference = open?.[0]?.interac_reference;
    if (!reference) {
      reference = await newReference();
      const { error } = await supabase.from('driver_subscription_payments').insert({
        user_id: req.userId, method: 'interac', status: 'pending', ...pick(price), founder: sub.founder, interac_reference: reference,
      });
      if (error) throw error;
    }
    res.json({ reference, email: INTERAC_EMAIL, amount_cents: price.total_cents, price });
  } catch (err) {
    console.error('[subscription interac]', err.message);
    res.status(500).json({ error: 'Could not create the Interac reference' });
  }
});

const pick = p => ({ subtotal_cents: p.subtotal_cents, tax_cents: p.tax_cents, total_cents: p.total_cents, province: p.province });

module.exports = router;
