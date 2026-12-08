import React, { useEffect } from 'react';
import { Link } from 'react-router-dom';

const wrap = { maxWidth: 720, margin: '0 auto', padding: '3rem 1rem 4rem', lineHeight: 1.65, color: 'var(--color-text)' };
const h1 = { fontFamily: 'Fraunces, Georgia, serif', fontSize: '2rem', margin: '1rem 0 .25rem' };
const h2 = { fontFamily: 'Fraunces, Georgia, serif', fontSize: '1.2rem', margin: '1.75rem 0 .4rem' };
const muted = { color: 'var(--color-text-secondary)' };

const PRIVACY = (
  <>
    <h1 style={h1}>Privacy Policy</h1>
    <p style={muted}>Last updated December 8, 2026</p>
    <h2 style={h2}>What we collect</h2>
    <p>Your name, school email, role and department; a hashed password (we never see the real one); the office-hour slots, bookings, waitlist spots and meeting topics you create; and in-app notifications. For security, sign-ins and admin actions are written to an audit log with the time and IP address.</p>
    <h2 style={h2}>How we use it</h2>
    <p>Only to run the platform: show instructors who booked their time, send booking, cancellation, waitlist and verification emails, and keep accounts secure. We don't sell or share your data, show ads, or use analytics or tracking cookies.</p>
    <h2 style={h2}>Where it's stored</h2>
    <p>The app runs on Vercel and the database on Neon (PostgreSQL), both in the United States. Emails go through our email provider only to deliver them. Your sign-in token sits in your browser's session storage and is cleared when you close the tab; your light or dark theme choice is saved in local storage.</p>
    <h2 style={h2}>Your choices</h2>
    <p>You can update your profile and cancel bookings at any time. To delete your account and its data, ask an administrator or open an issue on the project's GitHub page.</p>
    <h2 style={h2}>Contact</h2>
    <p>This is a student project. Questions: <a href="https://github.com/tutumtetwa/office-hours-platform/issues">open an issue on GitHub</a>.</p>
  </>
);

const TERMS = (
  <>
    <h1 style={h1}>Terms of Use</h1>
    <p style={muted}>Last updated December 8, 2026</p>
    <h2 style={h2}>The service</h2>
    <p>Office Hours lets students book time with instructors. It's a student-built project provided as-is, without guarantees that it's always available or error-free. Check important meetings with your instructor directly.</p>
    <h2 style={h2}>Your account</h2>
    <p>Use your real name and school email, keep your password private, and tell an administrator if you think someone else used your account. Sign-up creates student accounts; instructor accounts are set up by an administrator.</p>
    <h2 style={h2}>Fair use</h2>
    <p>Don't book slots you don't plan to attend, hold several slots to block others, post anything abusive in meeting topics or cancellation notes, or try to break, overload or get around the platform's security. We can cancel bookings or suspend accounts that do.</p>
    <h2 style={h2}>Changes</h2>
    <p>We may update these terms; the date above shows the latest version.</p>
  </>
);

export default function LegalPage({ kind }) {
  useEffect(() => {
    document.title = `${kind === 'privacy' ? 'Privacy Policy' : 'Terms of Use'} | Office Hours`;
  }, [kind]);
  return (
    <main style={wrap}>
      <Link to="/login" style={{ color: 'var(--color-primary)', fontWeight: 600, textDecoration: 'none' }}>← Office Hours</Link>
      {kind === 'privacy' ? PRIVACY : TERMS}
      <p style={{ marginTop: '2.5rem', ...muted }}>
        <Link to="/privacy" style={{ color: 'inherit' }}>Privacy</Link> · <Link to="/terms" style={{ color: 'inherit' }}>Terms</Link>
      </p>
    </main>
  );
}
