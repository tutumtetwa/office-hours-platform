const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { pool } = require('../models/database');
const { authenticateToken, authorize } = require('../middleware/auth');
const { nowLocal, isPast, slotError } = require('../utils/time');

const router = express.Router();

// Get available slots - excludes past slots
router.get('/', authenticateToken, async (req, res) => {
  try {
    const { date, instructor_id } = req.query;
    
    // "Now" in the school's time zone, the same clock the slots were entered in
    const { date: currentDate, time: currentTime } = nowLocal();
    
    let query = `
      SELECT s.*, 
        u.first_name, u.last_name, u.department,
        CASE WHEN EXISTS (
          SELECT 1 FROM appointments a 
          WHERE a.slot_id = s.id AND a.status = 'scheduled'
        ) THEN true ELSE false END as is_booked,
        (
          SELECT a.student_id FROM appointments a 
          WHERE a.slot_id = s.id AND a.status = 'scheduled' LIMIT 1
        ) as booked_by_student_id
      FROM availability_slots s
      JOIN users u ON s.instructor_id = u.id
      WHERE (
        s.date > $1 
        OR (s.date = $1 AND s.start_time > $2)
      )
    `;
    const params = [currentDate, currentTime];
    
    if (date) {
      params.push(date);
      query += ` AND s.date = $${params.length}`;
    }
    if (instructor_id) {
      params.push(instructor_id);
      query += ` AND s.instructor_id = $${params.length}`;
    }
    
    query += ' ORDER BY s.date, s.start_time';
    
    const result = await pool.query(query, params);
    const slots = result.rows.map(s => ({
      id: s.id,
      date: s.date,
      start_time: s.start_time,
      end_time: s.end_time,
      location: s.location,
      meeting_type: s.meeting_type,
      notes: s.notes,
      instructor_id: s.instructor_id,
      is_booked: s.is_booked,
      is_my_booking: s.booked_by_student_id === req.user.userId,
      instructor: { 
        id: s.instructor_id, 
        first_name: s.first_name, 
        last_name: s.last_name, 
        department: s.department 
      }
    }));
    
    res.json({ slots });
  } catch (error) {
    console.error('Get slots error:', error);
    res.status(500).json({ error: 'Failed to fetch slots' });
  }
});

// Get instructors
router.get('/instructors', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query("SELECT id, first_name, last_name, department FROM users WHERE role = 'instructor' AND is_active = 1 ORDER BY last_name");
    res.json({ instructors: result.rows });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch instructors' });
  }
});

// Get my slots (instructor) - shows all future slots including today's past times for management
router.get('/my-slots', authenticateToken, authorize('instructor', 'admin'), async (req, res) => {
  try {
    const { date: currentDate, time: currentTime } = nowLocal();

    const result = await pool.query(`
      SELECT s.*,
        CASE WHEN EXISTS (
          SELECT 1 FROM appointments a WHERE a.slot_id = s.id AND a.status = 'scheduled'
        ) THEN true ELSE false END as is_booked,
        CASE WHEN s.date < $1 OR (s.date = $1 AND s.start_time <= $2) THEN true ELSE false END as is_past
      FROM availability_slots s 
      WHERE s.instructor_id = $3 AND s.date >= $1
      ORDER BY s.date, s.start_time
    `, [currentDate, currentTime, req.user.userId]);
    res.json({ slots: result.rows });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch slots' });
  }
});

// Create slot
router.post('/', authenticateToken, authorize('instructor', 'admin'), async (req, res) => {
  try {
    const { date, start_time, end_time, location, meeting_type, notes } = req.body;

    const invalid = slotError({ date, start_time, end_time });
    if (invalid) {
      return res.status(400).json({ error: invalid });
    }
    if (isPast(date, start_time)) {
      return res.status(400).json({ error: 'Cannot create slots in the past' });
    }

    // Check for duplicate slot
    const existing = await pool.query(
      'SELECT id FROM availability_slots WHERE instructor_id = $1 AND date = $2 AND start_time = $3',
      [req.user.userId, date, start_time]
    );
    if (existing.rows.length > 0) {
      return res.status(409).json({ error: 'You already have an availability slot at this time' });
    }

    const slotId = uuidv4();
    try {
      await pool.query(
        'INSERT INTO availability_slots (id, instructor_id, date, start_time, end_time, location, meeting_type, notes, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())',
        [slotId, req.user.userId, date, start_time, end_time, location || null, meeting_type || 'either', notes || null]
      );
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: 'You already have an availability slot at this time' });
      throw e;
    }

    res.status(201).json({ message: 'Slot created', slot_id: slotId });
  } catch (error) {
    console.error('Create slot error:', error.message);
    res.status(500).json({ error: 'Failed to create slot' });   // never echo internal errors to the client
  }
});

// Create bulk slots
router.post('/bulk', authenticateToken, authorize('instructor', 'admin'), async (req, res) => {
  try {
    const { slots } = req.body;
    if (!Array.isArray(slots) || slots.length === 0 || slots.length > 200) {
      return res.status(400).json({ error: 'Send between 1 and 200 slots' });
    }
    for (const slot of slots) {
      const invalid = slotError(slot || {});
      if (invalid) return res.status(400).json({ error: invalid });
    }

    let created = 0;
    for (const slot of slots) {
      if (isPast(slot.date, slot.start_time)) continue;
      // Duplicates (same instructor, date and start) are skipped by the unique index
      const r = await pool.query(
        'INSERT INTO availability_slots (id, instructor_id, date, start_time, end_time, location, meeting_type) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING',
        [uuidv4(), req.user.userId, slot.date, slot.start_time, slot.end_time, slot.location || null, slot.meeting_type || 'either']
      );
      created += r.rowCount;
    }

    res.status(201).json({ message: `${created} slots created`, slots_created: created });
  } catch (error) {
    console.error('Bulk create error:', error);
    res.status(500).json({ error: 'Failed to create slots' });
  }
});

// Delete slot
router.delete('/:id', authenticateToken, authorize('instructor', 'admin'), async (req, res) => {
  try {
    // Check if slot has appointments
    const hasAppointments = await pool.query(
      "SELECT id FROM appointments WHERE slot_id = $1 AND status = 'scheduled'",
      [req.params.id]
    );
    
    if (hasAppointments.rows.length > 0) {
      return res.status(400).json({ error: 'Cannot delete slot with active appointments' });
    }
    
    const del = req.user.role === 'admin'
      ? await pool.query('DELETE FROM availability_slots WHERE id = $1', [req.params.id])
      : await pool.query('DELETE FROM availability_slots WHERE id = $1 AND instructor_id = $2', [req.params.id, req.user.userId]);
    if (del.rowCount === 0) {
      return res.status(404).json({ error: 'Slot not found' });
    }
    res.json({ message: 'Slot deleted' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to delete slot' });
  }
});

module.exports = router;