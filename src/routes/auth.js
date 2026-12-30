require('dotenv').config();
const express  = require('express');
const { verifyAuth } = require('../middleware/auth');
const router   = express.Router();
const supabase = require('../lib/supabase');
const { v4: uuidv4 } = require('uuid');
const jwt      = require('jsonwebtoken');

const twilio    = require('twilio');
const twilioClient = process.env.TWILIO_ACCOUNT_SID
  ? twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN)
  : null;

const { sendOtpEmail } = require('../lib/email');
const { isProd, exposeDevCodeAllowed, isMasterBypass } = require('../lib/authPolicy');

const JWT_SECRET = process.env.JWT_SECRET;

// App Review demo login — a single configured demo identity + fixed code that
// works even in production, gated to EXACTLY this phone/email. Lets App Store /
// Play reviewers sign in past the SMS/email OTP. Set DEMO_PHONE / DEMO_EMAIL /
// DEMO_OTP on the server; leave unset to disable entirely.
const DEMO_PHONE = (process.env.DEMO_PHONE || '').replace(/\s/g, '');
const DEMO_EMAIL = (process.env.DEMO_EMAIL || '').toLowerCase().trim();
const DEMO_OTP   = process.env.DEMO_OTP   || '';
const isDemoPhone = (e164) => !!(DEMO_OTP && DEMO_PHONE && e164 === DEMO_PHONE);
const isDemoEmail = (email) => !!(DEMO_OTP && DEMO_EMAIL && email === DEMO_EMAIL);

// Per-number / per-email send limits (security audit 2026-12-30: only per-IP limits existed → SMS pumping, code flooding).
const otpSends = new Map(); // key -> { last, day, count }
function otpTooSoon(key) {
  const now = Date.now(), day = new Date().toISOString().slice(0, 10);
  const r = otpSends.get(key) || { last: 0, day, count: 0 };
  if (r.day !== day) { r.day = day; r.count = 0; }
  if (now - r.last < 60 * 1000) return 'Please wait a minute before asking for another code · Patientez une minute avant de demander un autre code';
  if (r.count >= 8) return 'Too many codes today. Try again tomorrow · Trop de codes aujourd’hui. Réessayez demain';
  r.last = now; r.count++; otpSends.set(key, r);
  if (otpSends.size > 50000) otpSends.clear();
  return null;
}

async function generateOTP(key) {
  const otp     = Math.floor(100000 + Math.random() * 900000).toString();
  const expires = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  await supabase.from('otp_store').upsert({ key, otp, expires, attempts: 0 }, { onConflict: 'key' });
  if (!isProd()) console.log('[OTP] ' + key + ': ' + otp);
  return otp;
}

async function getOTP(key) {
  const { data } = await supabase.from('otp_store').select('*').eq('key', key).single();
  return data;
}

async function deleteOTP(key) {
  await supabase.from('otp_store').delete().eq('key', key);
}

// Track device and IP
async function trackDevice(userId, req) {
  const deviceId = req.headers['x-device-id'] || req.headers['x-request-id'] || null;
  const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.ip;
  const updates = { last_ip: ip };
  if (deviceId) updates.device_id = deviceId;
  await supabase.from('users').update(updates).eq('id', userId);
}

function makeTokens(userId) {
  const accessToken  = jwt.sign({ sub: userId }, JWT_SECRET, { expiresIn: '7d' });
  const refreshToken = jwt.sign({ sub: userId, type: 'refresh' }, JWT_SECRET, { expiresIn: '30d' });
  return { accessToken, refreshToken };
}

// Check for duplicate phone BEFORE sending OTP
// ── One-door sign-in (app 1.1+): mode 'auto' ───────────────────────────────
// The same screen signs people in and up. A code for an unknown phone/email
// returns a short-lived signup_token; /complete-signup creates the account once
// the person has entered their name. No nameless accounts are ever created.
const SIGNUP_TTL = '30m';
const makeSignupToken = (claim) => jwt.sign({ purpose: 'signup', ...claim }, JWT_SECRET, { expiresIn: SIGNUP_TTL });
const { cleanName } = require('../lib/names');

