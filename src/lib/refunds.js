const stripe = require('./stripe');

// Refund (or release) a booking's card payment, never more than what was really charged and not yet refunded.
// amount = null → everything left. Returns the amount refunded in dollars. (Audit 2026-12-30: cash bookings only
// charge the fee, so refunding 75 % of the fare made Stripe reject the cancel.)
async function refundCharged(piId, amount) {
  if (!piId) return 0;
  const pi = await stripe.paymentIntents.retrieve(piId);
  if (pi.status === 'requires_capture' || pi.status === 'requires_confirmation' || pi.status === 'requires_payment_method' || pi.status === 'requires_action') {
    await stripe.paymentIntents.cancel(piId).catch(() => {});
    return 0;
  }
  if (pi.status !== 'succeeded') return 0;
  const refunds = await stripe.refunds.list({ payment_intent: piId, limit: 100 });
  const already = (refunds.data || []).filter(r => r.status !== 'failed' && r.status !== 'canceled').reduce((t, r) => t + r.amount, 0);
  const left = (pi.amount_received || 0) - already;
  const want = amount == null ? left : Math.min(left, Math.round(amount * 100));
  if (want <= 0) return 0;
  await stripe.refunds.create({ payment_intent: piId, amount: want });
  return want / 100;
}

module.exports = { refundCharged };
