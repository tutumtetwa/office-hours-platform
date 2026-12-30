/**
 * API tests against a real local Postgres database (set TEST_DATABASE_URL, default
 * postgres://localhost:5432/officehours_test). Users are inserted directly and signed
 * in with tokens made the same way the real login makes them.
 */
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://localhost:5432/officehours_test';
delete process.env.RESEND_API_KEY;

const request = require('supertest');
const jwt = require('jsonwebtoken');
const { v4: uuid } = require('uuid');
const app = require('../server');
const { pool, initializeDatabase } = require('../models/database');
const { nowLocal } = require('../utils/time');

const users = {};
const token = (u) => 'Bearer ' + jwt.sign({ userId: u.id, email: u.email, role: u.role }, 'test-secret');
const api = (method, path, u) => request(app)[method](path).set('Authorization', token(u));

function dayOffset(n) {
  const [y, m, d] = nowLocal().date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

async function makeUser(name, role) {
  const u = { id: uuid(), email: `${name}@test.local`, role };
  await pool.query(
    "INSERT INTO users (id, email, password, first_name, last_name, role, is_active) VALUES ($1, $2, 'x', $3, 'Test', $4, 1)",
    [u.id, u.email, name, role]
  );
  users[name] = u;
  return u;
}

let slotCounter = 0;
async function makeSlot(instructor, date = dayOffset(2), start, end) {
  // Default times are unique per call, since an instructor can't have two slots at the same start
  if (!start) {
    const n = slotCounter++;                       // 5-minute steps from 06:00: unique for 150+ calls
    const mins = 6 * 60 + n * 5;
    start = `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
    end = `${String(Math.floor((mins + 4) / 60)).padStart(2, '0')}:${String((mins + 4) % 60).padStart(2, '0')}`;
  }
  const id = uuid();
  await pool.query(
    'INSERT INTO availability_slots (id, instructor_id, date, start_time, end_time, location) VALUES ($1, $2, $3, $4, $5, $6)',
    [id, instructor.id, date, start, end, 'Room 101']
  );
  return id;
}

beforeAll(async () => {
  await initializeDatabase();
  await pool.query("DELETE FROM waitlist WHERE student_id IN (SELECT id FROM users WHERE email LIKE '%@test.local')");
  await pool.query("DELETE FROM appointments WHERE student_id IN (SELECT id FROM users WHERE email LIKE '%@test.local')");
  await pool.query("DELETE FROM availability_slots WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE '%@test.local')");
  await pool.query("DELETE FROM notifications WHERE user_id IN (SELECT id FROM users WHERE email LIKE '%@test.local')");
  await pool.query("DELETE FROM audit_logs WHERE user_id IN (SELECT id FROM users WHERE email LIKE '%@test.local')");
  await pool.query("DELETE FROM users WHERE email LIKE '%@test.local'");
  await makeUser('prof', 'instructor');
  await makeUser('prof2', 'instructor');
  for (let i = 0; i < 8; i++) await makeUser(`stu${i}`, 'student');
});

afterAll(() => pool.end());

describe('booking', () => {
  test('only one of many simultaneous bookings of a slot succeeds (no double-booking)', async () => {
    const slot = await makeSlot(users.prof);
    const results = await Promise.all(
      [0, 1, 2, 3, 4, 5, 6, 7].map((i) => api('post', '/api/appointments/book', users[`stu${i}`]).send({ slot_id: slot }))
    );
    const codes = results.map((r) => r.status).sort();
    expect(codes.filter((c) => c === 201)).toHaveLength(1);
    expect(codes.filter((c) => c === 409)).toHaveLength(7);
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM appointments WHERE slot_id = $1 AND status = 'scheduled'", [slot]);
    expect(rows[0].n).toBe(1);
  });

  test('the database itself refuses a second active booking for the same slot', async () => {
    const slot = await makeSlot(users.prof, dayOffset(14));
    const insert = (student) => pool.query(
      "INSERT INTO appointments (id, slot_id, student_id, instructor_id, date, start_time, end_time, status) VALUES ($1, $2, $3, $4, $5, '19:00', '19:30', 'scheduled')",
      [uuid(), slot, student.id, users.prof.id, dayOffset(14)]
    );
    await insert(users.stu6);
    await expect(insert(users.stu7)).rejects.toMatchObject({ code: '23505' });
  });

  test('a cancelled slot can be booked again', async () => {
    const slot = await makeSlot(users.prof, dayOffset(3));
    const first = await api('post', '/api/appointments/book', users.stu0).send({ slot_id: slot });
    expect(first.status).toBe(201);
    expect((await api('post', `/api/appointments/${first.body.appointment.id}/cancel`, users.stu0).send({})).status).toBe(200);
    expect((await api('post', '/api/appointments/book', users.stu1).send({ slot_id: slot })).status).toBe(201);
  });

  test('past slots cannot be booked', async () => {
    const slot = await makeSlot(users.prof, dayOffset(-1));
    const r = await api('post', '/api/appointments/book', users.stu2).send({ slot_id: slot });
    expect(r.status).toBe(400);
  });

  test('a student cannot hold two overlapping appointments', async () => {
    const a = await makeSlot(users.prof, dayOffset(4), '13:00', '13:30');
    const b = await makeSlot(users.prof2, dayOffset(4), '13:15', '13:45');
    expect((await api('post', '/api/appointments/book', users.stu3).send({ slot_id: a })).status).toBe(201);
    expect((await api('post', '/api/appointments/book', users.stu3).send({ slot_id: b })).status).toBe(409);
  });

  test('back-to-back appointments are not a conflict', async () => {
    const a = await makeSlot(users.prof, dayOffset(5), '11:00', '11:30');   // not a time the demo seeding also uses
    const b = await makeSlot(users.prof2, dayOffset(5), '11:30', '12:00');
    expect((await api('post', '/api/appointments/book', users.stu4).send({ slot_id: a })).status).toBe(201);
    expect((await api('post', '/api/appointments/book', users.stu4).send({ slot_id: b })).status).toBe(201);
  });

  test("students can't see or cancel someone else's appointment", async () => {
    const slot = await makeSlot(users.prof, dayOffset(6));
    const booked = await api('post', '/api/appointments/book', users.stu5).send({ slot_id: slot });
    const id = booked.body.appointment.id;
    expect((await api('get', `/api/appointments/${id}`, users.stu6)).status).toBe(404);
    expect((await api('post', `/api/appointments/${id}/cancel`, users.stu6).send({})).status).toBe(403);
  });

  test('only scheduled appointments can be marked completed', async () => {
    const slot = await makeSlot(users.prof, dayOffset(7));
    const booked = await api('post', '/api/appointments/book', users.stu6).send({ slot_id: slot });
    const id = booked.body.appointment.id;
    await api('post', `/api/appointments/${id}/cancel`, users.stu6).send({});
    expect((await api('post', `/api/appointments/${id}/complete`, users.prof).send({ status: 'completed' })).status).toBe(404);
  });
});

describe('waitlist', () => {
  test('joining twice is rejected, and a cancellation notifies the first in line', async () => {
    const slot = await makeSlot(users.prof, dayOffset(8));
    const booked = await api('post', '/api/appointments/book', users.stu0).send({ slot_id: slot });
    expect((await api('post', '/api/waitlist/join', users.stu1).send({ slot_id: slot })).status).toBe(201);
    expect((await api('post', '/api/waitlist/join', users.stu1).send({ slot_id: slot })).status).toBe(409);
    await api('post', `/api/appointments/${booked.body.appointment.id}/cancel`, users.stu0).send({});
    const { rows } = await pool.query('SELECT notified FROM waitlist WHERE slot_id = $1 AND student_id = $2', [slot, users.stu1.id]);
    expect(rows[0].notified).toBe(1);
  });

  test('you can only waitlist a slot that is already booked', async () => {
    const slot = await makeSlot(users.prof, dayOffset(9));
    expect((await api('post', '/api/waitlist/join', users.stu2).send({ slot_id: slot })).status).toBe(400);
  });
});

describe('slots', () => {
  test('students cannot create slots', async () => {
    const r = await api('post', '/api/slots', users.stu0).send({ date: dayOffset(10), start_time: '10:00', end_time: '10:30' });
    expect(r.status).toBe(403);
  });

  test('end time must be after start time, and bad input is rejected without leaking internals', async () => {
    const bad = await api('post', '/api/slots', users.prof).send({ date: dayOffset(10), start_time: '11:00', end_time: '10:00' });
    expect(bad.status).toBe(400);
    const junk = await api('post', '/api/slots', users.prof).send({ date: 'tomorrow', start_time: '10:00', end_time: '10:30' });
    expect(junk.status).toBe(400);
    expect(JSON.stringify(junk.body)).not.toMatch(/syntax|postgres|relation/i);
  });

  test('duplicate slots are rejected, and bulk create skips them', async () => {
    const date = dayOffset(11);
    expect((await api('post', '/api/slots', users.prof).send({ date, start_time: '15:00', end_time: '15:30' })).status).toBe(201);
    expect((await api('post', '/api/slots', users.prof).send({ date, start_time: '15:00', end_time: '15:30' })).status).toBe(409);
    const bulk = await api('post', '/api/slots/bulk', users.prof).send({ slots: [
      { date, start_time: '15:00', end_time: '15:30' }, { date, start_time: '16:00', end_time: '16:30' },
    ] });
    expect(bulk.body.slots_created).toBe(1);
  });

  test('bulk create rejects oversized or malformed requests', async () => {
    const many = Array.from({ length: 201 }, () => ({ date: dayOffset(12), start_time: '10:00', end_time: '10:30' }));
    expect((await api('post', '/api/slots/bulk', users.prof).send({ slots: many })).status).toBe(400);
    expect((await api('post', '/api/slots/bulk', users.prof).send({ slots: 'nope' })).status).toBe(400);
  });

  test("an instructor can't delete another instructor's slot", async () => {
    const slot = await makeSlot(users.prof2, dayOffset(13));
    expect((await api('delete', `/api/slots/${slot}`, users.prof)).status).toBe(404);
  });
});

describe('accounts', () => {
  test('self sign-up cannot create an instructor account', async () => {
    const r = await request(app).post('/api/auth/register').send({
      email: 'sneaky@test.local', password: 'Str0ng!Passw0rd', first_name: 'Sneaky', last_name: 'Test', role: 'instructor',
    });
    expect(r.status).toBe(403);
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM users WHERE email = 'sneaky@test.local'");
    expect(rows[0].n).toBe(0);
  });

  test('a password-reset code dies after 5 wrong guesses', async () => {
    const tempToken = 'tok-' + uuid();
    await pool.query(
      `INSERT INTO password_resets (id, user_id, temp_token, code, code_sent_at, expires_at, created_at)
       VALUES ($1, $2, $3, '123456', NOW(), NOW() + INTERVAL '10 minutes', NOW())`,
      [uuid(), users.stu7.id, tempToken]
    );
    for (let i = 0; i < 5; i++) {
      expect((await request(app).post('/api/password-reset/verify-code').send({ temp_token: tempToken, code: '000000' })).status).toBe(400);
    }
    // Even the right code no longer works
    const right = await request(app).post('/api/password-reset/verify-code').send({ temp_token: tempToken, code: '123456' });
    expect(right.status).toBe(400);
  });
});