router.post('/send-otp', async (req, res) => {
  try {
    const { phone, isNewUser, mode } = req.body;
    if (!phone) return res.status(400).json({ error: 'Phone number is required' });
    // Normalize to E.164. Handle a leading country-code "1" (e.g. "15145551234")
    // so it doesn't become "+115145551234" and fail account lookup.
    const e164 = phone.startsWith('+')
      ? phone.replace(/\s/g, '')
      : (d => (d.length === 11 && d[0] === '1' ? '+' + d : '+1' + d))(phone.replace(/\D/g, ''));

    // App Review demo number — don't send a real SMS; reviewer enters DEMO_OTP.
    if (isDemoPhone(e164)) {
      return res.json({ success: true, message: 'OTP sent' });
    }

    const { data: existing } = await supabase
      .from('users').select('id').eq('phone', e164).single();
    if (mode === 'auto') {
      // One-door flow: send to any valid number; verify decides sign-in vs sign-up.
    } else if (isNewUser) {
      // Sign-up: phone must NOT already be registered.
      if (existing) {
        return res.status(409).json({
          error: 'This phone number is already registered. Please sign in instead.',
          code: 'PHONE_EXISTS',
        });
      }
    } else {
      // Sign-in: only send a code to a registered number — never auto-create.
      if (!existing) {
        return res.status(404).json({
          error: 'No account found with this number. Please sign up first.',
          code: 'NO_ACCOUNT',
        });
      }
    }

    const wait1 = otpTooSoon(e164);
    if (wait1) return res.status(429).json({ error: wait1, code: 'OTP_THROTTLED' });
    const otp = await generateOTP(e164);

    // In production, if SMS can't be sent we surface an error rather than leak
    // the code. Locally we fall back to returning it so the team can test.
    const smsUnavailable = () => exposeDevCodeAllowed()
      ? res.json({ success: true, message: 'OTP sent (dev)', dev_otp: otp })
      : res.status(503).json({ error: 'Could not send the SMS code. Please try again shortly.' });

    if (twilioClient) {
      try {
        await twilioClient.messages.create({
          body: `Your ConcordXpress verification code is: ${otp}. Valid for 10 minutes.`,
          from: process.env.TWILIO_PHONE_NUMBER,
          to:   e164,
        });
        console.log('[OTP] SMS sent to', e164);
        return res.json({ success: true, message: 'OTP sent' });
      } catch (smsErr) {
        console.error('[Twilio] SMS failed:', smsErr.message);
        return smsUnavailable();
      }
    }
    return smsUnavailable();
  } catch (err) {
    res.status(500).json({ error: 'Failed to send OTP' });
  }
});

