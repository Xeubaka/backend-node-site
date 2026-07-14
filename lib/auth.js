'use strict';

// Password hashing (scrypt) and hand-rolled JWT (HMAC-SHA256) — all on the
// standard library, no jsonwebtoken. Plus guard()/requireAdmin() wrappers.

const crypto = require('node:crypto');
const config = require('../config');
const { unauthorized, forbidden } = require('./response');

// ---- Passwords -------------------------------------------------------------

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  if (typeof stored !== 'string' || !stored.includes(':')) return false;
  const [saltHex, hashHex] = stored.split(':');
  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(String(password), salt, expected.length);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

// ---- JWT (HS256) -----------------------------------------------------------

function base64url(buf) {
  return Buffer.from(buf).toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function base64urlJson(obj) {
  return base64url(Buffer.from(JSON.stringify(obj), 'utf8'));
}
function sign(data) {
  return base64url(crypto.createHmac('sha256', config.sessionSecret).update(data).digest());
}

// payload gets `iat` and `exp` added automatically.
function signToken(payload, ttlSeconds = config.tokenTtlSeconds) {
  const header = { alg: 'HS256', typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const body = { ...payload, iat: now, exp: now + ttlSeconds };
  const head = base64urlJson(header);
  const claims = base64urlJson(body);
  const signature = sign(`${head}.${claims}`);
  return `${head}.${claims}.${signature}`;
}

// Returns the decoded payload, or null if invalid/expired.
function verifyToken(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [head, claims, signature] = parts;
  const expected = sign(`${head}.${claims}`);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(claims, 'base64').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof payload.exp === 'number' && Math.floor(Date.now() / 1000) >= payload.exp) {
    return null;
  }
  return payload;
}

// ---- Request auth ----------------------------------------------------------

// Extract and verify the bearer token; returns { id, role, email } or null.
function userFromRequest(req) {
  const header = req.headers['authorization'] || '';
  const m = /^Bearer\s+(.+)$/i.exec(header);
  if (!m) return null;
  const payload = verifyToken(m[1]);
  if (!payload || !payload.sub) return null;
  return { id: Number(payload.sub), role: payload.role || 'user', email: payload.email };
}

// Wrap a handler so it only runs for authenticated users; sets ctx.user.
function guard(handler) {
  return async (req, res, ctx) => {
    const user = userFromRequest(req);
    if (!user) return unauthorized(res);
    ctx.user = user;
    return handler(req, res, ctx);
  };
}

// Wrap a handler so it only runs for admins.
function requireAdmin(handler) {
  return async (req, res, ctx) => {
    const user = userFromRequest(req);
    if (!user) return unauthorized(res);
    if (user.role !== 'admin') return forbidden(res, 'Admin access required');
    ctx.user = user;
    return handler(req, res, ctx);
  };
}

module.exports = {
  hashPassword,
  verifyPassword,
  signToken,
  verifyToken,
  userFromRequest,
  guard,
  requireAdmin,
};
