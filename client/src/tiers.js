// Prefer show-specific tier metadata from PostgreSQL, falling back to price buckets only when absent.
export function getTierForSeat(seat) {
  if (seat?.tierKey && seat?.tierName) {
    return {
      key: normalizeVisualKey(seat.tierKey, seat.pricePaise),
      rawKey: seat.tierKey,
      label: seat.tierName,
    };
  }
  return getTierForPrice(seat?.pricePaise ?? 0);
}

function normalizeVisualKey(tierKey, pricePaise) {
  const k = String(tierKey || '').toLowerCase();
  if (['premium', 'vip', 'pit', 'royal', 'front'].includes(k)) return 'premium';
  if (['standard', 'floor', 'lounge', 'fan', 'classic'].includes(k)) return 'standard';
  if (['economy', 'balcony', 'deck', 'general', 'garden'].includes(k)) return 'economy';
  return getTierForPrice(pricePaise).key;
}

export function getTierForPrice(pricePaise) {
  if (pricePaise >= 350000) {
    return { key: 'premium', label: 'Premium' };
  }
  if (pricePaise >= 180000) {
    return { key: 'standard', label: 'Standard' };
  }
  return { key: 'economy', label: 'Economy' };
}

export function summarizeByTier(seats) {
  const groups = new Map();

  for (const seat of seats) {
    const tier = getTierForSeat(seat);
    const mapKey = `${seat.tierId || tier.key}:${seat.pricePaise}`;
    let entry = groups.get(mapKey);
    if (!entry) {
      entry = {
        key: tier.key,
        label: tier.label,
        unitPricePaise: seat.pricePaise,
        count: 0,
        subtotalPaise: 0,
      };
      groups.set(mapKey, entry);
    }
    entry.count += 1;
    entry.subtotalPaise += seat.pricePaise;
  }

  return Array.from(groups.values()).sort((a, b) => b.unitPricePaise - a.unitPricePaise);
}
