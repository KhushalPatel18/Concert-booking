// Exercise the native binding on the build host without importing the API,
// reading credentials or opening a database connection.
const { randomBytes } = require('node:crypto');
const { hash, verify, Algorithm } = require('@node-rs/argon2');

async function checkBinding() {
  const sample = randomBytes(32).toString('hex');
  const encoded = await hash(sample, { algorithm: Algorithm.Argon2id });
  if (!encoded.startsWith('$argon2id$') || !await verify(encoded, sample)) {
    throw new Error('Argon2id self-test failed');
  }
  console.log(`Argon2id hash and verify passed on ${process.platform}/${process.arch}`);
}

checkBinding().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
