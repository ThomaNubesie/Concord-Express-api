require('dotenv').config();
const express   = require('express');
const cors      = require('cors');
const helmet    = require('helmet');
const morgan    = require('morgan');
const rateLimit = require('express-rate-limit');

const app = express();

app.set("trust proxy", 1);

app.use(helmet({
  contentSecurityPolicy: process.env.NODE_ENV === 'production' ? undefined : false,
  crossOriginEmbedderPolicy: false,
}));

// Force HTTPS in production
if (process.env.NODE_ENV === 'production') {
  app.use((req, res, next) => {
    if (req.headers['x-forwarded-proto'] !== 'https') {
      return res.redirect('https://' + req.headers.host + req.url);
    }
    next();
  });
}
// Allowed browser origins in production. Includes the real site
// (concordexpress.ca, with the "e") + www, both spellings as a safety net, and
// any FRONTEND_URL override (comma-separated).
const ALLOWED_ORIGINS = new Set([
  'https://concordexpress.ca', 'https://www.concordexpress.ca',
  'https://concordxpress.ca',  'https://www.concordxpress.ca',
  ...(process.env.FRONTEND_URL ? process.env.FRONTEND_URL.split(',').map((s) => s.trim()) : []),
]);
app.use(cors({
  origin: process.env.NODE_ENV === 'production'
    ? (origin, cb) => cb(null, !origin || ALLOWED_ORIGINS.has(origin))
    : '*',
  credentials: true,
}));
morgan.token('safe-url', (req) => String(req.originalUrl || req.url).replace(/([?&](key|t|token)=)[^&]*/gi, '$1[redacted]'));
app.use(morgan(':remote-addr - :remote-user [:date[clf]] ":method :safe-url HTTP/:http-version" :status :res[content-length] ":referrer" ":user-agent"'));
// Stripe webhooks need the raw body for the signature check — don't JSON-parse them here (found 2026-12-30:
// every webhook signature check was failing because the body was already parsed).
const jsonParser = express.json({ limit: '1mb' });
app.use((req, res, next) => (req.originalUrl.startsWith('/api/payments/webhook') || req.originalUrl.startsWith('/api/webhooks/stripe')) ? next() : jsonParser(req, res, next));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Sanitize all incoming request bodies
const { sanitizeBody } = require('./lib/sanitize');
app.use((req, res, next) => {
  if (req.body && typeof req.body === 'object') {
    req.body = sanitizeBody(req.body);
  }
  next();
});
app.use('/api/bookings', rateLimit({ windowMs: 60000, max: 30, message: { error: 'Too many requests' } }));
app.use('/api/auth',     rateLimit({ windowMs: 60000, max: 20, message: { error: 'Too many requests' } }));

// AI endpoints cost money per call — tight per-IP limits (audit 2026-12-30: they need no login)
app.use('/api/auth/extract-intent', rateLimit({ windowMs: 10 * 60 * 1000, max: 30, message: { error: 'Too many requests' } }));
app.use('/api/users/translate', rateLimit({ windowMs: 60 * 60 * 1000, max: 20, message: { error: 'Too many requests' } }));
// 1500 / 15 min: the current store app polls every 8 s (one call per booking), which tripped 500 for normal users.
const limiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 1500, message: { error: 'Too many requests' } });
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, message: { error: 'Too many login attempts. Please wait 15 minutes.' } });
app.use('/api/auth/send-otp', authLimiter);
app.use('/api/auth/verify-otp', authLimiter);
app.use('/api/', limiter);
app.use('/api/payments/webhook', express.raw({ type: 'application/json' }));

app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'ConcordXpress API', version: '1.0.0', timestamp: new Date().toISOString() });
});

app.get('/health/deep', async (req, res) => {
  const checks = { api: 'ok', database: 'unknown', timestamp: new Date().toISOString() };
  try {
    const { error } = await require('./lib/supabase').from('users').select('id').limit(1);
    checks.database = error ? 'error: ' + error.message : 'ok';
  } catch (e) { checks.database = 'error: ' + e.message; }
  const allOk = checks.database === 'ok';
  res.status(allOk ? 200 : 503).json({
    status: allOk ? 'ok' : 'degraded',
    service: 'ConcordXpress API',
    version: '1.0.0',
    ...checks,
    uptime: Math.floor(process.uptime()) + 's',
    memory: Math.round(process.memoryUsage().rss / 1024 / 1024) + 'MB',
  });
});