router.post('/verify-otp', async (req, res) => {
  try {
    const { phone, otp, fullName, email, isNewUser, mode } = req.body;
    if (!phone || !otp) return res.status(400).json({ error: 'Phone and OTP are required' });
    // Use phone as-is if already in E.164 format, otherwise normalize
    // Normalize to E.164. Handle a leading country-code "1" (e.g. "15145551234")
    // so it doesn't become "+115145551234" and fail account lookup.
    const e164 = phone.startsWith('+')
      ? phone.replace(/\s/g, '')
      : (d => (d.length === 11 && d[0] === '1' ? '+' + d : '+1' + d))(phone.replace(/\D/g, ''));

    // Master OTP bypass for local testing only — disabled in production so a
    // fixed code can never authenticate a real account (see lib/authPolicy).
    const isDevBypass = isMasterBypass(otp);
    // App Review demo login: the configured demo phone + DEMO_OTP, prod-safe.
    const isDemo = isDemoPhone(e164) && otp === DEMO_OTP;

    if (!isDevBypass && !isDemo) {
      // Verify OTP normally
      const stored = await getOTP(e164);
      if (!stored) return res.status(400).json({ error: 'No code found. Request a new one.' });
      if (Date.now() > new Date(stored.expires).getTime()) { await deleteOTP(e164); return res.status(400).json({ error: 'Code expired.' }); }
      if (stored.attempts >= 5) { await deleteOTP(e164); return res.status(400).json({ error: 'Too many attempts.' }); }
      if (stored.otp !== otp) { await supabase.from('otp_store').update({ attempts: stored.attempts + 1 }).eq('key', e164).eq('attempts', stored.attempts); return res.status(400).json({ error: 'Invalid code.' }); }
      await deleteOTP(e164);
    }

    const safeName  = cleanName(fullName) || 'Concord User';
    const safeEmail = email ? email.toLowerCase().trim() : null;

    // Check existing user by phone
    const { data: existingUser } = await supabase
      .from('users').select('*').eq('phone', e164).single();

    let user;

    if (existingUser) {
      // Existing user — update email if provided and not already set
      if (safeEmail && !existingUser.email) {
        // Check if email belongs to an email-only account (phone starts with 'email:')
        const { data: emailAccount } = await supabase
          .from('users').select('*').eq('email', safeEmail).single();
        // Never delete or take over another account from an email nobody proved they own (audit 2026-12-30).
        if (emailAccount && emailAccount.id !== existingUser.id) {
          return res.status(409).json({
            error: 'This email is already linked to another account.',
            code: 'EMAIL_EXISTS',
          });
        } else {
          await supabase.from('users').update({ email: safeEmail, email_verified: false }).eq('id', existingUser.id);
          existingUser.email = safeEmail;
        }
      }
      user = existingUser;
    } else {
      // No account for this phone. Only create one during an explicit sign-up
      // (or the App Review demo login) — a normal sign-in for an unregistered
      // number must NOT auto-create an account.
      if (mode === 'auto' && !isDemo) {
        // Code is right, but nobody has this number yet → ask for a name first.
        return res.json({ success: true, needs_profile: true, signup_token: makeSignupToken({ phone: e164 }) });
      }
      if (!isNewUser && !isDemo) {
        return res.status(404).json({
          error: 'No account found. Please sign up first.',
          code: 'NO_ACCOUNT',
        });
      }
      // New user — check email uniqueness if provided
      if (safeEmail) {
        const { data: emailConflict } = await supabase
          .from('users').select('*').eq('email', safeEmail).single();
        if (emailConflict) {
          return res.status(409).json({
            error: 'This email is already linked to another account. Use a different email or leave it blank.',
            code: 'EMAIL_EXISTS',
          });
        }
      }

      const userId = uuidv4();
      const { count } = await supabase.from('users').select('*', { count: 'exact', head: true });
      const { data: newUser, error: insertError } = await supabase
        .from('users')
        .insert({
          id:                userId,
          phone:             e164,
          full_name:         safeName,
          email:             safeEmail,
          email_verified:    false,   // typed in, not proven
          is_founding_member:(count ?? 0) < 100,
        })
        .select().single();
      if (insertError) throw insertError;
      user = newUser;
    }

    const { accessToken, refreshToken } = makeTokens(user.id);
    res.json({ success: true, access_token: accessToken, refresh_token: refreshToken, user });
  } catch (err) {
    console.error('[Auth] verify-otp error:', err);
    res.status(500).json({ error: 'Verification failed: ' + err.message });
  }
});

router.post('/send-email-otp', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'Email is required' });
    const e = email.toLowerCase().trim();
    // App Review demo email — don't send a real email; reviewer enters DEMO_OTP.
    if (isDemoEmail(e)) {
      return res.json({ success: true, message: 'Code sent to your email' });
    }
    const wait2 = otpTooSoon(e);
    if (wait2) return res.status(429).json({ error: wait2, code: 'OTP_THROTTLED' });
    const otp = await generateOTP(e);
    // Send a real email via Resend. Account is created later, on verify.
    try {
      await sendOtpEmail(e, otp);
      console.log('[OTP] email sent to', e);
      return res.json({ success: true, message: 'Code sent to your email' });
    } catch (mailErr) {
      console.error('[Resend] email failed:', mailErr.message);
      return exposeDevCodeAllowed()
        ? res.json({ success: true, message: 'Code sent (dev)', dev_otp: otp })
        : res.status(503).json({ error: 'Could not send the email code. Please try again shortly.' });
    }
  } catch (err) {
    res.status(500).json({ error: 'Failed to send email code' });
  }
});

