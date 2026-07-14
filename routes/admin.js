'use strict';

const db = require('../db');
const { json, notFound, conflict, badRequest } = require('../lib/response');
const { readJson } = require('../lib/request');
const v = require('../lib/validate');
const { requireAdmin } = require('../lib/auth');
const notify = require('../lib/notify');
const { serialize: serializeSubmission, fetchById, AGG } = require('./submissions');
const { serialize: serializeCompetition, computeIsOpen } = require('./competitions');

const STATUSES = ['pending', 'under_review', 'approved', 'rejected'];
const COMP_COUNT = `(SELECT COUNT(*) FROM submissions s WHERE s.competition_id = c.id AND s.status = 'approved') AS submission_count`;

function competitionWithStats(id) {
  const row = db.get(`SELECT c.*, ${COMP_COUNT} FROM competitions c WHERE c.id = ?`, [id]);
  if (!row) return null;
  const comp = serializeCompetition(row);
  comp.topSubmissions = topSubmissions(id, 3);
  comp.winner = row.winner_submission_id ? (fetchById(row.winner_submission_id) && serializeSubmission(fetchById(row.winner_submission_id))) : null;
  return comp;
}

// Most-voted approved submissions in a competition (by total vote count).
function topSubmissions(competitionId, limit = 3) {
  return db.all(
    `SELECT s.*, u.display_name AS author_name, c.title AS comp_title, c.slug AS comp_slug, ${AGG},
       (SELECT COUNT(*) FROM ratings r WHERE r.submission_id = s.id) AS vote_count
     FROM submissions s
       JOIN users u ON u.id = s.user_id
       JOIN competitions c ON c.id = s.competition_id
     WHERE s.competition_id = ? AND s.status = 'approved'
     ORDER BY vote_count DESC, public_avg DESC, s.id DESC
     LIMIT ?`,
    [competitionId, limit]
  ).map((r) => ({ ...serializeSubmission(r), voteCount: r.vote_count }));
}

// ---- Moderation queue ----
const listQueue = requireAdmin(async (req, res, ctx) => {
  const status = ctx.query.get('status');
  const where = status ? 'WHERE s.status = ?' : '';
  const params = status ? [v.oneOf(status, 'status', STATUSES)] : [];
  const rows = db.all(
    `SELECT s.*, u.display_name AS author_name, c.title AS comp_title, c.slug AS comp_slug, ${AGG}
     FROM submissions s
       JOIN users u ON u.id = s.user_id
       JOIN competitions c ON c.id = s.competition_id
     ${where}
     ORDER BY s.created_at DESC, s.id DESC
     LIMIT 200`,
    params
  );
  json(res, 200, { items: rows.map((r) => serializeSubmission(r)) });
});

const setStatus = requireAdmin(async (req, res, ctx) => {
  const id = Number(ctx.params.id);
  const body = await readJson(req);
  const status = v.oneOf(body.status, 'status', STATUSES);

  const submission = db.get('SELECT id, user_id, title, status FROM submissions WHERE id = ?', [id]);
  if (!submission) return notFound(res, 'Submission not found');

  const notification = db.transaction(() => {
    db.run('UPDATE submissions SET status = ? WHERE id = ?', [status, id]);
    if (submission.user_id === ctx.user.id) return null;
    return notify.create({
      userId: submission.user_id,
      type: 'status_change',
      title: 'Submission status updated',
      message: `"${submission.title}" is now ${status.replace('_', ' ')}`,
      submissionId: id,
    });
  });
  notify.push(notification);
  json(res, 200, { submission: serializeSubmission(fetchById(id)) });
});

// ---- Competitions management ----
const listCompetitions = requireAdmin(async (req, res) => {
  const rows = db.all(
    `SELECT c.*, ${COMP_COUNT} FROM competitions c ORDER BY c.is_active DESC, c.year DESC, c.id DESC`
  );
  const items = rows.map((r) => {
    const comp = serializeCompetition(r);
    comp.topSubmissions = topSubmissions(r.id, 3);
    comp.winner = r.winner_submission_id ? serializeSubmission(fetchById(r.winner_submission_id)) : null;
    return comp;
  });
  json(res, 200, { competitions: items });
});

