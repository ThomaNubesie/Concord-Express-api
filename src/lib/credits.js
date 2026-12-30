// Loyalty / referral credit — the server decides how much credit a booking may use.
// Spendable = unused, unexpired, and not a pending referral reward (those unlock after the friend's first trip).
const supabase = require('./supabase');

const round2 = n => Math.round(n * 100) / 100;

async function spendableCredits(userId) {
  const { data } = await supabase.from('loyalty_credits')
    .select('id, amount, type, expires_at, note')
    .eq('user_id', userId).is('used_at', null)
    .neq('type', 'referral_pending')
    .gte('expires_at', new Date().toISOString())
    .order('expires_at', { ascending: true });
  return data || [];
}

async function spendableBalance(userId) {
  return round2((await spendableCredits(userId)).reduce((s, c) => s + parseFloat(c.amount), 0));
}

/** Credit a booking may use: what the client asked for, capped by the real balance and the amount due. */
async function allowedCredit(userId, requested, cap) {
  const want = Number(requested);
  if (!Number.isFinite(want) || want <= 0) return 0;
  return round2(Math.max(0, Math.min(want, cap, await spendableBalance(userId))));
}

/** Mark credits used, oldest-expiring first; a partly used credit is split so the rest stays spendable. */
async function consumeCredit(userId, amount, bookingId) {
  let remaining = round2(amount);
  if (remaining <= 0) return 0;
  const now = new Date().toISOString();
  for (const c of await spendableCredits(userId)) {
    if (remaining <= 0) break;
    const amt = parseFloat(c.amount);
    if (amt <= remaining + 0.001) {
      await supabase.from('loyalty_credits').update({ used_at: now, used_in_booking: bookingId }).eq('id', c.id).is('used_at', null);
      remaining = round2(remaining - amt);
    } else {
      await supabase.from('loyalty_credits').update({ amount: round2(amt - remaining) }).eq('id', c.id).is('used_at', null);
      await supabase.from('loyalty_credits').insert({
        user_id: userId, amount: remaining, type: c.type, note: c.note || 'Partial credit',
        used_at: now, used_in_booking: bookingId, expires_at: c.expires_at,
      });
      remaining = 0;
    }
  }
  return round2(amount - remaining);
}

module.exports = { spendableBalance, allowedCredit, consumeCredit };
