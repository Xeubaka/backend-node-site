'use strict';
// Unit tests for lib/auth (passwords + JWT) and lib/ws (frame codec + handshake).

process.env.SESSION_SECRET = 'unit-secret';
process.env.ADMIN_EMAIL = 'admin@horus.test';
process.env.ADMIN_PASSWORD = 'admin12345';
process.env.DB_PATH = ':memory:';

const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');

const auth = require('../lib/auth');
const ws = require('../lib/ws');

// ---- Passwords ----
test('password hash + verify roundtrip', () => {
  const stored = auth.hashPassword('correct horse');
  assert.ok(stored.includes(':'));
  assert.equal(auth.verifyPassword('correct horse', stored), true);
  assert.equal(auth.verifyPassword('wrong', stored), false);
});

test('verifyPassword handles malformed input', () => {
  assert.equal(auth.verifyPassword('x', 'not-a-hash'), false);
});

// ---- JWT ----
test('JWT sign + verify roundtrip carries claims', () => {
  const token = auth.signToken({ sub: 42, role: 'admin', email: 'a@b.com' });
  const payload = auth.verifyToken(token);
  assert.equal(payload.sub, 42);
  assert.equal(payload.role, 'admin');
  assert.ok(payload.exp > payload.iat);
});

test('JWT rejects tampered signature', () => {
  const token = auth.signToken({ sub: 1 });
  const tampered = token.slice(0, -2) + (token.endsWith('a') ? 'bb' : 'aa');
  assert.equal(auth.verifyToken(tampered), null);
});

test('JWT rejects expired token', () => {
  const token = auth.signToken({ sub: 1 }, -10); // already expired
  assert.equal(auth.verifyToken(token), null);
});

test('userFromRequest parses Bearer header', () => {
  const token = auth.signToken({ sub: 7, role: 'user', email: 'z@z.com' });
  const user = auth.userFromRequest({ headers: { authorization: 'Bearer ' + token } });
  assert.equal(user.id, 7);
  assert.equal(user.role, 'user');
  assert.equal(auth.userFromRequest({ headers: {} }), null);
});

// ---- WebSocket frame codec ----
test('ws acceptKey matches RFC 6455 example', () => {
  // The canonical example from the spec.
  assert.equal(ws.acceptKey('dGhlIHNhbXBsZSBub25jZQ=='), 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
});

test('ws encode -> decode roundtrip (unmasked server frame parsed by masking test)', () => {
  // Encode a server frame, then hand-build a masked client frame and decode it.
  const text = 'hello world ' + 'x'.repeat(200); // exercises 16-bit length path
  const encoded = ws.encodeFrame(text);
  // Server frames are unmasked; decodeFrame handles masked client frames, so
  // build a masked frame to verify decode.
  const payload = Buffer.from(text, 'utf8');
  const mask = crypto.randomBytes(4);
  const masked = Buffer.allocUnsafe(payload.length);
  for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
  const header = Buffer.alloc(4);
  header[0] = 0x81;                 // FIN + text
  header[1] = 0x80 | 126;           // masked + 16-bit len
  header.writeUInt16BE(payload.length, 2);
  const frame = Buffer.concat([header, mask, masked]);

  const decoded = ws.decodeFrame(frame);
  assert.equal(decoded.opcode, 0x1);
  assert.equal(decoded.payload.toString('utf8'), text);
  assert.equal(decoded.rest.length, 0);
  // sanity: encoded server frame is unmasked and starts with 0x81
  assert.equal(encoded[0], 0x81);
});

test('ws decodeFrame returns null on incomplete buffer', () => {
  assert.equal(ws.decodeFrame(Buffer.from([0x81])), null);
});

test('ws pushToUser returns 0 when user has no sockets', () => {
  assert.equal(ws.pushToUser(999999, { hello: 1 }), 0);
});
