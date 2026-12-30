const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { initializeDatabase } = require('./models/database');
const { PgRateStore } = require('./utils/rateLimitStore');

const app = express();
const PORT = process.env.PORT || 3001;

// Trust the platform proxy (Vercel) so rate limiting sees real client IPs
app.set('trust proxy', 1);

// Security middleware
app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" }
}));

// CORS configuration
const corsOrigins = process.env.CORS_ORIGIN 
  ? process.env.CORS_ORIGIN.split(',').map(o => o.trim())
  : ['http://localhost:3000'];

app.use(cors({
  origin: corsOrigins,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

// Rate limiting — general API
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'test' ? 100000 : 100,   // tests make many requests from one IP
  message: { error: 'Too many requests, please try again later.' }
});
app.use('/api/', limiter);

// Body parser
app.use(express.json({ limit: '100kb' }));   // the largest real request is a 200-slot bulk create
app.use(express.urlencoded({ extended: true }));

// Health check
app.get('/api/health', (req, res) => {
  res.json({ 
    status: 'healthy', 
    timestamp: new Date().toISOString(),
    version: '2.1.0'
  });
});

// Run migrations/seed once per instance before serving any DB-backed route
let dbReady;
app.use((req, res, next) => {
  dbReady = dbReady || initializeDatabase();
  dbReady.then(() => next()).catch((err) => { dbReady = null; next(err); });
});

// Stricter limits for sign-in, passwords and codes. Counted in Postgres (so they hold across serverless
// instances), which is why they sit after the database is ready.
const strictLimit = (prefix, max, options = {}) => rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'test' ? Number(process.env.TEST_STRICT_LIMIT) || 100000 : max,
  store: new PgRateStore(prefix),
  message: { error: 'Too many attempts. Please wait 15 minutes and try again.' },
  ...options
});
// Only failed tries count here, so a classroom sharing one IP address can still sign in
app.use(['/api/auth/login', '/api/auth/password', '/api/auth/account'],
  strictLimit('login', 20, { skipSuccessfulRequests: true }));
app.use([
  '/api/auth/register', '/api/auth/resend-verification', '/api/auth/verify-email', '/api/auth/setup-password',
  '/api/password-reset'
], strictLimit('auth', 40));
// Per target, whatever the IP: limits emails sent to one address and guesses at one code
const perTarget = (prefix, field, max) => strictLimit(prefix, max, {
  keyGenerator: (req) => String(req.body?.[field] || req.ip).trim().toLowerCase()
});
app.use('/api/password-reset/request', perTarget('reset-email', 'email', 5));
app.use('/api/password-reset/send-code', perTarget('reset-send', 'temp_token', 5));
app.use('/api/auth/resend-verification', perTarget('verify-send', 'verification_token', 5));
app.use('/api/auth/verify-email', perTarget('verify-try', 'verification_token', 10));

// Routes
app.use('/api/auth', require('./routes/auth'));
app.use('/api/password-reset', require('./routes/passwordReset'));
app.use('/api/slots', require('./routes/slots'));
app.use('/api/appointments', require('./routes/appointments'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/recurring', require('./routes/recurring'));
app.use('/api/waitlist', require('./routes/waitlist'));

// Error handler
app.use((err, req, res, next) => {
  if (err.status >= 400 && err.status < 500) {   // malformed or oversized body
    return res.status(err.status).json({ error: err.status === 413 ? 'Request too large' : 'Bad request' });
  }
  console.error('Server error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Local development: start a server. On Vercel the exported app is the handler.
if (require.main === module && !process.env.VERCEL) {
  initializeDatabase().then(() => {
    app.listen(PORT, '0.0.0.0', () => console.log(`Office Hours API listening on http://localhost:${PORT}`));
  });
}

module.exports = app;
