'use strict';

// Central config, read once from the environment. Fails fast on missing
// required values so misconfiguration surfaces at startup, not mid-request.

const path = require('node:path');

function required(name) {
  const v = process.env[name];
  if (v === undefined || v === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return v;
}

function optional(name, fallback) {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}

const config = {
  port: Number(optional('PORT', '3000')),
  dbPath: path.resolve(optional('DB_PATH', './data/app.db')),
  uploadDir: path.resolve(optional('UPLOAD_DIR', './uploads')),
  sessionSecret: required('SESSION_SECRET'),
  admin: {
    email: required('ADMIN_EMAIL'),
    password: required('ADMIN_PASSWORD'),
  },
  // Demo/test author account, seeded on first boot. Per-environment so different
  // deployments get their own credentials.
  demo: {
    email: optional('DEMO_EMAIL', 'demo@horus.test'),
    password: optional('DEMO_PASSWORD', 'demo12345'),
    name: optional('DEMO_NAME', 'Demo Designer'),
  },
  // JWT lifetime in seconds (24h).
  tokenTtlSeconds: Number(optional('TOKEN_TTL_SECONDS', String(60 * 60 * 24))),
  // Max upload size for submission images (bytes).
  maxUploadBytes: Number(optional('MAX_UPLOAD_BYTES', String(10 * 1024 * 1024))),
};

module.exports = config;
