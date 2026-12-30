/** Security regressions: sessions, password reset, invites, demo accounts, recurring limits and rate limits. */
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://localhost:5432/officehours_test';
delete process.env.RESEND_API_KEY;
delete process.env.TEST_STRICT_LIMIT;

const request = require('supertest');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { v4: uuid } = require('uuid');
const app = require('../server');
const { pool, initializeDatabase } = require('../models/database');

const PASSWORD = 'correct horse 1';
const LIKE = "email LIKE '%@sec.local'";
let n = 0;

async function makeUser(role = 'student', extra = {}) {
  const u = { id: uuid(), email: `user${n++}@sec.local`, role, is_active: 1, email_verified: 1, must_change_password: 0, ...extra };
  await pool.query(
    `INSERT INTO users (id, email, password, first_name, last_name, role, is_active, email_verified, must_change_password)
     VALUES ($1, $2, $3, 'Sec', 'Test', $4, $5, $6, $7)`,
    [u.id, u.email, bcrypt.hashSync(PASSWORD, 4), role, u.is_active, u.email_verified, u.must_change_password]
  );
  return u;
}
const tokenFor = (u, options = {}) => jwt.sign({ userId: u.id, email: u.email, role: u.role }, 'test-secret', options);
const call = (method, path, token) => request(app)[method](path).set('Authorization', `Bearer ${token}`);
const post = (path, body) => request(app).post(path).send(body);

async function clean() {
  const ids = `(SELECT id FROM users WHERE ${LIKE})`;
  await pool.query(`DELETE FROM availability_slots WHERE instructor_id IN ${ids}`);
  await pool.query(`DELETE FROM recurring_patterns WHERE instructor_id IN ${ids}`);
  await pool.query(`DELETE FROM password_resets WHERE user_id IN ${ids}`);
  await pool.query(`DELETE FROM email_verifications WHERE user_id IN ${ids}`);
  await pool.query(`DELETE FROM audit_logs WHERE user_id IN ${ids}`);
  await pool.query(`DELETE FROM users WHERE ${LIKE}`);
}

beforeAll(async () => { await initializeDatabase(); await clean(); });
afterAll(async () => { await clean(); await pool.end(); });

describe('sessions', () => {
  test('only HS256 tokens are accepted', async () => {
    const u = await makeUser();
    expect((await call('get', '/api/auth/me', tokenFor(u))).status).toBe(200);
    expect((await call('get', '/api/auth/me', tokenFor(u, { algorithm: 'HS512' }))).status).toBe(401);
    const none = jwt.sign({ userId: u.id, role: 'admin' }, '', { algorithm: 'none' });
    expect((await call('get', '/api/auth/me', none)).status).toBe(401);
  });

  test('a deactivated account loses access right away', async () => {
    const u = await makeUser();
    const admin = await makeUser('admin');
    expect((await call('post', `/api/admin/users/${u.id}/deactivate`, tokenFor(admin))).status).toBe(200);
    expect((await call('get', '/api/auth/me', tokenFor(u))).status).toBe(401);
  });

  test('the role comes from the database, not from an old token', async () => {
    const u = await makeUser('student');
    expect((await call('get', '/api/admin/users', tokenFor({ ...u, role: 'admin' }))).status).toBe(403);
  });

  test('changing the password ends older sessions and returns a working token', async () => {
    const u = await makeUser();
    const old = (await post('/api/auth/login', { email: u.email, password: PASSWORD })).body.token;
    const r = await call('put', '/api/auth/password', old).send({ current_password: PASSWORD, new_password: 'another long one' });
    expect(r.status).toBe(200);
    expect((await call('get', '/api/auth/me', old)).status).toBe(401);
    expect((await call('get', '/api/auth/me', r.body.token)).status).toBe(200);
  });
});

