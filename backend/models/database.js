const { Pool, types } = require('pg');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');

// Return DATE columns as plain "YYYY-MM-DD" strings (not Date objects).
// By default pg parses DATE via new Date(val) → UTC midnight → timezone shift issues.
types.setTypeParser(1082, val => val);

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // Hosted Postgres (Neon) needs SSL; a local database does not
  ssl: process.env.DATABASE_URL && !/\/\/([^@/]*@)?(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL) ? true : false
});

// Simple query wrapper
const db = {
  query: (text, params) => pool.query(text, params),
  
  async get(sql, params = []) {
    const result = await pool.query(sql, params);
    return result.rows[0];
  },
  
  async all(sql, params = []) {
    const result = await pool.query(sql, params);
    return result.rows;
  },
  
  async run(sql, params = []) {
    const result = await pool.query(sql, params);
    return { changes: result.rowCount, lastID: result.rows[0]?.id };
  }
};

async function initializeDatabase() {
  try {
    // Create users table with phone_number and notification preferences
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id VARCHAR(255) PRIMARY KEY,
        email VARCHAR(255) UNIQUE NOT NULL,
        password VARCHAR(255) NOT NULL,
        first_name VARCHAR(255) NOT NULL,
        last_name VARCHAR(255) NOT NULL,
        phone_number VARCHAR(20),
        role VARCHAR(50) DEFAULT 'student',
        department VARCHAR(255),
        is_active INTEGER DEFAULT 1,
        email_notifications INTEGER DEFAULT 1,
        sms_notifications INTEGER DEFAULT 1,
        reminder_24h INTEGER DEFAULT 1,
        reminder_1h INTEGER DEFAULT 1,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        last_login TIMESTAMP
      )
    `);

    // Per-user email preferences used by /auth/me and /auth/profile
    await pool.query(`
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS email_booking_confirmation INTEGER DEFAULT 1,
        ADD COLUMN IF NOT EXISTS email_booking_reminder INTEGER DEFAULT 1,
        ADD COLUMN IF NOT EXISTS email_cancellation INTEGER DEFAULT 1
    `);

    // Raised on every password change; tokens signed with an older value stop working
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0');

    // Counters for the strict rate limits (utils/rateLimitStore.js)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS rate_limits (
        key VARCHAR(255) PRIMARY KEY,
        hits INTEGER NOT NULL,
        reset_at TIMESTAMPTZ NOT NULL
      )
    `);
    await pool.query("DELETE FROM rate_limits WHERE reset_at < NOW()");

    // Add phone_number column if it doesn't exist (for existing databases)
    await pool.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'phone_number') THEN
          ALTER TABLE users ADD COLUMN phone_number VARCHAR(20);
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'sms_notifications') THEN
          ALTER TABLE users ADD COLUMN sms_notifications INTEGER DEFAULT 1;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'email_notifications') THEN
          ALTER TABLE users ADD COLUMN email_notifications INTEGER DEFAULT 1;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'email_verified') THEN
          ALTER TABLE users ADD COLUMN email_verified INTEGER DEFAULT 0;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'must_change_password') THEN
          ALTER TABLE users ADD COLUMN must_change_password INTEGER DEFAULT 0;
        END IF;
      END $$;
    `);

    // Create email_verifications table FIRST (UPDATE below references it)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS email_verifications (
        id VARCHAR(255) PRIMARY KEY,
        user_id VARCHAR(255) NOT NULL UNIQUE,
        verification_token VARCHAR(255) NOT NULL,
        code VARCHAR(10) NOT NULL,
        expires_at TIMESTAMP NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);

    // Set email_verified = 1 for pre-existing users (no pending verification entry)
    // so they aren't locked out after the migration. Safe to run multiple times.
    await pool.query(`
      UPDATE users SET email_verified = 1
      WHERE (email_verified IS NULL OR email_verified = 0)
      AND NOT EXISTS (SELECT 1 FROM email_verifications WHERE user_id = users.id)
    `);

    // Create password_resets table
    await pool.query(`
      CREATE TABLE IF NOT EXISTS password_resets (
        id VARCHAR(255) PRIMARY KEY,
        user_id VARCHAR(255) NOT NULL UNIQUE,
        temp_token VARCHAR(255),
        code VARCHAR(10),
        code_sent_via VARCHAR(20),
        code_sent_at TIMESTAMP,
        reset_token VARCHAR(255),
        verified BOOLEAN DEFAULT false,
        expires_at TIMESTAMP NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS availability_slots (
        id VARCHAR(255) PRIMARY KEY,
        instructor_id VARCHAR(255) REFERENCES users(id),
        date DATE NOT NULL,
        start_time TIME NOT NULL,
        end_time TIME NOT NULL,
        location VARCHAR(255),
        meeting_type VARCHAR(50) DEFAULT 'either',
        notes TEXT,
        recurring_pattern_id VARCHAR(255),
        buffer_after INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS appointments (
        id VARCHAR(255) PRIMARY KEY,
        slot_id VARCHAR(255),
        student_id VARCHAR(255),
        instructor_id VARCHAR(255),
        date DATE NOT NULL,
        start_time TIME NOT NULL,
        end_time TIME NOT NULL,
        status VARCHAR(50) DEFAULT 'scheduled',
        meeting_type VARCHAR(50),
        location VARCHAR(255),
        meeting_link VARCHAR(255),
        topic VARCHAR(255),
        notes TEXT,
        cancelled_by VARCHAR(255),
        cancellation_reason TEXT,
        cancelled_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS notifications (
        id VARCHAR(255) PRIMARY KEY,
        user_id VARCHAR(255),
        type VARCHAR(255),
        title VARCHAR(255),
        message TEXT,
        link VARCHAR(255),
        is_read INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS audit_logs (
        id VARCHAR(255) PRIMARY KEY,
        user_id VARCHAR(255),
        action VARCHAR(255),
        entity_type VARCHAR(255),
        entity_id VARCHAR(255),
        details TEXT,
        ip_address VARCHAR(255),
        user_agent TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);

    // Add entity_type/entity_id columns to audit_logs if missing (existing DBs)
    await pool.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'audit_logs' AND column_name = 'entity_type') THEN
          ALTER TABLE audit_logs ADD COLUMN entity_type VARCHAR(255);
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'audit_logs' AND column_name = 'entity_id') THEN
          ALTER TABLE audit_logs ADD COLUMN entity_id VARCHAR(255);
        END IF;
        IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'recurring_patterns') AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'recurring_patterns' AND column_name = 'slot_duration') THEN
          ALTER TABLE recurring_patterns ADD COLUMN slot_duration INTEGER DEFAULT 30;
        END IF;
      END $$;
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS recurring_patterns (
        id VARCHAR(255) PRIMARY KEY,
        instructor_id VARCHAR(255),
        day_of_week INTEGER,
        start_time TIME,
        end_time TIME,
        location VARCHAR(255),
        meeting_type VARCHAR(50) DEFAULT 'either',
        buffer_minutes INTEGER DEFAULT 0,
        slot_duration INTEGER DEFAULT 30,
        notes TEXT,
        start_date DATE,
        end_date DATE,
        is_active INTEGER DEFAULT 1,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS waitlist (
        id VARCHAR(255) PRIMARY KEY,
        slot_id VARCHAR(255),
        student_id VARCHAR(255),
        position INTEGER,
        notified INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS sessions (
        id VARCHAR(255) PRIMARY KEY,
        user_id VARCHAR(255),
        token TEXT,
        expires_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);

    // Integrity rules the routes rely on. The partial unique index is what actually prevents
    // double-booking: two concurrent bookings of one slot can't both pass a check-then-insert.
    await pool.query('ALTER TABLE password_resets ADD COLUMN IF NOT EXISTS attempts INTEGER DEFAULT 0');

    // Remove duplicate slots (same instructor, date and start) that have no bookings, so the
    // unique index below can be created. Older seeding could race across server instances.
    await pool.query(`
      DELETE FROM availability_slots a USING availability_slots b
      WHERE a.instructor_id = b.instructor_id AND a.date = b.date AND a.start_time = b.start_time
        AND a.id > b.id
        AND NOT EXISTS (SELECT 1 FROM appointments x WHERE x.slot_id = a.id)
    `);
    for (const sql of [
      "CREATE UNIQUE INDEX IF NOT EXISTS ux_appointments_one_active_per_slot ON appointments (slot_id) WHERE status = 'scheduled'",
      'CREATE UNIQUE INDEX IF NOT EXISTS ux_waitlist_slot_student ON waitlist (slot_id, student_id)',
      'CREATE UNIQUE INDEX IF NOT EXISTS ux_slots_instructor_start ON availability_slots (instructor_id, date, start_time)',
      'CREATE INDEX IF NOT EXISTS ix_appointments_student_date ON appointments (student_id, date)',
      'CREATE INDEX IF NOT EXISTS ix_slots_date ON availability_slots (date, start_time)',
    ]) {
      try { await pool.query(sql); } catch (e) { console.error('Index not created (existing duplicates?):', e.message); }
    }

    // Create demo users if they don't exist
    await createDemoUsers();
    
    console.log('✅ PostgreSQL initialized with phone support');
  } catch (err) {
    console.error('DB init error:', err);
  }
}

