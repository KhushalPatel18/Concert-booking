const config = require('./config');

// Tiered seat pricing in paise (integer only).
function priceForRow(rowLabel) {
  if (rowLabel === 'A' || rowLabel === 'B') {
    return 500000;
  }
  if (rowLabel === 'C' || rowLabel === 'D' || rowLabel === 'E') {
    return 300000;
  }
  return 150000;
}

/**
 * Populates the seats table with SEAT_ROWS x SEATS_PER_ROW seats if it is empty.
 * Safe to call on every server startup.
 */
function seedIfEmpty(db) {
  const { count } = db.prepare('SELECT COUNT(*) AS count FROM seats').get();
  if (count > 0) {
    return;
  }

  const insertSeat = db.prepare(`
    INSERT INTO seats (id, row_label, number, price, status, hold_id, hold_expires_at)
    VALUES (@id, @rowLabel, @number, @price, 'AVAILABLE', NULL, NULL)
  `);

  const insertAll = db.transaction(() => {
    let inserted = 0;
    for (let r = 0; r < config.SEAT_ROWS; r += 1) {
      const rowLabel = String.fromCharCode(65 + r);
      const price = priceForRow(rowLabel);
      for (let num = 1; num <= config.SEATS_PER_ROW; num += 1) {
        insertSeat.run({
          id: `${rowLabel}${num}`,
          rowLabel,
          number: num,
          price,
        });
        inserted += 1;
      }
    }
    return inserted;
  });

  const seededCount = insertAll();
  console.log(`Seeded ${seededCount} seats`);
}

module.exports = { seedIfEmpty };
