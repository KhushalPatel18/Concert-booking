import { useEffect } from 'react';

export function BrandMark({ size = 24 }) {
  return (
    <svg
      className="brand-mark"
      width={size}
      height={size}
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M5 21V13a9 9 0 0 1 18 0v8"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <path
        d="M9 21v-7a5 5 0 0 1 10 0v7"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeOpacity="0.65"
        strokeLinecap="round"
      />
      <line x1="3" y1="21" x2="25" y2="21" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

export function Badge({ tone = 'neutral', children }) {
  return <span className={`badge badge--${tone}`}>{children}</span>;
}

export function SkeletonGrid({ count = 6 }) {
  return (
    <div className="concert-grid" aria-label="Loading concerts" aria-busy="true">
      {Array.from({ length: count }, (_, idx) => (
        <div key={idx} className="skeleton-card">
          <div className="skeleton skeleton-card__img" />
          <div className="skeleton-card__body">
            <div className="skeleton skeleton-line skeleton-line--short" />
            <div className="skeleton skeleton-line skeleton-line--title" />
            <div className="skeleton skeleton-line skeleton-line--mid" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function EmptyState({ title, message, actionLabel, onAction }) {
  return (
    <div className="empty-state">
      <h3>{title}</h3>
      <p>{message}</p>
      {actionLabel && onAction ? (
        <button type="button" className="btn btn--secondary btn--sm" onClick={onAction}>
          {actionLabel}
        </button>
      ) : null}
    </div>
  );
}

export function ConfirmModal({
  open,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Keep',
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}) {
  useEffect(() => {
    if (!open) return undefined;
    function onKey(event) {
      if (event.key === 'Escape' && !busy) onCancel?.();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, busy, onCancel]);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel?.();
      }}
    >
      <div className="modal-card">
        <h3 id="confirm-modal-title">{title}</h3>
        <p>{message}</p>
        <div className="modal-card__actions">
          <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={onCancel}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`btn btn--sm ${danger ? 'btn--danger' : 'btn--primary'}`}
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function Footer({ onNavigate, isSignedIn }) {
  return (
    <footer className="site-footer no-print">
      <div className="site-footer__inner">
        <div>
          <div className="brand-btn" style={{ cursor: 'default' }}>
            <BrandMark size={20} />
            <span className="brand-wordmark" style={{ fontSize: '1.1rem' }}>Encore</span>
          </div>
          <p className="site-footer__note">
            Simulated ticketing platform for portfolio demonstration — no real payments are processed.
          </p>
        </div>
        <nav className="site-footer__links" aria-label="Footer navigation">
          <button type="button" className="link-btn" onClick={() => onNavigate('/')}>
            Events
          </button>
          {isSignedIn ? (
            <button type="button" className="link-btn" onClick={() => onNavigate('/tickets')}>
              My Tickets
            </button>
          ) : (
            <button type="button" className="link-btn" onClick={() => onNavigate('/login')}>
              Log in
            </button>
          )}
        </nav>
      </div>
    </footer>
  );
}
