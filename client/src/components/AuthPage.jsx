import { useEffect, useState } from 'react';
import { authRequest } from '../api.js';

export default function AuthPage({ mode, csrfToken, returnTo, navigate, onLogin }) {
  const signup = mode === 'signup';
  const [email, setEmail] = useState('');
  const [visible, setVisible] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState(false);

  useEffect(() => {
    setError('');
    setVisible(false);
    if (signup) setCreated(false);
  }, [signup]);

  async function submit(event) {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    setPending(true);
    setError('');
    try {
      const result = await authRequest(mode, csrfToken, body);
      if (signup) {
        setCreated(true);
        navigate('/login');
      } else {
        onLogin(result);
      }
    } catch (err) {
      setError(err.message || 'Please try again.');
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="auth-page">
      <div className="auth-shell">
        <button className="auth-back" onClick={() => navigate(returnTo || '/')}>
          <span aria-hidden="true">←</span> {returnTo && returnTo !== '/' ? 'Back to concert' : 'Back to concerts'}
        </button>
        <section className="auth-card" aria-labelledby="account-title">
          <div className="auth-brand">
            <svg width="28" height="28" viewBox="0 0 28 28" fill="none" aria-hidden="true">
              <g transform="rotate(-15 14 14)" stroke="currentColor" strokeWidth="1.8">
                <path d="M3 6h22v5a3 3 0 0 0 0 6v5H3v-5a3 3 0 0 0 0-6Z" strokeLinejoin="round" />
                <path d="M18 7v14" strokeDasharray="2 2" />
                <path d="M8 14h6m-3-3v6" strokeLinecap="round" />
              </g>
            </svg>
            Concert Booking Platform
          </div>
          <h1 id="account-title">{signup ? 'Create your account' : 'Welcome back'}</h1>
          <p>{signup ? 'Save your reservations and digital tickets in one place.' : 'Log in to hold seats, check out, and view your tickets.'}</p>
          {created && !signup && <div className="auth-success" role="status">Account created. Log in to continue.</div>}
          <form key={mode} onSubmit={submit}>
            {signup && <label>Full name
              <input name="fullName" autoComplete="name" maxLength={100} required />
            </label>}
            <label>Email address
              <input name="email" type="email" autoComplete="email" maxLength={254}
                value={email} onChange={(e) => setEmail(e.target.value)} required />
            </label>
            <label htmlFor="password">Password</label>
            <div className="password-field">
              <input id="password" name="password" type={visible ? 'text' : 'password'}
                autoComplete={signup ? 'new-password' : 'current-password'}
                minLength={signup ? 15 : 1} maxLength={128} required />
              <button type="button" aria-label={visible ? 'Hide password' : 'Show password'}
                onClick={() => setVisible(!visible)}>{visible ? 'Hide' : 'Show'}</button>
            </div>
            {signup && <small>Use at least 15 characters. A passphrase works well.</small>}
            {error && <div className="auth-error" role="alert">{error}</div>}
            <button className="btn btn--primary btn--full auth-submit" disabled={pending}>
              {pending ? 'Please wait…' : signup ? 'Create account' : 'Log in'}
            </button>
          </form>
          <footer>
            {signup ? 'Already have an account?' : 'New here?'}{' '}
            <button disabled={pending} onClick={() => navigate(signup ? '/login' : '/signup')}>
              {signup ? 'Log in' : 'Sign up'}
            </button>
          </footer>
        </section>
      </div>
    </main>
  );
}
