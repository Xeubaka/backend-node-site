'use strict';

const db = require('../db');
const { json, notFound } = require('../lib/response');
const { guard } = require('../lib/auth');

function serialize(row) {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    message: row.message,
    submissionId: row.submission_id,
    isRead: !!row.is_read,
    createdAt: row.created_at,
  };
}

function unreadCount(userId) {
  return db.get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND is_read = 0', [userId]).n;
}

const list = guard(async (req, res, ctx) => {
  const onlyUnread = ctx.query.get('unread') === '1';
  const rows = db.all(
    `SELECT * FROM notifications
     WHERE user_id = ? ${onlyUnread ? 'AND is_read = 0' : ''}
     ORDER BY created_at DESC, id DESC
     LIMIT 100`,
    [ctx.user.id]
  );
  json(res, 200, { notifications: rows.map(serialize), unreadCount: unreadCount(ctx.user.id) });
});

const markRead = guard(async (req, res, ctx) => {
  const id = Number(ctx.params.id);
  const row = db.get('SELECT id FROM notifications WHERE id = ? AND user_id = ?', [id, ctx.user.id]);
  if (!row) return notFound(res, 'Notification not found');
  db.run('UPDATE notifications SET is_read = 1 WHERE id = ?', [id]);
  json(res, 200, { ok: true, unreadCount: unreadCount(ctx.user.id) });
});

const markAllRead = guard(async (req, res, ctx) => {
  db.run('UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0', [ctx.user.id]);
  json(res, 200, { ok: true, unreadCount: 0 });
});

function registerRoutes(router) {
  router.get('/api/notifications', list);
  router.patch('/api/notifications/:id/read', markRead);
  router.post('/api/notifications/read-all', markAllRead);
}

module.exports = { registerRoutes };