async function createDemoUsers() {
  // The admin account is never seeded with a public password in production.
  // Set ADMIN_PASSWORD to keep a working admin login; otherwise it is disabled.
  const isProd = process.env.NODE_ENV === 'production';
  const adminPassword = process.env.ADMIN_PASSWORD || (isProd ? null : 'admin123');
  if (!adminPassword) {
    await pool.query("UPDATE users SET is_active = 0 WHERE email = 'admin@university.edu'");
  } else if (process.env.ADMIN_PASSWORD) {
    await pool.query('UPDATE users SET password = $1, is_active = 1 WHERE email = $2',
      [bcrypt.hashSync(adminPassword, 12), 'admin@university.edu']);
  }
  const users = [
    ...(adminPassword ? [{ email: 'admin@university.edu', password: adminPassword, first_name: 'System', last_name: 'Administrator', role: 'admin', department: 'IT Services', phone_number: '5551234567' }] : []),
    { email: 'prof.smith@university.edu', password: 'instructor123', first_name: 'Sarah', last_name: 'Smith', role: 'instructor', department: 'Computer Science', phone_number: '5552345678' },
    { email: 'prof.johnson@university.edu', password: 'instructor123', first_name: 'Michael', last_name: 'Johnson', role: 'instructor', department: 'Mathematics', phone_number: '5553456789' },
    { email: 'student@university.edu', password: 'student123', first_name: 'Alex', last_name: 'Student', role: 'student', department: 'Computer Science', phone_number: '5554567890' }
  ];

  for (const user of users) {
    const exists = await pool.query('SELECT id FROM users WHERE email = $1', [user.email]);
    if (exists.rows.length === 0) {
      await pool.query(
        'INSERT INTO users (id, email, password, first_name, last_name, phone_number, role, department, is_active, email_verified) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1, 1)',
        [uuidv4(), user.email, bcrypt.hashSync(user.password, 10), user.first_name, user.last_name, user.phone_number, user.role, user.department]
      );
      console.log(`Created user: ${user.email}`);
    } else {
      // Ensure existing demo users are verified (in case migration ran before this fix)
      await pool.query(
        'UPDATE users SET email_verified = 1, is_active = 1 WHERE email = $1 AND email_verified = 0',
        [user.email]
      );
    }
  }

  // Create demo slots
  const instructors = await pool.query("SELECT id FROM users WHERE role = 'instructor'");
  const today = new Date();
  
  for (const instructor of instructors.rows) {
    for (let i = 1; i <= 14; i++) {
      const date = new Date(today);
      date.setDate(date.getDate() + i);
      if (date.getDay() !== 0 && date.getDay() !== 6) {
        const dateStr = date.toISOString().split('T')[0];
        const times = [['09:00','09:30'],['09:30','10:00'],['10:00','10:30'],['14:00','14:30'],['14:30','15:00']];
        for (const [start, end] of times) {
          const slotExists = await pool.query(
            'SELECT id FROM availability_slots WHERE instructor_id = $1 AND date = $2 AND start_time = $3',
            [instructor.id, dateStr, start]
          );
          if (slotExists.rows.length === 0) {
            await pool.query(
              'INSERT INTO availability_slots (id, instructor_id, date, start_time, end_time, location, meeting_type) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING',
              [uuidv4(), instructor.id, dateStr, start, end, 'Room 301', 'either']
            );
          }
        }
      }
    }
  }
}

module.exports = { db, pool, initializeDatabase };