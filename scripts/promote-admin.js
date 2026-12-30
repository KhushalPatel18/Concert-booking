const { pool, transaction } = require('../server/db');

async function promote(id) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) {
    throw new Error('Use npm run admin:promote -- <verified-account-uuid>');
  }
  await transaction(async (client) => {
    const { rowCount } = await client.query(`
      UPDATE users SET role = 'admin', updated_at = now()
      WHERE id = $1 AND NOT archived AND role = 'customer'
    `, [id]);
    if (!rowCount) throw new Error('No eligible customer with that ID.');
    await client.query('DELETE FROM sessions WHERE user_id = $1', [id]);
  });
}

if (require.main === module) {
  promote(process.argv[2])
    .then(() => console.log('Admin access granted. Sign in again to continue.'))
    .catch((err) => {
      console.error(err.message);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}

module.exports = { promote };
