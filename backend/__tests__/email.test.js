/** What actually goes out by email, with the email provider mocked (nothing is sent). */
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://localhost:5432/officehours_test';
process.env.RESEND_API_KEY = 'fake-key-for-tests';

const mockSend = jest.fn().mockResolvedValue({ data: { id: '1' } });
jest.mock('resend', () => ({ Resend: jest.fn(() => ({ emails: { send: mockSend } })) }));

const request = require('supertest');
const app = require('../server');
const { pool, initializeDatabase } = require('../models/database');

const email = 'markup@mail.local';
const clean = async () => {
  await pool.query('DELETE FROM password_resets WHERE user_id IN (SELECT id FROM users WHERE email = $1)', [email]);
  await pool.query('DELETE FROM email_verifications WHERE user_id IN (SELECT id FROM users WHERE email = $1)', [email]);
  await pool.query('DELETE FROM users WHERE email = $1', [email]);
};
beforeAll(async () => { await initializeDatabase(); await clean(); });
afterAll(async () => { await clean(); await pool.end(); });
beforeEach(() => mockSend.mockClear());

test('a name with markup is escaped in sign-up and reset emails, and the reset code is never logged', async () => {
  const log = jest.spyOn(console, 'log').mockImplementation(() => {});
  try {
    const name = '<a href="https://evil.example">Click</a>';
    const r = await request(app).post('/api/auth/register').send({ email, password: 'long enough', first_name: name, last_name: 'X' });
    expect(r.status).toBe(201);
    await pool.query('UPDATE users SET is_active = 1, email_verified = 1 WHERE email = $1', [email]);

    const { temp_token } = (await request(app).post('/api/password-reset/request').send({ email })).body;
    await request(app).post('/api/password-reset/send-code').send({ temp_token, method: 'email' });

    expect(mockSend).toHaveBeenCalledTimes(2);
    for (const [mail] of mockSend.mock.calls) {
      expect(mail.html).not.toContain('<a href="https://evil.example">');
      expect(mail.html).toContain('&lt;a href=');
    }
    const { rows } = await pool.query('SELECT code FROM password_resets WHERE temp_token = $1', [temp_token]);
    expect(rows[0].code).toMatch(/^\d{6}$/);
    expect(JSON.stringify(log.mock.calls)).not.toContain(rows[0].code);
  } finally {
    log.mockRestore();
  }
});

test('unknown and demo addresses get no reset email', async () => {
  for (const address of ['nobody@mail.local', 'student@university.edu']) {
    const { temp_token } = (await request(app).post('/api/password-reset/request').send({ email: address })).body;
    expect((await request(app).post('/api/password-reset/send-code').send({ temp_token, method: 'email' })).status).toBe(200);
  }
  expect(mockSend).not.toHaveBeenCalled();
});
