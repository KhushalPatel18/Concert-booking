// Load only the API. Local static hosting, listeners and workers live in server/index.js.
process.env.ENCORE_SERVERLESS = '1';
const { attachDatabasePool } = require('@vercel/functions');
const { pool } = require('../server/db');
const app = require('../server/app');

attachDatabasePool(pool);
module.exports = app;
