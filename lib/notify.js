'use strict';

// Notifications: create() writes the row (call it INSIDE the triggering
// transaction); push() delivers it over WebSocket (call it AFTER commit, so we
// never push something that got rolled back). The DB row is the source of truth;
// the socket is the fast path.

const db = require('../db');
const ws = require('./ws');

function create({ userId, type, title, message = '', submissionId = null }) {
  const res = db.run(
    `INSERT INTO notifications (user_id, type, title, message, submission_id)
     VALUES (?, ?, ?, ?, ?)`,
    [userId, type, title, message, submissionId]
  );
  return db.get('SELECT * FROM notifications WHERE id = ?', [res.lastInsertRowid]);
}

function push(notification) {
  if (!notification) return;
  ws.pushToUser(notification.user_id, { type: 'notification', notification });
}

// Convenience: create in a caller-provided transaction is not possible here
// (db.transaction wraps a fn), so routes typically do:
//   const n = db.transaction(() => { ...change...; return notify.create({...}); });
//   notify.push(n);

module.exports = { create, push };
