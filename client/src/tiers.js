// Derive price tiers from the seat's pricePaise column so the UI always
// reflects the seeded database pricing without hardcoding row assumptions.
export function getTierForPrice(pricePaise) {
  if (pricePaise >= 500000) {
    return { key: 'premium', label: 'Premium' };
  }
  if (pricePaise >= 300000) {
    return { key: 'standard', label: 'Standard' };
  }
  return { key: 'economy', label: 'Economy' };
}

export function summarizeByTier(seats) {
  const order = ['premium', 'standard', 'economy'];
  const groups = new Map();

  for (const seat of seats) {
    const tier = getTierForPrice(seat.pricePaise);
    const mapKey = `${tier.key}:${seat.pricePaise}`;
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

  return Array.from(groups.values()).sort(
    (a, b) => order.indexOf(a.key) - order.indexOf(b.key)
  );
}
