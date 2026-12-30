const inrFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
});

const inrWholeFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0,
});

export function formatPaise(paise) {
  return inrFormatter.format((Number(paise) || 0) / 100);
}

export function formatPaiseWhole(paise) {
  return inrWholeFormatter.format((Number(paise) || 0) / 100);
}

export function formatPriceRange(range) {
  if (!range || range.min == null || range.max == null) return 'Pricing TBA';
  if (range.min === range.max) return formatPaiseWhole(range.min);
  return `${formatPaiseWhole(range.min)} – ${formatPaiseWhole(range.max)}`;
}

export function formatShowDateTime(isoOrMs) {
  if (!isoOrMs) return 'TBA';
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return 'TBA';
  return d.toLocaleString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatShowDateShort(isoOrMs) {
  if (!isoOrMs) return 'TBA';
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return 'TBA';
  return d.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export function formatUtcTimestamp(isoOrMs) {
  if (!isoOrMs) return '';
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function toDatetimeLocalValue(isoString) {
  if (!isoString) return '';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromDatetimeLocalToIso(localValue) {
  if (!localValue) return '';
  const d = new Date(localValue);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString();
}

export const BOOKING_REASON_LABELS = {
  SOLD_OUT: 'This show is sold out.',
  CANCELLED: 'This show has been cancelled and tickets are no longer available.',
  BOOKING_NOT_OPEN: 'Ticket sales have not opened yet for this show.',
  BOOKING_CLOSED: 'The booking window for this show has closed.',
  UNAVAILABLE: 'This show is currently unavailable for booking.',
};

export const POSTER_PRESETS = [
  { label: 'Aurora Pulse', url: '/posters/aurora-pulse.svg' },
  { label: 'Monsoon Ragas', url: '/posters/monsoon-ragas.svg' },
  { label: 'Velvet Riot', url: '/posters/velvet-riot.svg' },
  { label: 'Midnight Brass', url: '/posters/midnight-brass.svg' },
  { label: 'Desi Frequency', url: '/posters/desi-frequency.svg' },
  { label: 'Starlight Acoustic', url: '/posters/starlight-acoustic.svg' },
  { label: 'Default Stage', url: '/posters/default-stage.svg' },
];
