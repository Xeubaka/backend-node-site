'use strict';

const db = require('../db');
const { json, conflict, unauthorized } = require('../lib/response');
const { readJson } = require('../lib/request');
const v = require('../lib/validate');
const { hashPassword, verifyPassword, signToken, guard } = require('../lib/auth');

function publicUser(row) {
  return { id: row.id, email: row.email, displayName: row.display_name, role: row.role };
}

async function register(req, res) {
  const body = await readJson(req);
  const email = v.email(body.email);
  const password = v.str(body.password, 'password', { min: 8, max: 200 });
  const displayName = v.str(body.displayName, 'displayName', { min: 2, max: 80 });

  const existing = db.get('SELECT id FROM users WHERE email = ?', [email]);
  if (existing) return conflict(res, 'Email already registered');

  const result = db.run(
    'INSERT INTO users (email, password_hash, display_name, role) VALUES (?, ?, ?, ?)',
    [email, hashPassword(password), displayName, 'user']
  );
  const user = db.get('SELECT * FROM users WHERE id = ?', [Number(result.lastInsertRowid)]);
  const token = signToken({ sub: user.id, role: user.role, email: user.email });
  json(res, 201, { token, user: publicUser(user) });
}

async function login(req, res) {
  const body = await readJson(req);
  const email = v.email(body.email);
  const password = v.str(body.password, 'password', { min: 1, max: 200 });

  const user = db.get('SELECT * FROM users WHERE email = ?', [email]);
  if (!user || !verifyPassword(password, user.password_hash)) {
    return unauthorized(res, 'Invalid email or password');
  }
  const token = signToken({ sub: user.id, role: user.role, email: user.email });
  json(res, 200, { token, user: publicUser(user) });
}

const me = guard(async (req, res, ctx) => {
  const user = db.get('SELECT * FROM users WHERE id = ?', [ctx.user.id]);
  if (!user) return unauthorized(res);
  json(res, 200, { user: publicUser(user) });
});

// Stateless JWT: logout is a client-side token discard. Endpoint exists for
// symmetry and future revocation.
const logout = guard(async (req, res) => {
  json(res, 200, { ok: true });
});

function registerRoutes(router) {
  router.post('/api/auth/register', register);
  router.post('/api/auth/login', login);
  router.get('/api/auth/me', me);
  router.post('/api/auth/logout', logout);
}

module.exports = { registerRoutes, publicUser };
