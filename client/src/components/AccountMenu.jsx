import { useEffect, useRef, useState } from 'react';
import { Badge } from './ui.jsx';

export default function AccountMenu({ user, disabled, onTickets, onAdmin, onLogout }) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const menu = useRef(null);
  const toggle = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    function outside(event) {
      if (!menu.current?.contains(event.target)) setOpen(false);
    }
    function escape(event) {
      if (event.key === 'Escape') {
        setOpen(false);
        toggle.current?.focus();
      }
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  async function logout() {
    setPending(true);
    setError('');
    try {
      await onLogout();
    } catch {
      setError('Logout failed. Please try again.');
      setPending(false);
    }
  }

  return (
    <div className="account" ref={menu}>
      <button
        className="account-toggle"
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        ref={toggle}
      >
        <span className="account-avatar" aria-hidden="true">
          {user.fullName[0].toUpperCase()}
        </span>
        <span className="account-name">{user.fullName}</span>
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
          <path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      </button>
      {open ? (
        <div className="account-dropdown">
          <div className="account-details">
            <strong>{user.fullName}</strong>
            <span>{user.email}</span>
            {user.role === 'admin' ? (
              <div style={{ marginTop: 4 }}><Badge tone="accent">Admin</Badge></div>
            ) : null}
          </div>
          <button type="button" onClick={() => { setOpen(false); onTickets(); }}>
            My Tickets
          </button>
          {user.role === 'admin' ? (
            <button type="button" onClick={() => { setOpen(false); onAdmin(); }}>
              Admin Dashboard
            </button>
          ) : null}
          <button type="button" disabled={pending || disabled} onClick={logout}>
            {pending ? 'Logging out…' : 'Logout'}
          </button>
          {error ? <p className="account-dropdown__error" role="alert">{error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