const loadRoute = (path, file) => {
  try { app.use(path, require(file)); console.log('✅ ' + path); }
  catch (err) { console.error('❌ ' + path + ': ' + err.message); }
};

loadRoute('/api/auth',          './routes/auth');
loadRoute('/api/users',         './routes/users');
loadRoute('/api/trips',         './routes/trips');
loadRoute('/api/routes',        './routes/routes');
loadRoute('/api/bookings',      './routes/bookings');
loadRoute('/api/interac',       './routes/interac');
app.use('/api/events', rateLimit({ windowMs: 60000, max: 60, message: { error: 'Too many requests' } }));
loadRoute('/api/events',        './routes/events');
loadRoute('/api/licensing',     './routes/licensing');
loadRoute('/api/driver/subscription', './routes/subscription');
// Live-trip share links: authenticated creation + public page/data (rate-limited).
try {
  const track = require('./routes/track');
  app.use('/api/track', rateLimit({ windowMs: 60000, max: 20, message: { error: 'Too many requests' } }), track.api);
  app.use('/track', rateLimit({ windowMs: 60000, max: 120, message: { error: 'Too many requests' } }), track.pub);
  console.log('✅ /track');
} catch (err) { console.error('❌ /track: ' + err.message); }
loadRoute('/api/payments',      './routes/payments');
loadRoute('/api/messages',      './routes/messages');
loadRoute('/api/ratings',       './routes/ratings');
loadRoute('/api/disputes',      './routes/disputes');
loadRoute('/api/notifications', './routes/notifications');
loadRoute('/api/driver',        './routes/driver');
// Driver document review (admins only), used by the web admin
app.use('/api/admin/driver-docs', rateLimit({ windowMs: 60000, max: 120, message: { error: 'Too many requests' } }), require('./routes/adminDocs').api);
loadRoute('/api/packages',      './routes/packages');
loadRoute('/api/assistant',     './routes/assistant');
loadRoute('/api/loyalty',         './routes/loyalty');
loadRoute('/api/tax-documents',  './routes/tax-documents');
loadRoute('/api',                './routes/agents');

app.use((req, res) => res.status(404).json({ error: 'Route not found' }));
app.use((err, req, res, next) => {
  console.error('[ERROR]', new Date().toISOString(), req.method, req.path, err.message);
  const status = err.status || 500;
  const message = process.env.NODE_ENV === 'production' && status === 500
    ? 'Internal server error'
    : err.message || 'Internal server error';
  res.status(status).json({ error: message });
});

const PORT = process.env.PORT || 3000;
const server = app.listen(PORT, "0.0.0.0", () => {
  console.log('🍁 ConcordXpress API running on port ' + PORT);
  console.log('   Environment: ' + process.env.NODE_ENV);
  console.log('   Supabase:    ' + process.env.SUPABASE_URL);

  // Start trip departure reminder scheduler
  const { startTripReminders } = require('./lib/tripReminders');
  startTripReminders();

  // Settle Stripe holds/refunds for system-cancelled bookings (no-show / unapproved)
  const { startNoshowRefunds } = require('./lib/noshowRefunds');
  startNoshowRefunds();
});

module.exports = app;
// redeploy Tue Mar 31 11:37:29 EDT 2026


// Graceful shutdown
const shutdown = (signal) => {
  console.log('[Server] ' + signal + ' received. Shutting down gracefully...');
  server.close(() => {
    console.log('[Server] HTTP server closed');
    process.exit(0);
  });
  // Force exit after 10 seconds
  setTimeout(() => {
    console.error('[Server] Forced shutdown after 10s timeout');
    process.exit(1);
  }, 10000);
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (reason) => {
  console.error('[UNHANDLED REJECTION]', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[UNCAUGHT EXCEPTION]', err);
  shutdown('uncaughtException');
});