describe('password reset', () => {
  const startReset = async (u) => {
    const { temp_token } = (await post('/api/password-reset/request', { email: u.email })).body;
    await post('/api/password-reset/send-code', { temp_token, method: 'email' });
    const { rows } = await pool.query('SELECT code FROM password_resets WHERE temp_token = $1', [temp_token]);
    return { temp_token, code: rows[0].code };
  };

  test('works end to end, once per code, and ends older sessions', async () => {
    const u = await makeUser();
    const { temp_token, code } = await startReset({ email: u.email.toUpperCase() });
    const ok = await post('/api/password-reset/verify-code', { temp_token, code });
    expect(ok.status).toBe(200);
    expect((await post('/api/password-reset/verify-code', { temp_token, code })).status).toBe(400);
    const { reset_token } = ok.body;
    expect((await post('/api/password-reset/reset', { reset_token, new_password: 'brand new pass' })).status).toBe(200);
    expect((await post('/api/password-reset/reset', { reset_token, new_password: 'brand new pass' })).status).toBe(400);
    expect((await call('get', '/api/auth/me', tokenFor(u))).status).toBe(401);
    expect((await post('/api/auth/login', { email: u.email, password: 'brand new pass' })).status).toBe(200);
  });

  test('answers the same way whether or not the account exists', async () => {
    const u = await makeUser();
    const walk = async (email) => {
      const a = await post('/api/password-reset/request', { email });
      const b = await post('/api/password-reset/send-code', { temp_token: a.body.temp_token, method: 'email' });
      const c = await post('/api/password-reset/verify-code', { temp_token: a.body.temp_token, code: '000000' });
      return [a.status, Object.keys(a.body), a.body.message, a.body.methods.length, b.status, b.body, c.status, c.body];
    };
    expect(await walk('nobody@sec.local')).toEqual(await walk(u.email));
  });

  test('parallel guesses still stop at 5', async () => {
    const u = await makeUser();
    const { temp_token, code } = await startReset(u);
    await Promise.all(Array.from({ length: 20 }, () => post('/api/password-reset/verify-code', { temp_token, code: '000000' })));
    const { rows } = await pool.query('SELECT attempts FROM password_resets WHERE temp_token = $1', [temp_token]);
    expect(rows[0].attempts).toBe(5);
    expect((await post('/api/password-reset/verify-code', { temp_token, code })).status).toBe(400);
  });

  test('admin invites cannot be driven through the reset flow', async () => {
    const u = await makeUser('student', { email_verified: 0, must_change_password: 1 });
    const { setup_token } = (await post('/api/auth/login', { email: u.email, password: PASSWORD })).body;
    await post('/api/password-reset/send-code', { temp_token: 'setup', method: 'email' });
    for (let i = 0; i < 6; i++) await post('/api/password-reset/verify-code', { temp_token: 'setup', code: '000000' });
    const { rows } = await pool.query('SELECT code, attempts, expires_at > NOW() AS alive FROM password_resets WHERE user_id = $1', [u.id]);
    expect(rows[0]).toMatchObject({ code: null, attempts: 0, alive: true });
    expect((await post('/api/auth/setup-password', { setup_token, new_password: 'my own password' })).status).toBe(200);
  });
});

describe('admin-created accounts', () => {
  test('must set a new password before email verification can sign them in', async () => {
    const u = await makeUser('student', { email_verified: 0, must_change_password: 1 });
    const r = await post('/api/auth/login', { email: u.email, password: PASSWORD });
    expect(r.body.must_change_password).toBe(true);
    expect(r.body.verification_token).toBeUndefined();
  });

  test('deactivating a half set-up account cannot be undone by finishing setup', async () => {
    const admin = await makeUser('admin');
    const u = await makeUser('student', { email_verified: 0, must_change_password: 1 });
    const { setup_token } = (await post('/api/auth/login', { email: u.email, password: PASSWORD })).body;
    await call('post', `/api/admin/users/${u.id}/deactivate`, tokenFor(admin));
    expect((await post('/api/auth/setup-password', { setup_token, new_password: 'my own password' })).status).toBe(400);
    const login = await post('/api/auth/login', { email: u.email, password: PASSWORD });
    expect(login.status).toBe(403);
    expect(login.body.verification_token).toBeUndefined();
  });

  test('roles are validated, and admin actions are logged under the admin', async () => {
    const admin = await makeUser('admin');
    const u = await makeUser();
    const body = { first_name: 'A', last_name: 'B', department: null };
    expect((await call('put', `/api/admin/users/${u.id}`, tokenFor(admin)).send({ ...body, role: 'root' })).status).toBe(400);
    expect((await call('put', `/api/admin/users/${u.id}`, tokenFor(admin)).send({ ...body, role: 'instructor' })).status).toBe(200);
    const { rows } = await pool.query("SELECT ip_address FROM audit_logs WHERE user_id = $1 AND action = 'USER_UPDATED'", [admin.id]);
    expect(rows).toHaveLength(1);
  });
});

