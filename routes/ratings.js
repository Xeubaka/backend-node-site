'use strict';

const db = require('../db');
const { json, notFound } = require('../lib/response');
const { readJson } = require('../lib/request');
const v = require('../lib/validate');
const { guard, userFromRequest } = require('../lib/auth');
const notify = require('../lib/notify');

// Aggregates for a submission, split by author role, plus the viewer's vote.
function aggregates(submissionId, viewerId) {
  const pub = db.get(
    `SELECT ROUND(AVG(r.stars), 2) AS avg, COUNT(*) AS count
     FROM ratings r JOIN users u ON u.id = r.user_id
     WHERE r.submission_id = ? AND u.role = 'user'`,
    [submissionId]
  );
  const judge = db.get(
    `SELECT ROUND(AVG(r.stars), 2) AS avg, COUNT(*) AS count
     FROM ratings r JOIN users u ON u.id = r.user_id
     WHERE r.submission_id = ? AND u.role = 'admin'`,
    [submissionId]
  );
  let myVote = null;
  if (viewerId) {
    const rv = db.get('SELECT stars FROM ratings WHERE submission_id = ? AND user_id = ?', [submissionId, viewerId]);
    if (rv) myVote = rv.stars;
  }
  return {
    publicAvg: pub.avg || 0,
    publicCount: pub.count || 0,
    judgeAvg: judge.avg || 0,
    judgeCount: judge.count || 0,
    myVote,
  };
}

async function getRatings(req, res, ctx) {
  const id = Number(ctx.params.id);
  const submission = db.get('SELECT id FROM submissions WHERE id = ?', [id]);
  if (!submission) return notFound(res, 'Submission not found');
  const viewer = userFromRequest(req);
  json(res, 200, { ratings: aggregates(id, viewer ? viewer.id : null) });
}

const putRating = guard(async (req, res, ctx) => {
  const id = Number(ctx.params.id);
  const body = await readJson(req);
  const stars = v.intInRange(body.stars, 'stars', 1, 5);

  const submission = db.get('SELECT id, user_id, title FROM submissions WHERE id = ?', [id]);
  if (!submission) return notFound(res, 'Submission not found');

  const isAdmin = ctx.user.role === 'admin';
  const notNeeded = !isAdmin || submission.user_id === ctx.user.id;

  const notification = db.transaction(() => {
    db.run(
      `INSERT INTO ratings (submission_id, user_id, stars) VALUES (?, ?, ?)
       ON CONFLICT(submission_id, user_id)
       DO UPDATE SET stars = excluded.stars, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
      [id, ctx.user.id, stars]
    );
    // Only an admin's rating is a "judging" event that notifies the owner.
    if (notNeeded) return null;
    return notify.create({
      userId: submission.user_id,
      type: 'judged',
      title: 'Your submission was judged',
      message: `An admin rated "${submission.title}" ${stars}★`,
      submissionId: id,
    });
  });
  notify.push(notification);

  json(res, 200, { ratings: aggregates(id, ctx.user.id) });
});

function registerRoutes(router) {
  router.get('/api/submissions/:id/ratings', getRatings);
  router.put('/api/submissions/:id/ratings', putRating);
}

module.exports = { registerRoutes, aggregates };
