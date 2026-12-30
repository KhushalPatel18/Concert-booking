const { pool } = require('../server/db');
const { resetAllSeats } = require('../server/services/reset');

resetAllSeats()
  .then(({ seats }) => console.log(`Reset ${seats} seats`))
  .catch((err) => {
    console.error('Reset failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
