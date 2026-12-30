const crypto = require('node:crypto');
const { databaseConfig } = require('../server/config');
const { DEFAULT_SHOW_ID } = require('../server/constants');

async function createTestDatabase() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL is required. Tests never default to DATABASE_URL.');
  const test = databaseConfig(url);
  const app = process.env.DATABASE_URL && databaseConfig(process.env.DATABASE_URL);
  const direct = process.env.DATABASE_URL_UNPOOLED && databaseConfig(process.env.DATABASE_URL_UNPOOLED);
  if (!['127.0.0.1', 'localhost', '::1'].includes(test.host) ||
      !/^[a-z0-9_]+_test$/i.test(test.database) || [app?.database, direct?.database].includes(test.database)) {
    throw new Error('Use a separate loopback PostgreSQL database with a name ending in _test');
  }

  const schema = 'concert_' + crypto.randomBytes(16).toString('hex');
  process.env.DATABASE_URL = url;
  process.env.DATABASE_URL_UNPOOLED = url;
  process.env.PGOPTIONS = `-c search_path=${schema}`;
  const { pool } = require('../server/db');
  let created = false;
  async function cleanup() {
    try {
      if (created) await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
    } finally {
      await pool.end();
    }
  }

  try {
    const { rows: [db] } = await pool.query('SELECT current_database() AS name');
    if (db.name !== test.database) throw new Error('Unexpected PostgreSQL test database');
    await pool.query(`CREATE SCHEMA "${schema}"`);
    created = true;
    const { rows: [path] } = await pool.query('SELECT current_schema() AS name');
    if (path.name !== schema) throw new Error('Test schema isolation failed');

    const { migrate } = require('../server/migrate');
    const { seed } = require('../server/seed');
    await migrate();
    const seeded = await seed();
    if (seeded !== 1220) throw new Error(`Expected 1220 seeded seats across 6 concerts, got ${seeded}`);
    const { rows: [def] } = await pool.query(
      'SELECT COUNT(*)::int AS count FROM seats WHERE show_id = $1',
      [DEFAULT_SHOW_ID]
    );
    if (def.count !== 500) throw new Error(`Expected 500 seats in ${DEFAULT_SHOW_ID}, got ${def.count}`);
    return { pool, cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

module.exports = { createTestDatabase };
