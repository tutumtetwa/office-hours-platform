const crypto = require('crypto');
const { pool } = require('../models/database');

// express-rate-limit counts in memory by default. On serverless every instance has its own memory, so
// those counts reset constantly. The limits that protect passwords and codes are counted in Postgres.
// Keys are hashed, so no email address or token is stored in the table.
class PgRateStore {
  constructor(prefix) {
    this.prefix = prefix;
  }

  init(options) {
    this.windowMs = options.windowMs;
  }

  id(key) {
    return `${this.prefix}:${crypto.createHash('sha256').update(String(key)).digest('hex')}`;
  }

  async increment(key) {
    const { rows } = await pool.query(
      `INSERT INTO rate_limits (key, hits, reset_at) VALUES ($1, 1, NOW() + $2 * INTERVAL '1 millisecond')
       ON CONFLICT (key) DO UPDATE SET
         hits = CASE WHEN rate_limits.reset_at <= NOW() THEN 1 ELSE rate_limits.hits + 1 END,
         reset_at = CASE WHEN rate_limits.reset_at <= NOW() THEN EXCLUDED.reset_at ELSE rate_limits.reset_at END
       RETURNING hits, reset_at`,
      [this.id(key), this.windowMs]
    );
    return { totalHits: rows[0].hits, resetTime: rows[0].reset_at };
  }

  async decrement(key) {
    await pool.query('UPDATE rate_limits SET hits = GREATEST(hits - 1, 0) WHERE key = $1', [this.id(key)]);
  }

  async resetKey(key) {
    await pool.query('DELETE FROM rate_limits WHERE key = $1', [this.id(key)]);
  }
}

module.exports = { PgRateStore };