test('sign-up rejects malformed emails and non-text fields', async () => {
  const base = { email: 'fine@sec.local', password: 'long enough', first_name: 'A', last_name: 'B' };
  for (const bad of [{ email: 'a@b.co,c@d.co' }, { email: 'nope' }, { email: { a: 1 } }, { first_name: 'x'.repeat(101) }, { password: ['12345678'] }]) {
    expect((await post('/api/auth/register', { ...base, ...bad })).status).toBe(400);
  }
});

test('shared demo accounts cannot be changed, deleted or reset', async () => {
  const demo = (await pool.query("SELECT id, email, role FROM users WHERE email = 'student@university.edu'")).rows[0];
  const t = tokenFor(demo);
  expect((await call('put', '/api/auth/password', t).send({ current_password: 'student123', new_password: 'locked you out' })).status).toBe(403);
  expect((await call('put', '/api/auth/profile', t).send({ first_name: 'Rude' })).status).toBe(403);
  expect((await call('delete', '/api/auth/account', t).send({ password: 'student123' })).status).toBe(403);
  await post('/api/password-reset/request', { email: demo.email });
  expect((await pool.query('SELECT 1 FROM password_resets WHERE user_id = $1', [demo.id])).rows).toHaveLength(0);
});

describe('recurring patterns', () => {
  const pattern = { day_of_week: 1, start_time: '09:00', end_time: '12:00', slot_duration: 30, buffer_minutes: 5, start_date: '2026-01-05' };

  test('values that would loop forever or flood the database are rejected', async () => {
    const t = tokenFor(await makeUser('instructor'));
    for (const bad of [{ buffer_minutes: -30 }, { slot_duration: -5 }, { slot_duration: 1 }, { slot_duration: 'x' }, { day_of_week: 9 }, { end_time: '08:00' }, { end_date: 'later' }]) {
      const r = await call('post', '/api/recurring', t).send({ ...pattern, ...bad });
      expect([bad, r.status]).toEqual([bad, 400]);
    }
  });

  test('a far-away end date stops after a year', async () => {
    const u = await makeUser('instructor');
    const t = tokenFor(u);
    const r = await call('post', '/api/recurring', t).send({ ...pattern, end_date: '9999-12-31', generate_slots: true });
    expect(r.status).toBe(201);
    expect(r.body.slots_created).toBeGreaterThan(0);
    expect(r.body.slots_created).toBeLessThanOrEqual(5 * 53);
    expect((await call('post', `/api/recurring/${r.body.pattern_id}/generate`, t).send({ weeks_ahead: 1e9 })).status).toBe(400);
    expect((await call('put', `/api/recurring/${r.body.pattern_id}`, t).send({ buffer_minutes: -30 })).status).toBe(400);
  });
});

test('strict limits are counted in the database, per IP and per target', async () => {
  jest.resetModules();
  process.env.TEST_STRICT_LIMIT = '3';
  const limited = require('../server');
  const limitedPool = require('../models/database').pool;
  const tryLogin = () => request(limited).post('/api/auth/login').send({ email: 'nobody@sec.local', password: 'wrong wrong' });
  try {
    await limitedPool.query("DELETE FROM rate_limits WHERE key LIKE 'login:%'");
    for (let i = 0; i < 3; i++) expect((await tryLogin()).status).toBe(401);
    expect((await tryLogin()).status).toBe(429);
    const { rows } = await limitedPool.query("SELECT key, hits FROM rate_limits WHERE key LIKE 'login:%'");
    expect(rows).toHaveLength(1);
    expect(rows[0].key).toMatch(/^login:[0-9a-f]{64}$/);
  } finally {
    await limitedPool.query("DELETE FROM rate_limits");
    await limitedPool.end();
    delete process.env.TEST_STRICT_LIMIT;
  }
});

test('an oversized body gets a clean 413', async () => {
  const r = await post('/api/auth/login', { email: 'a'.repeat(200 * 1024), password: 'x' });
  expect(r.status).toBe(413);
  expect(r.body).toEqual({ error: 'Request too large' });
});
