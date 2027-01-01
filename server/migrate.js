const fs = require('node:fs/promises');
const path = require('node:path');
const { migrationUrl, databaseConfig } = require('./config');
const { createPool, pool, transaction } = require('./db');

async function migrate(connectionPool = pool) {
  const directory = path.join(__dirname, 'migrations');
  const files = (await fs.readdir(directory)).filter((name) => /^\d+_.*\.sql$/.test(name)).sort();
  return transaction(async (client) => {
    // Serialize deploys, including first creation of the migration ledger.
    await client.query('SELECT pg_advisory_xact_lock(500, 2)');
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    const { rows } = await client.query('SELECT version FROM schema_migrations');
    const applied = new Set(rows.map((row) => row.version));
    const pending = files.filter((file) => !applied.has(file));
    for (const file of pending) {
      await client.query(await fs.readFile(path.join(directory, file), 'utf8'));
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
    }
    return pending;
  }, { connectionPool });
}

if (require.main === module) {
  // Only the CLI uses the direct URL. Programmatic tests use their isolated pool.
  const app = databaseConfig(process.env.DATABASE_URL);
  const target = databaseConfig(migrationUrl);
  if (app.host.endsWith('.neon.tech') && (
    !app.host.includes('-pooler.') || target.host !== app.host.replace('-pooler.', '.') ||
    target.database !== app.database
  )) {
    throw new Error('Set the pooled DATABASE_URL and matching direct DATABASE_URL_UNPOOLED for the same Neon branch and database.');
  }
  const direct = createPool(migrationUrl);
  migrate(direct)
    .then((files) => console.log('Migrations applied:', files.length ? files.join(', ') : 'none'))
    .catch((err) => {
      console.error('Migration failed:', err.code || err.name);
      process.exitCode = 1;
    })
    .finally(() => direct.end());
}

module.exports = { migrate };
