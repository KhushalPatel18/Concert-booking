const { pool } = require('./db');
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

// A single atomic insert also fills gaps without overwriting holds, sales or prices.
async function seed(db = pool) {
  const labels = Array.from({ length: config.SEAT_ROWS }, (_, i) => String.fromCharCode(65 + i));
  const { rowCount } = await db.query(`
    INSERT INTO seats (id, row_label, number, price)
    SELECT label || n, label, n, price
    FROM unnest($1::text[], $2::int[]) AS tiers(label, price)
    CROSS JOIN generate_series(1, $3::int) AS numbers(n)
    ORDER BY label, n
    ON CONFLICT (id) DO NOTHING
  `, [labels, labels.map(priceForRow), config.SEATS_PER_ROW]);
  return rowCount;
}

if (require.main === module) {
  seed()
    .then((count) => console.log(`Seeded ${count} seats`))
    .catch((err) => {
      console.error('Seed failed:', err.message);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}

module.exports = { seed };
