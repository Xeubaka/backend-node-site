'use strict';

// CLI: apply pending migrations. Run with: npm run migrate
const config = require('../config');
const db = require('../db');

db.init(config.dbPath);
const applied = db.migrate();
// eslint-disable-next-line no-console
console.log(`Migrations up to date (${applied.length} file(s) known).`);
db.close();
