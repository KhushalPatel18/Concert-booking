const fs = require('fs');
const config = require('../server/config');

if (config.DB_PATH === ':memory:') {
  console.log('DB_PATH is :memory:, nothing to delete.');
  process.exit(0);
}

const targets = [
  config.DB_PATH,
  `${config.DB_PATH}-wal`,
  `${config.DB_PATH}-shm`,
];

let removed = 0;
for (const filePath of targets) {
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
    console.log(`Deleted ${filePath}`);
    removed += 1;
  }
}

if (removed === 0) {
  console.log(`No database files found at ${config.DB_PATH}`);
}
