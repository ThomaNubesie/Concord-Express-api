// Driver subscription: $20 + tax per year, founding drivers $10 + tax (Thomas, 2026-12-30). Interac or card.
const supabase = require('./supabase');

const PRICE_CENTS = 2000;
const FOUNDER_PRICE_CENTS = 1000;
// Same table as the verification fee (routes/payments.js) so both charges agree.
const PROVINCE_TAX = { ON: 0.13, QC: 0.14975, NB: 0.15, NL: 0.15, NS: 0.15, PE: 0.15, BC: 0.12, MB: 0.12, SK: 0.11, AB: 0.05, NT: 0.05, NU: 0.05, YT: 0.05 };

async function subscriptionOf(userId) {
  const { data: dp } = await supabase.from('driver_profiles')
    .select('fee_paid, fee_paid_at, fee_expires_at, is_founding_member, vehicle_province').eq('user_id', userId).maybeSingle();
  const expires = dp?.fee_expires_at ? new Date(dp.fee_expires_at) : null;
  const active = !!(dp?.fee_paid && expires && expires > new Date());
  return { active, expires_at: expires ? expires.toISOString() : null, founder: !!dp?.is_founding_member, province: dp?.vehicle_province || null };
}

function priceFor(founder, province) {
  const prov = String(province || 'ON').toUpperCase();
  const subtotal = founder ? FOUNDER_PRICE_CENTS : PRICE_CENTS;
  const rate = PROVINCE_TAX[prov] ?? 0.13;
  const tax = Math.round(subtotal * rate);
  return { province: prov, subtotal_cents: subtotal, tax_cents: tax, total_cents: subtotal + tax, tax_rate: rate };
}

/** Add one year from today, or from the current expiry if still active (renewing early never loses days). */
async function extendOneYear(userId, subtotalCents) {
  const cur = await subscriptionOf(userId);
  const base = cur.active && cur.expires_at ? new Date(cur.expires_at) : new Date();
  const end = new Date(base); end.setFullYear(end.getFullYear() + 1);
  const { error } = await supabase.from('driver_profiles').upsert({
    user_id: userId, fee_paid: true, fee_paid_at: new Date().toISOString(), fee_expires_at: end.toISOString(), fee_amount: subtotalCents / 100,
  }, { onConflict: 'user_id' });
  if (error) throw error;
  return end.toISOString();
}

module.exports = { subscriptionOf, priceFor, extendOneYear, PRICE_CENTS, FOUNDER_PRICE_CENTS };
