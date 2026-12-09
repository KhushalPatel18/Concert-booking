import { useEffect } from 'react';

const AUTO_HIDE_MS = 6000;

export default function Toast({ toast, onDismiss }) {
  useEffect(() => {
    if (!toast) return undefined;
    const id = setTimeout(() => onDismiss(), AUTO_HIDE_MS);
    return () => clearTimeout(id);
  }, [toast, onDismiss]);

  if (!toast) {
    return null;
  }

  const isError = toast.kind === 'error';

  return (
    <div
      className={`toast ${isError ? 'toast--error' : 'toast--info'}`}
      role={isError ? 'alert' : 'status'}
    >
      <span className="toast__text">{toast.text}</span>
      <button
        type="button"
        className="toast__close"
        aria-label="Dismiss message"
        onClick={onDismiss}
      >
        ×
      </button>
    </div>
  );
}