router.post('/verify-email-otp', async (req, res) => {
  try {
    const { email, otp, fullName, country, language, mode } = req.body;
    if (!email || !otp) return res.status(400).json({ error: 'Email and OTP are required' });
    const e = email.toLowerCase().trim();
    // App Review demo email login: configured demo email + DEMO_OTP, prod-safe.
    const isDemo = isDemoEmail(e) && otp === DEMO_OTP;
    if (!isDemo) {
      const stored = await getOTP(e);
      if (!stored) return res.status(400).json({ error: 'No code found. Request a new one.' });
      if (Date.now() > new Date(stored.expires).getTime()) { await deleteOTP(e); return res.status(400).json({ error: 'Code expired.' }); }
      if (stored.attempts >= 5) { await deleteOTP(e); return res.status(400).json({ error: 'Too many attempts.' }); }
      if (stored.otp !== otp) { await supabase.from('otp_store').update({ attempts: stored.attempts + 1 }).eq('key', e).eq('attempts', stored.attempts); return res.status(400).json({ error: 'Invalid code.' }); }
      await deleteOTP(e);
    }
    const safeName = cleanName(fullName) || 'Concord User';
    let { data: user } = await supabase.from('users').select('*').eq('email', e).single();
    // An account that only typed this email in (never confirmed it) is not the email owner's account:
    // detach the email so the real owner can't be signed in to someone else's account (audit 2026-12-30).
    if (user && user.email_verified === false) {
      await supabase.from('users').update({ email: null }).eq('id', user.id);
      user = null;
    }
    if (user && !user.email_verified) await supabase.from('users').update({ email_verified: true }).eq('id', user.id);
    if (!user && mode === 'auto' && !isDemo) {
      return res.json({ success: true, needs_profile: true, signup_token: makeSignupToken({ email: e }) });
    }
    if (!user) {
      const { count } = await supabase.from('users').select('*', { count: 'exact', head: true });
      const { data: newUser, error: insertError } = await supabase
        .from('users')
        .insert({ id: uuidv4(), email: e, email_verified: true, phone: `email:${e}`, full_name: safeName, is_founding_member: (count ?? 0) < 100 })
        .select().single();
      if (insertError) throw insertError;
      user = newUser;
    }
    const { accessToken, refreshToken } = makeTokens(user.id);
    return res.json({ success: true, access_token: accessToken, refresh_token: refreshToken, user });
  } catch (err) {
    res.status(500).json({ error: 'Verification failed: ' + err.message });
  }
});

// Finish a one-door sign-up: signup_token (from verify-otp / verify-email-otp in
// mode 'auto') + the person's name. Optional email (phone sign-ups), language, country.
router.post('/complete-signup', async (req, res) => {
  try {
    const { signup_token, fullName, email, language, country } = req.body || {};
    let claim;
    try { claim = jwt.verify(signup_token || '', JWT_SECRET); } catch { claim = null; }
    if (!claim || claim.purpose !== 'signup' || (!claim.phone && !claim.email)) {
      return res.status(401).json({ error: 'Your code has expired. Please start again.', code: 'SIGNUP_EXPIRED' });
    }
    const name = cleanName(fullName);
    if (name.length < 2) return res.status(400).json({ error: 'Please enter your name.', code: 'NAME_REQUIRED' });
    const lang = typeof language === 'string' ? language.slice(0, 5) : null;
    const ctry = typeof country === 'string' ? country.slice(0, 2).toUpperCase() : null;

    const phone = claim.phone || `email:${claim.email}`;
    let safeEmail = claim.email || (email ? String(email).toLowerCase().trim() : null);
    if (safeEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(safeEmail)) {
      return res.status(400).json({ error: 'Please enter a valid email address.', code: 'EMAIL_INVALID' });
    }

    // Someone finished first with the same phone/email (double tap, two phones): sign in.
    const { data: already } = claim.phone
      ? await supabase.from('users').select('*').eq('phone', phone).maybeSingle()
      : await supabase.from('users').select('*').eq('email', safeEmail).maybeSingle();
    if (already) {
      const { accessToken, refreshToken } = makeTokens(already.id);
      return res.json({ success: true, access_token: accessToken, refresh_token: refreshToken, user: already });
    }
    if (claim.phone && safeEmail) {
      const { data: taken } = await supabase.from('users').select('id').eq('email', safeEmail).maybeSingle();
      if (taken) return res.status(409).json({ error: 'This email is already linked to another account. Use a different email or leave it blank.', code: 'EMAIL_EXISTS' });
    }

    const { count } = await supabase.from('users').select('*', { count: 'exact', head: true });
    const { data: user, error: insertError } = await supabase.from('users').insert({
      id: uuidv4(), phone, email: safeEmail, email_verified: !!claim.email, full_name: name,
      ...(lang ? { language: lang } : {}), ...(ctry ? { country: ctry } : {}),
      is_founding_member: (count ?? 0) < 100,
    }).select().single();
    if (insertError) throw insertError;
    const { accessToken, refreshToken } = makeTokens(user.id);
    res.json({ success: true, access_token: accessToken, refresh_token: refreshToken, user, is_new: true });
  } catch (err) {
    console.error('[Auth] complete-signup error:', err);
    res.status(500).json({ error: 'Could not create your account. Please try again.' });
  }
});

