'use strict';

const db = require('../db');
const { json, notFound } = require('../lib/response');
const { readJson } = require('../lib/request');
const v = require('../lib/validate');
const { guard } = require('../lib/auth');
const notify = require('../lib/notify');

function serialize(row) {
  return {
    id: row.id,
    body: row.body,
    author: { id: row.user_id, name: row.author_name },
    isAdmin: row.author_role === 'admin',
    createdAt: row.created_at,
  };
}

async function listComments(req, res, ctx) {
  const id = Number(ctx.params.id);
  const submission = db.get('SELECT id FROM submissions WHERE id = ?', [id]);
  if (!submission) return notFound(res, 'Submission not found');

  const rows = db.all(
    `SELECT c.*, u.display_name AS author_name, u.role AS author_role
     FROM comments c JOIN users u ON u.id = c.user_id
     WHERE c.submission_id = ?
     ORDER BY c.created_at ASC, c.id ASC`,
    [id]
  );
  json(res, 200, { comments: rows.map(serialize) });
}

const addComment = guard(async (req, res, ctx) => {
  const id = Number(ctx.params.id);
  const body = await readJson(req);
  const text = v.str(body.body, 'body', { min: 1, max: 2000 });

  const submission = db.get('SELECT id, user_id, title FROM submissions WHERE id = ?', [id]);
  if (!submission) return notFound(res, 'Submission not found');

  const { row, notification } = db.transaction(() => {
    const result = db.run(
      'INSERT INTO comments (submission_id, user_id, body) VALUES (?, ?, ?)',
      [id, ctx.user.id, text]
    );
    const created = db.get(
      `SELECT c.*, u.display_name AS author_name, u.role AS author_role
       FROM comments c JOIN users u ON u.id = c.user_id WHERE c.id = ?`,
      [Number(result.lastInsertRowid)]
    );
    // Notify the owner unless they are the commenter.
    let n = null;
    if (submission.user_id !== ctx.user.id) {
      n = notify.create({
        userId: submission.user_id,
        type: 'comment',
        title: 'New comment on your submission',
        message: `${created.author_name} commented on "${submission.title}"`,
        submissionId: id,
      });
    }
    return { row: created, notification: n };
  });
  notify.push(notification);

  json(res, 201, { comment: serialize(row) });
});

function registerRoutes(router) {
  router.get('/api/submissions/:id/comments', listComments);
  router.post('/api/submissions/:id/comments', addComment);
}

module.exports = { registerRoutes };
