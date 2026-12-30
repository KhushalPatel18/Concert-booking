const crypto = require('node:crypto');
const { databaseConfig } = require('../server/config');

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

  // Set connection settings before loading the application pool. The child
  // inherits the same schema-only search path, without a public fallback.
  const schema = 'concert_' + crypto.randomBytes(16).toString('hex');
  process.env.DATABASE_URL = url;
  process.env.DATABASE_URL_UNPOOLED = url;
  process.env.PGOPTIONS = `-c search_path=${schema}`;
  const { pool } = require('../server/db');
  let created = false;
  async function cleanup() {
    try {
      // Only this internally generated identifier enters DDL.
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
    if (await seed() !== 500) throw new Error('Expected 500 new seats');
    return { pool, cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

module.exports = { createTestDatabase };
