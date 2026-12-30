import { useEffect, useState } from 'react';
import { authRequest } from '../api.js';
import { BrandMark } from './ui.jsx';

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
    <div className="auth-page">
      <aside className="auth-aside" aria-hidden="true">
        <img className="auth-aside__art" src="/posters/aurora-pulse.svg" alt="" />
        <div className="brand-btn" style={{ position: 'relative', zIndex: 1, cursor: 'default' }}>
          <BrandMark size={26} />
          <span className="brand-wordmark">Encore</span>
        </div>
        <div className="auth-aside__content">
          <h2 className="auth-aside__headline">Every seat, held exclusively for you.</h2>
          <p className="auth-aside__copy">
            Real-time seat availability, transactional holds, and instant digital tickets across every venue and show.
          </p>
        </div>
        <p className="auth-aside__meta">Simulated ticketing platform · No real card details collected</p>
      </aside>

      <main className="auth-main">
        <div className="auth-shell">
          <button type="button" className="auth-back" onClick={() => navigate(returnTo || '/')}>
            <span aria-hidden="true">←</span> {returnTo && returnTo !== '/' ? 'Back to concert' : 'Back to events'}
          </button>

          <section className="auth-card" aria-labelledby="account-title">
            <div className="brand-btn" style={{ cursor: 'default' }}>
              <BrandMark size={22} />
              <span className="brand-wordmark" style={{ fontSize: '1.15rem' }}>Encore</span>
            </div>

            <h1 id="account-title">{signup ? 'Create your account' : 'Welcome back'}</h1>
            <p className="auth-card__subtitle">
              {signup
                ? 'Save reservations, holds, and digital tickets in one place.'
                : 'Log in to hold seats, check out, and access My Tickets.'}
            </p>

            {created && !signup ? (
              <div className="auth-success" role="status">
                Account created. Log in to continue.
              </div>
            ) : null}

            <form key={mode} className="auth-form" onSubmit={submit}>
              {signup ? (
                <label className="field-label">
                  Full name
                  <input className="field-input" name="fullName" autoComplete="name" maxLength={100} required />
                </label>
              ) : null}

              <label className="field-label">
                Email address
                <input
                  className="field-input"
                  name="email"
                  type="email"
                  autoComplete="email"
                  maxLength={254}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </label>

              <div className="field-label">
                <label htmlFor="password">Password</label>
                <div className="password-field">
                  <input
                    id="password"
                    className="field-input"
                    name="password"
                    type={visible ? 'text' : 'password'}
                    autoComplete={signup ? 'new-password' : 'current-password'}
                    minLength={signup ? 6 : 1}
                    maxLength={128}
                    required
                  />
                  <button
                    type="button"
                    className="password-field__toggle"
                    aria-label={visible ? 'Hide password' : 'Show password'}
                    onClick={() => setVisible(!visible)}
                  >
                    {visible ? 'Hide' : 'Show'}
                  </button>
                </div>
                {signup ? (
                  <span className="field-hint">
                    Use at least 6 characters.
                  </span>
                ) : null}
              </div>

              {error ? <div className="auth-error" role="alert">{error}</div> : null}

              <button type="submit" className="btn btn--primary btn--full btn--lg" disabled={pending}>
                {pending ? 'Please wait…' : signup ? 'Create account' : 'Log in'}
              </button>
            </form>

            <footer>
              {signup ? 'Already have an account?' : 'New to Encore?'}{' '}
              <button
                type="button"
                className="link-btn"
                disabled={pending}
                onClick={() => navigate(signup ? '/login' : '/signup')}
              >
                {signup ? 'Log in' : 'Sign up'}
              </button>
            </footer>
          </section>
        </div>
      </main>
    </div>
  );
}
