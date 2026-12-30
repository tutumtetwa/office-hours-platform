const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { pool } = require('../models/database');

if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET must be set in production');
}
// Without JWT_SECRET (local development only) use a random key: a default written here would be public
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

// `tv` is the user's token_version. Changing or resetting the password raises it, which ends older sessions.
const signToken = (user) => jwt.sign(
  { userId: user.id, email: user.email, role: user.role, tv: user.token_version || 0 },
  JWT_SECRET,
  { algorithm: 'HS256', expiresIn: process.env.JWT_EXPIRES_IN || '24h' }
);

const authenticateToken = async (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Access token required' });
  }

  let claims;
  try {
    claims = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }

  try {
    // Read the account on every request, so deactivating, deleting or changing a role works right away
    const { rows } = await pool.query(
      'SELECT id, email, role, is_active, token_version FROM users WHERE id = $1',
      [claims.userId]
    );
    const user = rows[0];
    if (!user || !user.is_active || user.token_version !== (claims.tv || 0)) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    req.user = { userId: user.id, email: user.email, role: user.role };
  } catch (err) {
    return next(err);
  }
  next();
};

const authorize = (...roles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Access denied. Required role: ' + roles.join(' or ') });
    }
    
    next();
  };
};

module.exports = { authenticateToken, authorize, signToken };
