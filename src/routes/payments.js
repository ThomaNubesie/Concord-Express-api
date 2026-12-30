const express  = require('express');
const router   = express.Router();
const supabase = require('../lib/supabase');
const stripe   = require('../lib/stripe');
const { verifyAuth } = require('../middleware/auth');
const { sendReceiptEmail } = require('../lib/email');
const { getOrCreateStripeCustomer } = require('../lib/stripeCustomer');

router.post('/setup-intent', verifyAuth, async (req, res) => {
  try {
    const customerId = await getOrCreateStripeCustomer(req.userId);
    const intent = await stripe.setupIntents.create({ customer: customerId, payment_method_types: ['card'] });
    res.json({ client_secret: intent.client_secret, customer_id: customerId });
  } catch (err) { console.error('[SetupIntent]', err.message); res.status(500).json({ error: err.message }); }
});

router.get('/methods', verifyAuth, async (req, res) => {
  try {
    const { data: user } = await supabase.from('users').select('stripe_customer_id').eq('id', req.userId).single();
    if (!user?.stripe_customer_id) return res.json({ payment_methods: [] });
    const methods = await stripe.paymentMethods.list({ customer: user.stripe_customer_id, type: 'card' });
    res.json({ payment_methods: methods.data });
  } catch (err) { res.status(500).json({ error: 'Failed to fetch payment methods' }); }
});

// POST /api/payments/attach-method — Attach payment method to customer after confirmSetup
router.post('/attach-method', verifyAuth, async (req, res) => {
  try {
    const { payment_method_id } = req.body;
    if (!payment_method_id || payment_method_id === 'waived') {
      // Attaching a card is NOT a payment. Never mark the fee paid here — doing
      // so credited drivers who only saved a card but were never charged.
      return res.status(400).json({ error: 'payment_method_id required' });
    }

    const customerId = await getOrCreateStripeCustomer(req.userId);

    await stripe.paymentMethods.attach(payment_method_id, { customer: customerId });
    await stripe.customers.update(customerId, {
      invoice_settings: { default_payment_method: payment_method_id },
    });

    res.json({ success: true });
  } catch (err) {
    console.error('[Payments] attach error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.delete('/methods/:id', verifyAuth, async (req, res) => {
  try {
    // Only a card on the caller's own Stripe customer (audit 2026-12-30)
    const { data: u } = await supabase.from('users').select('stripe_customer_id').eq('id', req.userId).single();
    const pm = await stripe.paymentMethods.retrieve(req.params.id);
    if (!u?.stripe_customer_id || pm.customer !== u.stripe_customer_id) return res.status(404).json({ error: 'Card not found' });
    await stripe.paymentMethods.detach(req.params.id);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: 'Failed to remove payment method' }); }
});

