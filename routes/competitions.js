'use strict';

const db = require('../db');
const { json, notFound } = require('../lib/response');

// Is the competition currently accepting submissions?
function computeIsOpen(row, now = Date.now()) {
  if (!row.is_active) return false;
  if (row.submission_opens_at && now < Date.parse(row.submission_opens_at)) return false;
  if (row.submission_closes_at && now > Date.parse(row.submission_closes_at)) return false;
  return true;
}

function serialize(row) {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    year: row.year,
    description: row.description,
    isActive: !!row.is_active,
    isOpen: computeIsOpen(row),
    submissionOpensAt: row.submission_opens_at || null,
    submissionClosesAt: row.submission_closes_at || null,
    winnerSubmissionId: row.winner_submission_id || null,
    submissionCount: row.submission_count != null ? row.submission_count : undefined,
    createdAt: row.created_at,
  };
}

const COUNT = `(SELECT COUNT(*) FROM submissions s WHERE s.competition_id = c.id AND s.status = 'approved') AS submission_count`;

async function list(req, res, ctx) {
  const onlyOpen = ctx.query.get('open') === '1';
  const rows = db.all(
    `SELECT c.*, ${COUNT} FROM competitions c
     ORDER BY c.is_active DESC, c.year DESC, c.id DESC`
  );
  let items = rows.map(serialize);
  if (onlyOpen) items = items.filter((c) => c.isOpen);
  json(res, 200, { competitions: items });
}

async function detail(req, res, ctx) {
  const row = db.get(
    `SELECT c.*, ${COUNT} FROM competitions c WHERE c.slug = ?`,
    [ctx.params.slug]
  );
  if (!row) return notFound(res, 'Competition not found');
  json(res, 200, { competition: serialize(row) });
}

// Public "awards" view: every competition (open and closed) with its winner and
// full list of contestants. Powers the awards carousel.
async function awards(req, res) {
  // Lazy require avoids a load-order cycle at module top.
  const subs = require('./submissions');
  const rows = db.all(
    `SELECT c.*, ${COUNT} FROM competitions c ORDER BY c.year DESC, c.id DESC`
  );
  const competitions = rows.map((row) => {
    const comp = serialize(row);
    comp.entries = subs.approvedByCompetition(row.id);
    comp.winner = row.winner_submission_id
      ? (subs.fetchById(row.winner_submission_id) && subs.serialize(subs.fetchById(row.winner_submission_id)))
      : null;
    return comp;
  });
  json(res, 200, { competitions });
}

function registerRoutes(router) {
  router.get('/api/competitions', list);
  router.get('/api/awards', awards);
  router.get('/api/competitions/:slug', detail);
}

module.exports = { registerRoutes, serialize, computeIsOpen };