router.post('/refresh', async (req, res) => {
  try {
    const { refresh_token } = req.body;
    if (!refresh_token) return res.status(400).json({ error: 'Refresh token required' });
    const decoded = jwt.verify(refresh_token, JWT_SECRET);
    // Only a refresh token can be refreshed (an access token can't renew itself forever).
    if (decoded.type !== 'refresh') return res.status(401).json({ error: 'Invalid refresh token' });
    const { data: user } = await supabase.from('users').select('id').eq('id', decoded.sub || decoded.userId).single();
    if (!user) return res.status(401).json({ error: 'User not found' });
    const { accessToken, refreshToken } = makeTokens(user.id);
    res.json({ access_token: accessToken, refresh_token: refreshToken });
  } catch (err) {
    res.status(401).json({ error: 'Invalid refresh token' });
  }
});

router.delete('/logout', async (req, res) => {
  res.json({ success: true });
});


// POST /api/auth/check-duplicate — Check if email or phone already registered
router.post('/check-duplicate', async (req, res) => {
  try {
    const { type, value } = req.body;
    if (!type || !value) return res.status(400).json({ error: 'type and value required' });

    if (type === 'email') {
      const { data } = await supabase
        .from('users').select('id').eq('email', value.toLowerCase().trim()).maybeSingle();
      return res.json({ exists: !!data });
    }

    if (type === 'phone') {
      const { data } = await supabase
        .from('users').select('id').eq('phone', value.trim()).maybeSingle();
      return res.json({ exists: !!data });
    }

    res.status(400).json({ error: 'type must be email or phone' });
  } catch (err) {
    console.error('[check-duplicate]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/auth/change-password
router.post('/change-password', verifyAuth, async (req, res) => {
  try {
    const { new_password } = req.body;
    if (!new_password || new_password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    const { error } = await supabase.auth.admin.updateUserById(req.userId, { password: new_password });
    if (error) throw error;
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/auth/admin-login — Email + password login for admins
router.post('/admin-login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });

    // Find admin user
    const { data: user } = await supabase
      .from('users')
      .select('id, full_name, email, phone, role, is_admin, admin_password_hash')
      .eq('email', email.trim().toLowerCase())
      .eq('is_admin', true)
      .single();

    if (!user) return res.status(401).json({ error: 'Invalid credentials' });

    // Check password
    const bcrypt = require('bcryptjs');
    if (!user.admin_password_hash) {
      return res.status(401).json({ error: 'Password not set. Contact system administrator.' });
    }
    // Handle both pgcrypto ($2a$) and bcryptjs ($2b$) hash formats
    let hash = user.admin_password_hash;
    if (hash.startsWith('$2a$')) hash = hash.replace('$2a$', '$2b$');
    const valid = await bcrypt.compare(password, hash);
    if (!valid) return res.status(401).json({ error: 'Invalid credentials' });

    // Re-hash with bcryptjs for future logins if needed
    if (user.admin_password_hash.startsWith('$2a$')) {
      const newHash = await bcrypt.hash(password, 12);
      await supabase.from('users').update({ admin_password_hash: newHash }).eq('id', user.id);
    }

    // Send OTP for 2FA
    const otp = await generateOTP('admin-' + user.id);
    if (twilioClient && user.phone) {
      try {
        await twilioClient.messages.create({
          body: `ConcordXpress Admin: Your verification code is ${otp}`,
          from: process.env.TWILIO_PHONE_NUMBER,
          to: user.phone,
        });
      } catch (e) { console.error('[Admin OTP SMS]', e.message); }
    }

    res.json({ requires_otp: true, message: 'Verification code sent' });
  } catch (err) {
    console.error('[Admin Login]', err);
    res.status(500).json({ error: 'Login failed' });
  }
});

// POST /api/auth/admin-verify — Verify OTP for admin 2FA
router.post('/admin-verify', async (req, res) => {
  try {
    const { email, otp } = req.body;
    if (!email || !otp) return res.status(400).json({ error: 'Email and code required' });

    const { data: user } = await supabase
      .from('users')
      .select('id, full_name, email, phone, role, is_admin, avatar_url')
      .eq('email', email.trim().toLowerCase())
      .eq('is_admin', true)
      .single();

    if (!user) return res.status(401).json({ error: 'Invalid credentials' });

    // Verify OTP (password was already verified in admin-login step)
    const stored = await getOTP('admin-' + user.id);
    if (!stored) return res.status(401).json({ error: 'Invalid verification code' });
    // 5 wrong tries kill the code (audit 2026-12-30: no attempt limit)
    if ((stored.attempts || 0) >= 5) { await deleteOTP('admin-' + user.id); return res.status(401).json({ error: 'Too many attempts. Sign in again.' }); }
    if (stored.otp !== otp) {
      await supabase.from('otp_store').update({ attempts: (stored.attempts || 0) + 1 }).eq('key', 'admin-' + user.id);
      return res.status(401).json({ error: 'Invalid verification code' });
    }
    if (new Date(stored.expires) < new Date()) return res.status(401).json({ error: 'Code expired' });
    await deleteOTP('admin-' + user.id);

    // Generate tokens
    const access_token = jwt.sign({ userId: user.id, role: 'admin' }, JWT_SECRET, { expiresIn: '4h' });
    const refresh_token = jwt.sign({ userId: user.id, type: 'refresh' }, JWT_SECRET, { expiresIn: '7d' });

    res.json({
      access_token,
      refresh_token,
      user: {
        id: user.id,
        full_name: user.full_name,
        email: user.email,
        phone: user.phone,
        role: user.role,
        is_admin: true,
        avatar_url: user.avatar_url,
      },
    });
  } catch (err) {
    console.error('[Admin Verify]', err);
    res.status(500).json({ error: 'Verification failed' });
  }
});

// POST /api/auth/set-admin-password — Set password for admin account (one-time setup)
router.post('/set-admin-password', verifyAuth, async (req, res) => {
  try {
    const { password } = req.body;
    if (!password || password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });

    // Verify caller is admin
    const { data: user } = await supabase.from('users').select('is_admin').eq('id', req.userId).single();
    if (!user?.is_admin) return res.status(403).json({ error: 'Not authorized' });

    const bcrypt = require('bcryptjs');
    const hash = await bcrypt.hash(password, 12);
    await supabase.from('users').update({ admin_password_hash: hash }).eq('id', req.userId);

    res.json({ success: true, message: 'Admin password set' });
  } catch (err) {
    console.error('[Set Admin Password]', err);
    res.status(500).json({ error: 'Failed to set password' });
  }
});

module.exports = router;

// POST /api/auth/extract-intent — Voice search intent extraction
const { parseIntent, CITY_IDS } = require('../lib/intentParse');
router.post('/extract-intent', async (req, res) => {
  const { text, userCity } = req.body;
  if (!text) return res.status(400).json({ error: 'text required' });

  const today     = new Date();
  const todayStr  = today.toISOString().split('T')[0];
  const dayNames  = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
  const todayName = dayNames[today.getDay()];
  const tomorrow  = new Date(today.getTime() + 86400000).toISOString().split('T')[0];

  try {
    const Anthropic = require('@anthropic-ai/sdk');
    const client    = new Anthropic.default({ apiKey: process.env.ANTHROPIC_API_KEY });

    const message = await client.messages.create({
      model:      'claude-haiku-4-5-20251001',
      max_tokens: 200,
      system:     `You extract travel intent for a Canadian carpooling app. Today is ${todayName} ${todayStr}. Tomorrow is ${tomorrow}. User home city: ${userCity || 'ottawa'}. City ids (use exactly these): ${CITY_IDS.join(', ')}. Respond ONLY with JSON: {"from_city": string|null, "to_city": string|null, "date": "YYYY-MM-DD"|null, "seats": number|null, "priority": "time"|"price"|"comfort"|null}. RULES: "tomorrow" = ${tomorrow}. Day names = next occurrence. "today" = ${todayStr}. "2 seats"/"two people"/"two seats" = seats:2. "3 seats"/"three" = seats:3. cheapest/cheap/budget = price. fastest/early = time. best/comfortable = comfort. "the 6ix"/toronto/TO = toronto. MTL/montreal = montreal. YOW/ottawa = ottawa. ALWAYS extract seats when a number is mentioned. ALWAYS extract date when today/tomorrow/day name mentioned.`,
      messages:   [{ role: 'user', content: text }],
    });

    const raw    = message.content?.find(b => b.type === 'text')?.text || '{}';
    const clean  = raw.replace(/```json|```/g, '').trim();
    const parsed = JSON.parse(clean);
    res.json({ intent: parsed, source: 'ai' });
  } catch (err) {
    // AI unavailable (e.g. no API credits) — never lose the search: parse it ourselves.
    console.error('[extract-intent] AI failed, using parser:', err?.status || '', String(err?.message || err).slice(0, 160));
    res.json({ intent: parseIntent(text, userCity), source: 'parser' });
  }
});
