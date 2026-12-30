# Office Hours Booking Platform

A full-stack web application for scheduling academic office hours appointments between students and instructors.

🌐 **Live at [officehours-web.vercel.app](https://officehours-web.vercel.app)**, no installation required.

![Node.js](https://img.shields.io/badge/Node.js-20+-green)
![React](https://img.shields.io/badge/React-18-blue)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-15-blue)
![Deployed](https://img.shields.io/badge/deployed-Vercel-black)

---

## Try It Now

**[https://officehours-web.vercel.app](https://officehours-web.vercel.app)**

Use the demo accounts below to explore the student and instructor roles (admin access is private):

| Role | Email | Password |
|------|-------|----------|
| **Instructor** | prof.smith@university.edu | instructor123 |
| **Instructor** | prof.johnson@university.edu | instructor123 |
| **Student** | student@university.edu | student123 |

Or register your own account.

---

## Features

### For Students
- Browse available office hours by instructor and date
- Book appointments with real-time availability
- Join a **waitlist** for fully-booked slots — get notified when a spot opens
- View and cancel upcoming appointments
- View full appointment history
- Download appointments as **.ics calendar files**

### For Instructors
- Create and manage individual availability slots
- Set up **recurring weekly office hours** (auto-generates slots)
- Configure slot duration and buffer time between appointments
- View scheduled appointments, mark as completed or no-show
- Cancel appointments with a reason
- Download full schedule as **.ics**

### For Administrators
- Provision users with auto-generated temp passwords (welcome email sent)
- Manage all users: edit, activate/deactivate, permanently delete
- View system-wide statistics
- Access full audit logs

### Communication
- Email confirmations for bookings and cancellations
- 24-hour and 1-hour reminder emails
- Waitlist availability notifications
- In-app notification center with unread badge

### Other
- Dark mode
- Email verification on self-registration
- Forced password reset on first login for admin-provisioned accounts
- JWT authentication with role-based access control
- Comprehensive audit logging

---

## Engineering notes

- **No double-booking, guaranteed by the database.** Booking used to check "is this slot taken?" and then insert, so two
  students clicking at the same moment could both get the slot. A partial unique index
  (`appointments(slot_id) WHERE status = 'scheduled'`) now makes the database reject the second booking, and the API turns
  that into a clean `409 Slot already booked`. A test inserts two active bookings for one slot and expects the rejection.
- **One clock for "now".** Slots are entered in the school's local time but the server runs in UTC, so "is this slot in the
  past?" was off by hours. All of those checks now go through `utils/time.js`, which uses `APP_TIMEZONE`
  (default `America/Chicago`).
- **No HTML injection in emails.** Names, topics and cancellation reasons are user input; they are HTML-escaped before they
  are placed into any email.
- **Sessions that can be ended.** Every request checks the account, so deactivating a user or changing their role works right
  away, and changing a password signs out older sessions.
- **Rate limits that work on serverless.** Each instance has its own memory, so the limits on sign-in and codes are counted
  in PostgreSQL instead.
- **Validated input:** slot times (end after start), bulk creation capped at 200 slots, duplicate slots and duplicate
  waitlist entries blocked by unique indexes, and internal errors never echoed to the client.

## Tests

```bash
createdb officehours_test          # once, needs a local PostgreSQL
cd backend && npm install && npm test
```
39 tests run against a real PostgreSQL database (CI starts one for every push): booking races, overlap rules,
cancellation and re-booking, waitlist notifications, authorization, slot validation, time zones, email escaping,
sessions, password reset and rate limits.

## Technology Stack

| Layer | Technology |
|-------|-----------|
| Frontend | React 18, React Router 6, Axios, date-fns, Lucide React |
| Backend | Node.js 20+, Express.js 4 |
| Database | PostgreSQL 15 |
| Auth | JWT, bcryptjs |
| Email | Resend |
| Hosting | Vercel (React frontend + Express API as a serverless function), Neon Postgres |

---

## Project Structure

```
office-hours-platform/
├── backend/
│   ├── models/database.js        # PostgreSQL setup & migrations
│   ├── routes/
│   │   ├── auth.js               # Auth, email verification, password reset
│   │   ├── slots.js              # Availability slot management
│   │   ├── appointments.js       # Booking, cancel, complete
│   │   ├── recurring.js          # Recurring patterns & slot generation
│   │   ├── waitlist.js           # Waitlist management
│   │   ├── admin.js              # Admin user management
│   │   └── notifications.js      # In-app notifications
│   ├── middleware/auth.js         # JWT middleware
│   └── server.js
│
└── frontend/
    └── src/
        ├── components/
        │   ├── Layout.js          # Sidebar + notifications
        │   └── UI.js              # Shared UI components
        ├── context/
        │   ├── AuthContext.js
        │   └── ThemeContext.js
        ├── pages/
        │   ├── LoginPage.js
        │   ├── RegisterPage.js
        │   ├── VerifyEmailPage.js
        │   ├── SetupPasswordPage.js
        │   ├── Dashboard.js
        │   ├── BookAppointment.js
        │   ├── MyAppointments.js
        │   ├── AvailabilityManagement.js
        │   ├── RecurringAvailability.js
        │   ├── Waitlist.js
        │   ├── History.js
        │   ├── Settings.js
        │   ├── AdminUsers.js
        │   └── AdminLogs.js
        └── utils/
            ├── api.js
            └── dateUtils.js
```

---

## Local Development

Only needed if you want to run a local copy for development.

### Prerequisites
- Node.js 20+
- PostgreSQL 15+

### Setup

```bash
# Clone the repo
git clone https://github.com/tutumtetwa/office-hours-platform.git
cd office-hours-platform

# Backend
cd backend
npm install
cp .env.example .env   # fill in DATABASE_URL, JWT_SECRET, RESEND_API_KEY
npm start

# Frontend (new terminal)
cd frontend
npm install
npm start
```

### Environment Variables

**Backend `.env`**
```env
PORT=3001
DATABASE_URL=postgresql://user:pass@localhost:5432/officehours
JWT_SECRET=your-secret-key
RESEND_API_KEY=re_xxxx
EMAIL_FROM=noreply@yourdomain.com
APP_URL=http://localhost:3000
```

**Frontend `.env`**
```env
REACT_APP_API_URL=http://localhost:3001/api
```

---

## Built by

Built for CS 370 by [Tutu](https://tutumtetwa.com) and Dennis.
- **Tutu:** authentication and email verification, the waitlist, security hardening, deployment (Vercel + Neon), and the
  booking integrity, time-zone and testing work above
- **Dennis:** slot and appointment flows, the admin UI and calendar export

## License

MIT