const createCompetition = requireAdmin(async (req, res) => {
  const body = await readJson(req);
  const slug = v.str(body.slug, 'slug', { min: 2, max: 80 }).toLowerCase().replace(/[^a-z0-9-]/g, '-');
  const title = v.str(body.title, 'title', { min: 2, max: 120 });
  const year = v.intInRange(body.year, 'year', 2000, 2100);
  const description = v.optionalStr(body.description, 'description', { max: 2000 });
  const opensAt = v.optionalIso(body.submissionOpensAt, 'submissionOpensAt');
  const closesAt = v.optionalIso(body.submissionClosesAt, 'submissionClosesAt');

  if (db.get('SELECT id FROM competitions WHERE slug = ?', [slug])) {
    return conflict(res, 'A competition with that slug already exists');
  }
  const result = db.run(
    `INSERT INTO competitions (slug, title, year, description, is_active, submission_opens_at, submission_closes_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [slug, title, year, description, body.isActive === false ? 0 : 1, opensAt, closesAt]
  );
  json(res, 201, { competition: competitionWithStats(Number(result.lastInsertRowid)) });
});

const updateCompetition = requireAdmin(async (req, res, ctx) => {
  const id = Number(ctx.params.id);
  const existing = db.get('SELECT * FROM competitions WHERE id = ?', [id]);
  if (!existing) return notFound(res, 'Competition not found');

  const body = await readJson(req);
  const title = body.title !== undefined ? v.str(body.title, 'title', { min: 2, max: 120 }) : existing.title;
  const year = body.year !== undefined ? v.intInRange(body.year, 'year', 2000, 2100) : existing.year;
  const description = body.description !== undefined
    ? v.optionalStr(body.description, 'description', { max: 2000 }) : existing.description;
  const isActive = body.isActive !== undefined ? (body.isActive ? 1 : 0) : existing.is_active;
  const opensAt = body.submissionOpensAt !== undefined
    ? v.optionalIso(body.submissionOpensAt, 'submissionOpensAt') : existing.submission_opens_at;
  const closesAt = body.submissionClosesAt !== undefined
    ? v.optionalIso(body.submissionClosesAt, 'submissionClosesAt') : existing.submission_closes_at;

  db.run(
    `UPDATE competitions SET title = ?, year = ?, description = ?, is_active = ?,
       submission_opens_at = ?, submission_closes_at = ? WHERE id = ?`,
    [title, year, description, isActive, opensAt, closesAt, id]
  );
  json(res, 200, { competition: competitionWithStats(id) });
});

// Award (premiate) a submission as the competition winner.
const awardWinner = requireAdmin(async (req, res, ctx) => {
  const id = Number(ctx.params.id);
  const body = await readJson(req);
  const submissionId = v.intInRange(body.submissionId, 'submissionId', 1, Number.MAX_SAFE_INTEGER);

  const comp = db.get('SELECT * FROM competitions WHERE id = ?', [id]);
  if (!comp) return notFound(res, 'Competition not found');
  // A winner can only be chosen once submissions have closed.
  if (computeIsOpen(comp)) {
    return badRequest(res, 'Close submissions before choosing a winner');
  }
  // A finished competition's winner is final and cannot be changed.
  if (comp.winner_submission_id) {
    return badRequest(res, 'A winner has already been chosen for this competition');
  }
  const sub = db.get('SELECT id, user_id, title FROM submissions WHERE id = ? AND competition_id = ?', [submissionId, id]);
  if (!sub) return badRequest(res, 'Submission is not part of this competition');

  const notification = db.transaction(() => {
    db.run('UPDATE competitions SET winner_submission_id = ? WHERE id = ?', [submissionId, id]);
    if (sub.user_id === ctx.user.id) return null;
    return notify.create({
      userId: sub.user_id,
      type: 'status_change',
      title: 'You won! 🏆',
      message: `"${sub.title}" was awarded the winner of ${comp.title}`,
      submissionId,
    });
  });
  notify.push(notification);
  json(res, 200, { competition: competitionWithStats(id) });
});

function registerRoutes(router) {
  router.get('/api/admin/submissions', listQueue);
  router.patch('/api/admin/submissions/:id', setStatus);
  router.get('/api/admin/competitions', listCompetitions);
  router.post('/api/admin/competitions', createCompetition);
  router.patch('/api/admin/competitions/:id', updateCompetition);
  router.post('/api/admin/competitions/:id/award', awardWinner);
}

module.exports = { registerRoutes };
