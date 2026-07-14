'use strict';
// Full-stack integration tests over a real HTTP server against an in-memory DB.
// Sets env before requiring app modules (config reads env at load).

process.env.SESSION_SECRET = 'test-secret';
process.env.ADMIN_EMAIL = 'admin@horus.test';
process.env.ADMIN_PASSWORD = 'admin12345';
process.env.DB_PATH = ':memory:';
process.env.UPLOAD_DIR = require('node:os').tmpdir() + '/horus_test_uploads';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');

const db = require('../db');
const { seed } = require('../db/seed');
const { createServer } = require('../server');

let server;
let port;

function req(method, path, { token, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = 'Bearer ' + token;
    if (data) headers['Content-Length'] = Buffer.byteLength(data);
    const r = http.request({ port, method, path, headers }, (res) => {
      let buf = '';
      res.on('data', (c) => (buf += c));
      res.on('end', () => resolve({ status: res.statusCode, body: buf ? JSON.parse(buf) : null }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

before(async () => {
  db.init(':memory:');
  db.migrate();
  seed();
  server = createServer();
  await new Promise((r) => server.listen(0, r));
  port = server.address().port;
});

after(() => {
  server.close();
  db.close();
});

test('health returns ok', async () => {
  const res = await req('GET', '/api/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'ok');
});

test('register + duplicate + login + me', async () => {
  let res = await req('POST', '/api/auth/register', { body: { email: 'u1@test.com', password: 'password123', displayName: 'User One' } });
  assert.equal(res.status, 201);
  assert.ok(res.body.token);
  const token = res.body.token;

  res = await req('POST', '/api/auth/register', { body: { email: 'u1@test.com', password: 'password123', displayName: 'Dup' } });
  assert.equal(res.status, 409);

  res = await req('GET', '/api/auth/me', { token });
  assert.equal(res.status, 200);
  assert.equal(res.body.user.email, 'u1@test.com');
  assert.equal(res.body.user.role, 'user');
});

test('validation: short password rejected', async () => {
  const res = await req('POST', '/api/auth/register', { body: { email: 'x@y.com', password: 'short', displayName: 'Xy' } });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'bad_request');
});

test('gallery lists seeded approved submissions', async () => {
  const res = await req('GET', '/api/submissions?limit=20');
  assert.equal(res.status, 200);
  // 6 in the 2025 competition + 3 in the seeded 2024 competition.
  assert.equal(res.body.total, 9);
  assert.equal(res.body.items.length, 9);
});

test('admin routes enforce role', async () => {
  const anon = await req('GET', '/api/admin/submissions');
  assert.equal(anon.status, 401);

  const userReg = await req('POST', '/api/auth/register', { body: { email: 'plain@test.com', password: 'password123', displayName: 'Plain' } });
  const forbidden = await req('GET', '/api/admin/submissions', { token: userReg.body.token });
  assert.equal(forbidden.status, 403);

  const login = await req('POST', '/api/auth/login', { body: { email: 'admin@horus.test', password: 'admin12345' } });
  const ok = await req('GET', '/api/admin/submissions', { token: login.body.token });
  assert.equal(ok.status, 200);
  assert.ok(Array.isArray(ok.body.items));
});

test('voting: public avg, judge score, invalid rejected, upsert', async () => {
  const user = (await req('POST', '/api/auth/login', { body: { email: 'u1@test.com', password: 'password123' } })).body.token;
  const admin = (await req('POST', '/api/auth/login', { body: { email: 'admin@horus.test', password: 'admin12345' } })).body.token;
  const subId = (await req('GET', '/api/submissions')).body.items[0].id;

  let res = await req('PUT', `/api/submissions/${subId}/ratings`, { token: user, body: { stars: 4 } });
  assert.equal(res.status, 200);
  assert.equal(res.body.ratings.publicAvg, 4);
  assert.equal(res.body.ratings.publicCount, 1);

  // upsert: same user re-votes, count stays 1
  res = await req('PUT', `/api/submissions/${subId}/ratings`, { token: user, body: { stars: 2 } });
  assert.equal(res.body.ratings.publicAvg, 2);
  assert.equal(res.body.ratings.publicCount, 1);

  // invalid
  res = await req('PUT', `/api/submissions/${subId}/ratings`, { token: user, body: { stars: 9 } });
  assert.equal(res.status, 400);

  // admin rating -> judge score, not public
  res = await req('PUT', `/api/submissions/${subId}/ratings`, { token: admin, body: { stars: 5 } });
  assert.equal(res.body.ratings.judgeAvg, 5);
  assert.equal(res.body.ratings.judgeCount, 1);
  assert.equal(res.body.ratings.publicCount, 1);
});

test('comments: admin label + escaping preserved', async () => {
  const admin = (await req('POST', '/api/auth/login', { body: { email: 'admin@horus.test', password: 'admin12345' } })).body.token;
  const subId = (await req('GET', '/api/submissions')).body.items[0].id;

  const created = await req('POST', `/api/submissions/${subId}/comments`, { token: admin, body: { body: 'Great work' } });
  assert.equal(created.status, 201);
  assert.equal(created.body.comment.isAdmin, true);

  const list = await req('GET', `/api/submissions/${subId}/comments`);
  assert.equal(list.status, 200);
  assert.ok(list.body.comments.length >= 1);
});

test('notifications created for owner on admin actions', async () => {
  const admin = (await req('POST', '/api/auth/login', { body: { email: 'admin@horus.test', password: 'admin12345' } })).body.token;
  const demo = (await req('POST', '/api/auth/login', { body: { email: 'demo@horus.test', password: 'demo12345' } })).body.token;
  const subId = (await req('GET', '/api/submissions')).body.items[2].id; // owned by demo

  await req('PUT', `/api/submissions/${subId}/ratings`, { token: admin, body: { stars: 5 } });      // judged
  await req('POST', `/api/submissions/${subId}/comments`, { token: admin, body: { body: 'hi' } });  // comment
  await req('PATCH', `/api/admin/submissions/${subId}`, { token: admin, body: { status: 'under_review' } }); // status_change

  const res = await req('GET', '/api/notifications', { token: demo });
  assert.equal(res.status, 200);
  // Scope to this submission — the demo author owns other seeded submissions too.
  const types = res.body.notifications
    .filter((n) => n.submissionId === subId)
    .map((n) => n.type)
    .sort();
  assert.deepEqual(types, ['comment', 'judged', 'status_change']);
  assert.ok(res.body.unreadCount >= 3);

  // mark all read clears the badge
  const mark = await req('POST', '/api/notifications/read-all', { token: demo });
  assert.equal(mark.body.unreadCount, 0);
});

test('admin creates competition', async () => {
  const admin = (await req('POST', '/api/auth/login', { body: { email: 'admin@horus.test', password: 'admin12345' } })).body.token;
  const res = await req('POST', '/api/admin/competitions', { token: admin, body: { slug: 'horus-2026', title: 'Horus 2026', year: 2026 } });
  assert.equal(res.status, 201);
  assert.equal(res.body.competition.slug, 'horus-2026');

  const list = await req('GET', '/api/competitions');
  assert.ok(list.body.competitions.some((c) => c.slug === 'horus-2026'));
});

test('submissions carry competition info for badges', async () => {
  const res = await req('GET', '/api/submissions?limit=20');
  const s = res.body.items[0];
  assert.ok(s.competition, 'submission has a competition');
  assert.ok(s.competition.slug && s.competition.title);
  // At least one submission is in the 2025 competition.
  assert.ok(res.body.items.some((x) => x.competition.slug === 'horus-awards-2025'));
});

test('open competitions filter reflects the window', async () => {
  const all = await req('GET', '/api/competitions');
  const seeded = all.body.competitions.find((c) => c.slug === 'horus-awards-2025');
  assert.equal(seeded.isOpen, true);
  assert.ok(seeded.submissionOpensAt && seeded.submissionClosesAt);

  const open = await req('GET', '/api/competitions?open=1');
  assert.ok(open.body.competitions.every((c) => c.isOpen === true));
});

test('my submissions returns the caller\'s own, any status', async () => {
  const demo = (await req('POST', '/api/auth/login', { body: { email: 'demo@horus.test', password: 'demo12345' } })).body.token;
  const res = await req('GET', '/api/submissions/mine', { token: demo });
  assert.equal(res.status, 200);
  assert.ok(res.body.items.length >= 6);
  assert.ok(res.body.items.every((s) => s.author.id));

  const anon = await req('GET', '/api/submissions/mine');
  assert.equal(anon.status, 401);
});

test('admin awards a competition winner and lists stats', async () => {
  const admin = (await req('POST', '/api/auth/login', { body: { email: 'admin@horus.test', password: 'admin12345' } })).body.token;
  const compId = (await req('GET', '/api/competitions')).body.competitions.find((c) => c.slug === 'horus-awards-2025').id;
  const subId = (await req('GET', '/api/submissions?limit=20')).body.items
    .find((s) => s.competition.slug === 'horus-awards-2025').id;

  // A winner cannot be chosen while submissions are still open.
  const tooEarly = await req('POST', `/api/admin/competitions/${compId}/award`, { token: admin, body: { submissionId: subId } });
  assert.equal(tooEarly.status, 400);

  // Close submissions, then awarding is allowed.
  await req('PATCH', `/api/admin/competitions/${compId}`, { token: admin, body: { submissionClosesAt: new Date(Date.now() - 1000).toISOString() } });
  const award = await req('POST', `/api/admin/competitions/${compId}/award`, { token: admin, body: { submissionId: subId } });
  assert.equal(award.status, 200);
  assert.equal(award.body.competition.winnerSubmissionId, subId);
  assert.ok(award.body.competition.winner);

  // the winner is final — a second award is rejected
  const relock = await req('POST', `/api/admin/competitions/${compId}/award`, { token: admin, body: { submissionId: subId } });
  assert.equal(relock.status, 400);
  assert.match(relock.body.error.message, /already been chosen/i);

  const stats = await req('GET', '/api/admin/competitions', { token: admin });
  assert.equal(stats.status, 200);
  const comp = stats.body.competitions.find((c) => c.id === compId);
  assert.ok(Array.isArray(comp.topSubmissions));
});

test('public awards lists all competitions with winner + contestants', async () => {
  const res = await req('GET', '/api/awards');
  assert.equal(res.status, 200);
  assert.ok(res.body.competitions.length >= 2);
  // The seeded 2024 competition is closed and always has an awarded winner.
  const past = res.body.competitions.find((c) => c.slug === 'horus-awards-2024');
  assert.ok(past);
  assert.equal(past.isOpen, false);
  assert.ok(Array.isArray(past.entries) && past.entries.length >= 1);
  assert.ok(past.winner && past.winner.id);
});
