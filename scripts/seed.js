'use strict';

// CLI: migrate + seed. Run with: npm run seed
const config = require('../config');
const db = require('../db');
const { seed } = require('../db/seed');

db.init(config.dbPath);
db.migrate();
const result = seed();
// eslint-disable-next-line no-console
console.log('Seed complete:', result);
db.close();