// POST /api/payments/connect/onboard — Create Stripe Connect account for driver
router.post('/connect/onboard', verifyAuth, async (req, res) => {
  try {
    const { data: profile } = await supabase
      .from('driver_profiles')
      .select('stripe_account_id')
      .eq('user_id', req.userId).single();

    let accountId = profile?.stripe_account_id;

    // Create Connect account if doesn't exist
    if (!accountId) {
      const { data: user } = await supabase
        .from('users').select('email, full_name').eq('id', req.userId).single();

      const account = await stripe.accounts.create({
        type:    'express',
        country: 'CA',
        email:   user?.email,
        capabilities: {
          card_payments: { requested: true },
          transfers:     { requested: true },
        },
        business_type: 'individual',
        metadata: { supabase_user_id: req.userId },
      });

      accountId = account.id;
      await supabase.from('driver_profiles')
        .update({ stripe_account_id: accountId })
        .eq('user_id', req.userId);
    }

    // Create onboarding link
    const accountLink = await stripe.accountLinks.create({
      account:     accountId,
      refresh_url: 'https://concord-express-api-production.up.railway.app/api/payments/connect/onboard',
      return_url:  'https://concord-express-api-production.up.railway.app/api/payments/connect/complete',
      type:        'account_onboarding',
    });

    res.json({ url: accountLink.url, account_id: accountId });
  } catch (err) {
    console.error('[Connect] onboard error:', err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/payments/connect/status — Check driver Connect account status
router.get('/connect/status', verifyAuth, async (req, res) => {
  try {
    const { data: profile } = await supabase
      .from('driver_profiles')
      .select('stripe_account_id')
      .eq('user_id', req.userId).single();

    if (!profile?.stripe_account_id) {
      return res.json({ connected: false, charges_enabled: false });
    }

    const account = await stripe.accounts.retrieve(profile.stripe_account_id);
    res.json({
      connected:       true,
      charges_enabled: account.charges_enabled,
      payouts_enabled: account.payouts_enabled,
      account_id:      profile.stripe_account_id,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/payments/connect/balance — Driver wallet balance
router.get('/connect/balance', verifyAuth, async (req, res) => {
  try {
    const { data: profile } = await supabase
      .from('driver_profiles')
      .select('stripe_account_id')
      .eq('user_id', req.userId).single();

    if (!profile?.stripe_account_id) {
      return res.json({ available: 0, pending: 0 });
    }

    const balance = await stripe.balance.retrieve(
      { stripeAccount: profile.stripe_account_id }
    );

    const available = balance.available.reduce((sum, b) => sum + b.amount, 0) / 100;
    const pending   = balance.pending.reduce((sum, b) => sum + b.amount, 0) / 100;

    res.json({ available, pending, currency: 'cad' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/payout', verifyAuth, async (req, res) => {
  try {
    const { data: profile } = await supabase.from('driver_profiles').select('stripe_account_id').eq('user_id', req.userId).single();
    if (!profile?.stripe_account_id) return res.status(400).json({ error: 'No Stripe account connected' });
    const payout = await stripe.payouts.create(
      { amount: Math.round(req.body.amount * 100), currency: 'cad' },
      { stripeAccount: profile.stripe_account_id }
    );
    res.json({ payout });
  } catch (err) { res.status(500).json({ error: err.message }); }
});


// POST /api/payments/payout-request — unified payout (Stripe/Interac/Flutterwave)
router.post('/payout-request', verifyAuth, async (req, res) => {
  try {
    // Security audit 2026-12-30: the amount and destination used to come from the client. Now: drivers only,
    // payouts only to the destination on file, manual methods go to review and never touch balances.
    const { trip_ids } = req.body;
    let method = req.body.method;
    const amount = Math.round(Number(req.body.amount) * 100) / 100;
    if (!Number.isFinite(amount) || amount <= 0 || amount > 5000) return res.status(400).json({ error: 'Invalid amount' });

    const { data: profile } = await supabase.from('driver_profiles')
      .select('stripe_account_id, pending_balance, total_paid_out, interac_contact, interac_email, flutterwave_phone, payout_method')
      .eq('user_id', req.userId).maybeSingle();
    if (!profile) return res.status(403).json({ error: 'Drivers only' });
    // The app always asked for 'stripe'/'instant'; drivers set up for Interac or mobile money were refused (audit 2026-12-30).
    // Without a Stripe account, pay out the way the driver chose in Payout settings.
    if ((method === 'stripe' || method === 'instant' || !method) && !profile.stripe_account_id
        && ['interac', 'flutterwave'].includes(profile.payout_method)) method = profile.payout_method;
    if (!profile.interac_contact && profile.interac_email) profile.interac_contact = profile.interac_email;

    let payoutRecord = { driver_id: req.userId, amount, method, trip_ids: Array.isArray(trip_ids) ? trip_ids.slice(0, 200) : [], status: 'pending' };

    if (method === 'stripe' || method === 'instant') {
      if (!profile.stripe_account_id) return res.status(400).json({ error: 'No Stripe account connected. Set up in profile.' });
      // Stripe only pays out what is really in the driver's connected balance.
      const payout = await stripe.payouts.create(
        { amount: Math.round(amount * 100), currency: 'cad', metadata: { driver_id: req.userId } },
        { stripeAccount: profile.stripe_account_id }
      );
      payoutRecord.stripe_payout_id = payout.id;
      payoutRecord.status = 'processing';
    } else if (method === 'interac') {
      if (!profile.interac_contact) return res.status(400).json({ error: 'Add your Interac email in Payout settings first' });
      payoutRecord.notes = 'Interac e-Transfer to the address on file — verify earnings before sending';
      payoutRecord.status = 'pending_review';
    } else if (method === 'flutterwave') {
      if (!profile.flutterwave_phone) return res.status(400).json({ error: 'Add your mobile money number in Payout settings first' });
      payoutRecord.notes = 'Mobile money to the number on file — verify earnings before sending';
      payoutRecord.status = 'pending_review';
    } else {
      return res.status(400).json({ error: 'Unknown payout method' });
    }

    const { data: payout, error } = await supabase.from('payout_history').insert(payoutRecord).select().single();
    if (error) throw error;
    // Mark the trips as paid out so they stop being offered again (audit 2026-12-30). Only this driver's, only unpaid ones.
    if (payoutRecord.trip_ids.length) {
      await supabase.from('trips').update({ payout_id: payout.id })
        .in('id', payoutRecord.trip_ids).eq('driver_id', req.userId).is('payout_id', null);
    }

    if (payoutRecord.status === 'processing') {
      await supabase.from('driver_profiles').update({
        pending_balance: Math.max(0, (profile.pending_balance || 0) - amount),
        total_paid_out: (profile.total_paid_out || 0) + amount,
      }).eq('user_id', req.userId);
    }

    res.json({ success: true, payout });
  } catch (err) { console.error('[payout]', err.message); res.status(500).json({ error: 'Payout failed' }); }
});

// GET /api/payments/payout-history — get driver payout history
router.get('/payout-history', verifyAuth, async (req, res) => {
  try {
    const { data, error } = await supabase.from('payout_history')
      .select('*').eq('driver_id', req.userId).order('created_at', { ascending: false }).limit(20);
    if (error) throw error;
    res.json({ payouts: data || [] });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/payments/pending-trips — get trips with unpaid earnings
router.get('/pending-trips', verifyAuth, async (req, res) => {
  try {
    const { data: trips, error } = await supabase.from('trips')
      .select('id, from_city, to_city, departure_at, cash_only, bookings(id, passenger_id, fare_amount, seats, status, payment_provider, interac_paid_at, passenger:users!bookings_passenger_id_fkey(full_name))')
      .eq('driver_id', req.userId)
      .eq('status', 'completed')
      .is('payout_id', null)
      .order('departure_at', { ascending: false })
      .limit(30);
    if (error) throw error;

    const result = (trips || [])
      // Cash trips are paid in cash directly to the driver (Stripe only took the
      // booking fee), so the platform never holds those funds — they can be
      // tabulated in earnings but never cashed out. Only electronic (escrow)
      // trips are payout-eligible.
      .filter(t => !t.cash_only)
      .map(t => {
      // Unpaid Interac bookings aren't money the platform holds — never payout-eligible (security audit 2026-12-30)
      const bookings = (t.bookings || []).filter(b => ['confirmed','completed'].includes(b.status)
        && !(b.payment_provider === 'interac' && !b.interac_paid_at));
      const gross = bookings.reduce((s, b) => s + parseFloat(b.fare_amount || 0), 0);
      return {
        id: t.id, from_city: t.from_city, to_city: t.to_city,
        departure_at: t.departure_at, gross,
        net: +(gross * 0.9).toFixed(2),
        passengers: bookings.map(b => b.passenger?.full_name || 'Passenger').join(', '),
        pax_count: bookings.length,
      };
    }).filter(t => t.gross > 0);

    res.json({ trips: result });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/payments/package-charge — retired (security audit 2026-12-30): it charged whatever amount the client
// sent and nothing used it. Packages are charged in POST /api/packages with a server-computed price.
router.post('/package-charge', verifyAuth, (req, res) => res.status(410).json({ error: 'Retired' }));

// Stripe Identity says the face scan + ID matched: record it on the user and the driver profile.
async function markIdentityVerified(userId) {
  if (!userId) return;
  const now = new Date().toISOString();
  const { error: e1 } = await supabase.from('users').update({ identity_verified: true, identity_status: 'verified', identity_verified_at: now }).eq('id', userId);
  if (e1) console.error('[identity] mark user', e1.message);
  const { data: dp } = await supabase.from('driver_profiles').select('user_id').eq('user_id', userId).maybeSingle();
  if (dp) {
    const { error: e2 } = await supabase.from('driver_profiles').update({ identity_verified: true }).eq('user_id', userId);
    if (e2) console.error('[identity] mark profile', e2.message);
  }
}

router.post('/webhook', async (req, res) => {
  const sig = req.headers['stripe-signature'];
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) { return res.status(400).json({ error: `Webhook Error: ${err.message}` }); }
  switch (event.type) {
    case 'payment_intent.succeeded': console.log('[Stripe] Payment succeeded:', event.data.object.id); break;
    case 'payout.paid': console.log('[Stripe] Payout paid:', event.data.object.amount / 100); break;
    case 'identity.verification_session.verified': {
      const vs = event.data.object;
      // Only trust the session we stored for that user.
      const uid = vs.metadata?.user_id;
      const { data: u } = uid ? await supabase.from('users').select('identity_session_id').eq('id', uid).maybeSingle() : { data: null };
      if (u?.identity_session_id === vs.id) await markIdentityVerified(uid);
      break;
    }
  }
  res.json({ received: true });
});


// POST /api/payments/identity-session — Create Stripe Identity verification session
router.post('/identity-session', verifyAuth, async (req, res) => {
  try {
    const session = await stripe.identity.verificationSessions.create({
      type: 'document',
      metadata: { user_id: req.userId },
      return_url: 'https://concord-express-api-production.up.railway.app/api/payments/identity-redirect',
      options: {
        document: {
          allowed_types: ['driving_license', 'passport', 'id_card'],
          require_id_number:         false,
          require_live_capture:      true,
          require_matching_selfie:   true,
        },
      },
    });
    const { error: saveErr } = await supabase.from('users')
      .update({ identity_session_id: session.id, identity_status: 'pending' })
      .eq('id', req.userId);
    if (saveErr) { console.error('[identity] save session', saveErr.message); return res.status(500).json({ error: 'Could not start verification' }); }
    res.json({ url: session.url, client_secret: session.client_secret, session_id: session.id });
  } catch (err) {
    console.error('[Identity] session error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/payments/identity-status — Check verification session status
router.get('/identity-status', verifyAuth, async (req, res) => {
  try {
    const { data: user } = await supabase
      .from('users').select('identity_session_id, identity_status').eq('id', req.userId).single();
    if (!user?.identity_session_id) return res.json({ status: 'not_started' });
    const session = await stripe.identity.verificationSessions.retrieve(user.identity_session_id);
    if (session.status !== user.identity_status) {
      await supabase.from('users')
        .update({ identity_status: session.status }).eq('id', req.userId);
    }
    if (session.status === 'verified') await markIdentityVerified(req.userId);
    res.json({ status: session.status, session_id: user.identity_session_id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/payments/verification-fee — Charge verification fee (+ optional driver subscription)
router.post('/verification-fee', verifyAuth, async (req, res) => {
  try {
    const { payment_method_id, role, province } = req.body;
    // Founder price comes from the account, never from the app (audit 2026-12-30).
    const { data: fm } = await supabase.from('users').select('is_founding_member').eq('id', req.userId).single();
    const is_founding_member = !!fm?.is_founding_member;

    // Idempotency guard: never charge a user who has already paid the
    // verification fee. Protects against a double-charge if the verification
    // flow is re-entered (role switch, re-onboarding, retry, etc.).
    const { data: paidCheck } = await supabase
      .from('users').select('verification_fee_paid').eq('id', req.userId).single();
    if (paidCheck?.verification_fee_paid) {
      return res.json({ success: true, already_paid: true });
    }

    const VERIFY_FEE  = 399;  // C$3.99 in cents
    const DRIVER_FEE  = is_founding_member ? 1000 : 2000; // C$10 or C$20

    // Check if passenger qualifies for free verification (first 500)
    let passengerIsFree = false;
    if (role === 'passenger') {
      const { data: config } = await supabase
        .from('app_config').select('value').eq('key', 'founding_passenger_count').single();
      const count = parseInt(config?.value || '0');
      if (count < 500) {
        passengerIsFree = true;
        // Increment counter
        await supabase.from('app_config')
          .upsert({ key: 'founding_passenger_count', value: String(count + 1) }, { onConflict: 'key' });
      }
    }

    // If passenger is free, skip payment entirely
    if (passengerIsFree) {
      await supabase.from('users')
        .update({ verification_fee_paid: true, is_founding_passenger: true })
        .eq('id', req.userId);
      return res.json({ success: true, waived: true, is_founding_passenger: true });
    }

    if (!payment_method_id || payment_method_id === 'waived') {
      // The only free path is the founding-passenger case, which already
      // returned above. Reaching here means we MUST charge but have no card —
      // never silently mark the fee paid (that produced "paid but not charged"
      // drivers). Force the client to supply/select a real payment method.
      return res.status(400).json({ error: 'A payment method is required to complete verification.' });
    }

    const subtotalCents = role === 'passenger'
      ? VERIFY_FEE
      : role === 'driver' || role === 'both'
      ? VERIFY_FEE + DRIVER_FEE
      : VERIFY_FEE;
    // Tax auto by province (HST/GST/QST). Authoritative server-side calc; the
    // app sends the resolved province. Non-CA / unknown defaults to ON 13%.
    const PROVINCE_TAX = { ON:0.13, QC:0.14975, NB:0.15, NL:0.15, NS:0.15, PE:0.15, BC:0.12, MB:0.12, SK:0.11, AB:0.05, NT:0.05, NU:0.05, YT:0.05 };
    // Only tax when the (new) app explicitly sends a province — old app builds
    // send none, so their behavior is unchanged (no surprise tax) and this is
    // safe to deploy ahead of the app.
    const taxRate     = province ? (PROVINCE_TAX[String(province).toUpperCase()] ?? 0.13) : 0;
    const taxCents    = Math.round(subtotalCents * taxRate);
    const totalCents  = subtotalCents + taxCents;

    const customerId = await getOrCreateStripeCustomer(req.userId);

    const paymentIntent = await stripe.paymentIntents.create({
      amount:           totalCents,
      currency:         'cad',
      customer:         customerId,
      payment_method:   payment_method_id,
      confirm:          true,
      automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
      description:      role === 'passenger'
        ? 'ConcordXpress identity verification'
        : `ConcordXpress verification + driver subscription (${is_founding_member ? 'founder' : 'standard'})`,
      metadata: { user_id: req.userId, role, is_founding_member: String(!!is_founding_member), subtotal_cents: String(subtotalCents), tax_cents: String(taxCents), province: String(province || '') },
    });

    if (!['succeeded','processing'].includes(paymentIntent.status)) {
      return res.status(400).json({ error: 'Payment failed. Please check your card.' });
    }

    // The card has now been charged. The DB write-backs below MUST be checked —
    // supabase-js returns errors instead of throwing, so an unchecked update can
    // silently no-op (this is exactly how a charge could succeed while the
    // profile never got marked paid).
    const { error: userErr } = await supabase.from('users')
      .update({ verification_fee_paid: true })
      .eq('id', req.userId);
    if (userErr) console.error('[VerificationFee] users.verification_fee_paid write failed:', userErr.message);

    if (role === 'driver' || role === 'both') {
      const now       = new Date();
      const expiresAt = new Date(now);
      expiresAt.setFullYear(expiresAt.getFullYear() + 1);
      // Write the columns the app actually reads (driver_profiles.fee_*), the
      // same ones /api/driver/fee uses. (The old code wrote subscription_paid /
      // subscription_expires, which don't exist — so fee_paid never flipped.)
      const { error: dpErr } = await supabase.from('driver_profiles')
        .update({
          fee_paid:           true,
          fee_paid_at:        now.toISOString(),
          fee_expires_at:     expiresAt.toISOString(),
          fee_amount:         DRIVER_FEE / 100,
          is_founding_member: !!is_founding_member,
        })
        .eq('user_id', req.userId);
      if (dpErr) {
        // Surface it: the driver paid but isn't credited. Idempotency
        // (verification_fee_paid above) prevents a double-charge on retry.
        console.error('[VerificationFee] driver_profiles fee write FAILED after charge:', dpErr.message);
        return res.status(500).json({ error: 'Payment received but profile update failed — please contact support.', payment_intent_id: paymentIntent.id });
      }
    }

    res.json({ success: true, payment_intent_id: paymentIntent.id, amount: totalCents });
  } catch (err) {
    console.error('[VerificationFee] error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/payments/verification-receipt — Email the verification receipt to the user.
router.post('/verification-receipt', verifyAuth, async (req, res) => {
  try {
    const { receiptId, lines, subtotal, tax, total, province, date } = req.body;
    const { data: user } = await supabase
      .from('users').select('email, email_verified').eq('id', req.userId).single();
    if (!user?.email) return res.status(400).json({ error: 'No email on file' });
    // Only to an email the user proved they own (security audit 2026-12-30: receipts could be relayed to anyone)
    if (!user.email_verified) return res.status(400).json({ error: 'Confirm your email first · Confirmez d’abord votre courriel' });
    try {
      await sendReceiptEmail(user.email, { receiptId, lines, subtotal, tax, total, province, date });
      return res.json({ success: true, emailed_to: user.email });
    } catch (mailErr) {
      console.error('[Receipt] email failed:', mailErr.message);
      return res.status(503).json({ error: 'Could not email the receipt. It is saved in the app.' });
    }
  } catch (err) {
    console.error('[Receipt] error:', err.message);
    res.status(500).json({ error: err.message });
  }
});


// POST /api/payments/flutterwave-init — Generate Flutterwave payment link (keeps secret key server-side)
router.post('/flutterwave-init', verifyAuth, async (req, res) => {
  try {
    const { role } = req.body;
    const { data: user } = await supabase
      .from('users').select('full_name, email, is_founding_member').eq('id', req.userId).single();
    const is_founding_member = !!user?.is_founding_member;

    const VERIFY_FEE = 3.99;
    const DRIVER_FEE = is_founding_member ? 10.00 : 20.00;
    const amount     = role === 'passenger' ? VERIFY_FEE
                     : VERIFY_FEE + DRIVER_FEE;

    const tx_ref = `CX-${Date.now()}-${Math.random().toString(36).slice(2,8).toUpperCase()}`;

    const response = await fetch('https://api.flutterwave.com/v3/payments', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.FLUTTERWAVE_SECRET_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        tx_ref,
        amount:          amount.toFixed(2),
        currency:        'USD',
        redirect_url:    'https://concord-express-api-production.up.railway.app/api/payments/flutterwave-redirect',
        payment_options: 'mobilemoney',
        customer: {
          email: user?.email || 'user@concordxpress.ca',
          name:  user?.full_name || 'ConcordXpress User',
        },
        customizations: {
          title:       'ConcordXpress',
          description: role === 'passenger'
            ? 'Identity verification fee'
            : `Verification + driver subscription (${is_founding_member ? 'founder' : 'standard'})`,
        },
        meta: { user_id: req.userId, role, is_founding_member },
      }),
    });

    const data = await response.json();
    if (data.status !== 'success') {
      return res.status(400).json({ error: data.message || 'Failed to initialize payment' });
    }

    res.json({ link: data.data.link, tx_ref });
  } catch (err) {
    console.error('[Flutterwave] init error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/payments/flutterwave-verify — Verify Flutterwave transaction after redirect
router.post('/flutterwave-verify', verifyAuth, async (req, res) => {
  try {
    const { tx_ref } = req.body;
    const response = await fetch(
      `https://api.flutterwave.com/v3/transactions/verify_by_reference?tx_ref=${tx_ref}`,
      { headers: { 'Authorization': `Bearer ${process.env.FLUTTERWAVE_SECRET_KEY}` } }
    );
    const data = await response.json();
    if (data.status === 'success' && data.data?.status === 'successful') {
      await supabase.from('users')
        .update({ verification_fee_paid: true }).eq('id', req.userId);
      return res.json({ success: true, transaction: data.data });
    }
    res.status(400).json({ error: 'Transaction not successful', status: data.data?.status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/payments/flutterwave-redirect — Catches Flutterwave redirect and closes webview
router.get('/flutterwave-redirect', (req, res) => {
  const { status, tx_ref, transaction_id } = req.query;
  // Return a page that the app's webview can detect and close
  res.send(`<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width"></head><body>
    <script>
      window.location.href = 'concordxpress://payment-complete?status=${status}&tx_ref=${tx_ref}&transaction_id=${transaction_id}';
      setTimeout(() => { document.body.innerHTML = '<p style="font-family:sans-serif;text-align:center;padding:40px">Payment ${status}. Returning to app...</p>'; }, 500);
    </script>
  </body></html>`);
});

// GET /api/payments/identity-redirect — Catches Stripe Identity redirect
router.get('/identity-redirect', (req, res) => {
  res.send(`<!DOCTYPE html><html><body>
    <script>
      window.location.href = 'concordxpress://identity-complete';
      setTimeout(() => { document.body.innerHTML = '<p style="font-family:sans-serif;text-align:center;padding:40px">Verification complete. Returning to app...</p>'; }, 500);
    </script>
  </body></html>`);
});

module.exports = router;
