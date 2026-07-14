'use strict';

// Small validation helpers. Each throws HttpError(400) on failure so routes can
// validate at the boundary and let the router turn it into the error envelope.

const { HttpError } = require('./response');

function fail(msg) {
  throw new HttpError(400, 'bad_request', msg);
}

// Strip NUL and C0/C1 control characters (keep tab/newline/carriage-return).
// Note: SQL injection is already prevented everywhere by parameterized queries
// (see db/index.js) and output XSS by escaping on render; this is defence in
// depth to keep stored text clean.
function sanitize(value) {
  // Remove NUL + C0 controls (0x00-0x1F) and DEL/C1 (0x7F-0x9F), but keep
  // tab (0x09), newline (0x0A), carriage return (0x0D).
  // eslint-disable-next-line no-control-regex
  return String(value).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/g, '');
}

// Required trimmed + sanitized string with optional length bounds.
function str(value, field, { min = 1, max = 5000 } = {}) {
  if (typeof value !== 'string') fail(`${field} is required`);
  const trimmed = sanitize(value).trim();
  if (trimmed.length < min) fail(`${field} must be at least ${min} character(s)`);
  if (trimmed.length > max) fail(`${field} must be at most ${max} character(s)`);
  return trimmed;
}

// Optional trimmed string ('' when absent).
function optionalStr(value, field, opts = {}) {
  if (value === undefined || value === null || value === '') return '';
  return str(value, field, { min: 0, ...opts });
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function email(value) {
  const v = str(value, 'email', { max: 254 }).toLowerCase();
  if (!EMAIL_RE.test(v)) fail('email is invalid');
  return v;
}

function intInRange(value, field, min, max) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    fail(`${field} must be an integer between ${min} and ${max}`);
  }
  return n;
}

function oneOf(value, field, allowed) {
  if (!allowed.includes(value)) {
    fail(`${field} must be one of: ${allowed.join(', ')}`);
  }
  return value;
}

// Optional ISO-8601 datetime string; returns null when absent.
function optionalIso(value, field) {
  if (value === undefined || value === null || value === '') return null;
  const s = String(value).trim();
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) fail(`${field} must be a valid date`);
  return d.toISOString();
}

module.exports = { str, optionalStr, email, intInRange, oneOf, optionalIso, sanitize, fail };
