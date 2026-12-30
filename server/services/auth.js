const crypto = require('node:crypto');
const { hash, verify, Algorithm } = require('@node-rs/argon2');
const { pool, transaction } = require('../db');
const { AppError } = require('../errors');
const { SESSION_TTL_SECONDS } = require('../config');

const hashOptions = { algorithm: Algorithm.Argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 };
let dummyHash;

function credentials(body, signup) {
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = body?.password;
  const fullName = typeof body?.fullName === 'string' ? body.fullName.trim() : '';
  if (email.length > 254 || !/^[^\s@\x00-\x1f]+@[^\s@\x00-\x1f]+\.[^\s@\x00-\x1f]+$/.test(email)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Enter a valid email address.');
  }
  if (typeof password !== 'string' || !password || password.length > 128 ||
      (signup && [...password].length < 15)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Use a password with 15 to 128 characters.');
  }
  if (signup && (!fullName || fullName.length > 100 || /[\x00-\x1f\x7f]/.test(fullName))) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Enter your full name (up to 100 characters).');
  }
  return { email, password, fullName };
}

async function signup(body) {
  const { fullName, email, password } = credentials(body, true);
  const passwordHash = await hash(password, hashOptions);
  // Only the database default can supply the role. Never spread request fields into a user.
  const { rows: [user] } = await pool.query(`
    INSERT INTO users (full_name, email, password_hash)
    VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING
    RETURNING id, full_name AS "fullName", email, role
  `, [fullName, email, passwordHash]);
  if (!user) throw new AppError(409, 'EMAIL_TAKEN', 'An account already uses that email.');
  return user;
}

function digest(token) {
  return crypto.createHash('sha256').update(token).digest();
}

async function findSession(token) {
  const { rows: [user] } = await pool.query(`
    SELECT u.id, u.full_name AS "fullName", u.email, u.role
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = $1 AND s.expires_at > clock_timestamp() AND NOT u.archived
  `, [digest(token)]);
  return user || null;
}

async function login(body, oldToken) {
  const { email, password } = credentials(body, false);
  const { rows: [account] } = await pool.query(
    'SELECT id, password_hash FROM users WHERE email = $1 AND NOT archived', [email]
  );
  // Perform a password check even for unknown addresses.
  if (!account) dummyHash ??= hash(crypto.randomBytes(32), hashOptions);
  const matches = await verify(account?.password_hash ?? await dummyHash, password);
  if (!account || !matches) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
  }

  const token = 's.' + crypto.randomBytes(32).toString('base64url');
  return transaction(async (client) => {
    const { rows: [user] } = await client.query(`
      SELECT id, full_name AS "fullName", email, role FROM users
      WHERE id = $1 AND NOT archived AND password_hash = $2 FOR SHARE
    `, [account.id, account.password_hash]);
    if (!user) throw new AppError(401, 'INVALID_CREDENTIALS', 'Sign in again.');
    await client.query('DELETE FROM sessions WHERE token_hash = $1', [digest(oldToken)]);
    await client.query(`
      INSERT INTO sessions (token_hash, user_id, expires_at)
      VALUES ($1, $2, clock_timestamp() + $3 * interval '1 second')
    `, [digest(token), user.id, SESSION_TTL_SECONDS]);
    return { user, token };
  });
}

async function logout(token) {
  await pool.query('DELETE FROM sessions WHERE token_hash = $1', [digest(token)]);
}

module.exports = { signup, login, logout, findSession };
