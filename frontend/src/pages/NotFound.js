import React, { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

export default function NotFound() {
  const { user } = useAuth();
  useEffect(() => {
    document.title = 'Page not found | Office Hours';
    const m = document.createElement('meta');
    m.name = 'robots'; m.content = 'noindex';
    document.head.appendChild(m);
    return () => m.remove();
  }, []);
  return (
    <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: '2rem 1rem', textAlign: 'center' }}>
      <div>
        <p style={{ fontFamily: 'Fraunces, Georgia, serif', fontSize: '4rem', margin: 0, color: 'var(--color-primary)' }}>404</p>
        <h1 style={{ fontFamily: 'Fraunces, Georgia, serif', margin: '.25rem 0 .5rem' }}>This page doesn't exist</h1>
        <p style={{ color: 'var(--color-text-secondary)', margin: '0 0 1.5rem' }}>The link may be old or mistyped.</p>
        <Link className="btn btn-primary" to={user ? '/dashboard' : '/login'}>
          {user ? 'Back to your dashboard' : 'Go to sign in'}
        </Link>
      </div>
    </main>
  );
}
