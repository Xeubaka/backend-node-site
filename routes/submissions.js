'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const db = require('../db');
const config = require('../config');
const { json, notFound, badRequest, HttpError } = require('../lib/response');
const { readMultipart } = require('../lib/request');
const v = require('../lib/validate');
const { guard, userFromRequest } = require('../lib/auth');

const CATEGORIES = ['kitchen', 'bathroom', 'living', 'outdoor', 'commercial', 'other'];
const IMAGE_TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' };

// SELECT fragment computing rating aggregates split by author role.
const AGG = `
  (SELECT ROUND(AVG(r.stars), 2) FROM ratings r JOIN users ru ON ru.id = r.user_id
     WHERE r.submission_id = s.id AND ru.role = 'user') AS public_avg,
  (SELECT COUNT(*) FROM ratings r JOIN users ru ON ru.id = r.user_id
     WHERE r.submission_id = s.id AND ru.role = 'user') AS public_count,
  (SELECT ROUND(AVG(r.stars), 2) FROM ratings r JOIN users ru ON ru.id = r.user_id
     WHERE r.submission_id = s.id AND ru.role = 'admin') AS judge_avg,
  (SELECT COUNT(*) FROM ratings r JOIN users ru ON ru.id = r.user_id
     WHERE r.submission_id = s.id AND ru.role = 'admin') AS judge_count`;

function serialize(row, myVote = null) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    category: row.category,
    status: row.status,
    imageUrl: row.image_path || null,
    author: { id: row.user_id, name: row.author_name },
    competitionId: row.competition_id,
    competition: row.comp_title
      ? { id: row.competition_id, title: row.comp_title, slug: row.comp_slug }
      : null,
    createdAt: row.created_at,
    ratings: {
      publicAvg: row.public_avg || 0,
      publicCount: row.public_count || 0,
      judgeAvg: row.judge_avg || 0,
      judgeCount: row.judge_count || 0,
      myVote,
    },
  };
}

// Common FROM/JOIN so every query carries author + competition for badges.
const FROM = `FROM submissions s
     JOIN users u ON u.id = s.user_id
     JOIN competitions c ON c.id = s.competition_id`;
const COLS = `s.*, u.display_name AS author_name, c.title AS comp_title, c.slug AS comp_slug`;

function fetchById(id) {
  return db.get(`SELECT ${COLS}, ${AGG} ${FROM} WHERE s.id = ?`, [id]);
}

// All approved submissions in a competition, serialized (for the awards page).
function approvedByCompetition(competitionId) {
  return db.all(
    `SELECT ${COLS}, ${AGG} ${FROM}
     WHERE s.competition_id = ? AND s.status = 'approved'
     ORDER BY s.created_at DESC, s.id DESC`,
    [competitionId]
  ).map((r) => serialize(r));
}

async function list(req, res, ctx) {
  const page = Math.max(1, Number(ctx.query.get('page')) || 1);
  const limit = Math.min(48, Math.max(1, Number(ctx.query.get('limit')) || 12));
  const offset = (page - 1) * limit;

  const total = db.get(`SELECT COUNT(*) AS n FROM submissions WHERE status = 'approved'`).n;
  const rows = db.all(
    `SELECT ${COLS}, ${AGG} ${FROM}
     WHERE s.status = 'approved'
     ORDER BY s.created_at DESC, s.id DESC
     LIMIT ? OFFSET ?`,
    [limit, offset]
  );

  json(res, 200, {
    items: rows.map((r) => serialize(r)),
    page,
    limit,
    total,
    hasMore: offset + rows.length < total,
  });
}

// The signed-in user's own submissions, any status.
const mine = guard(async (req, res, ctx) => {
  const rows = db.all(
    `SELECT ${COLS}, ${AGG} ${FROM}
     WHERE s.user_id = ?
     ORDER BY s.created_at DESC, s.id DESC`,
    [ctx.user.id]
  );
  json(res, 200, { items: rows.map((r) => serialize(r)) });
});

async function detail(req, res, ctx) {
  const id = Number(ctx.params.id);
  const row = fetchById(id);
  if (!row) return notFound(res, 'Submission not found');

  // Non-approved submissions are only visible to the owner or an admin.
  const viewer = userFromRequest(req);
  if (row.status !== 'approved') {
    const canView = viewer && (viewer.role === 'admin' || viewer.id === row.user_id);
    if (!canView) return notFound(res, 'Submission not found');
  }

  let myVote = null;
  if (viewer) {
    const rv = db.get('SELECT stars FROM ratings WHERE submission_id = ? AND user_id = ?', [id, viewer.id]);
    if (rv) myVote = rv.stars;
  }
  json(res, 200, { submission: serialize(row, myVote) });
}

const create = guard(async (req, res, ctx) => {
  const { fields, files } = await readMultipart(req, config.maxUploadBytes + 1024);

  const title = v.str(fields.title, 'title', { min: 3, max: 120 });
  const description = v.optionalStr(fields.description, 'description', { max: 2000 });
  const category = v.oneOf(fields.category || 'other', 'category', CATEGORIES);

  // Competition: default to the active one.
  let competitionId = Number(fields.competitionId);
  if (!competitionId) {
    const active = db.get(`SELECT id FROM competitions WHERE is_active = 1 ORDER BY id DESC LIMIT 1`);
    if (!active) return badRequest(res, 'No active competition to submit to');
    competitionId = active.id;
  }

  // Optional image.
  let imagePath = null;
  const file = files.image;
  if (file && file.data && file.data.length > 0) {
    if (file.data.length > config.maxUploadBytes) {
      throw new HttpError(413, 'payload_too_large', 'Image exceeds size limit');
    }
    const ext = IMAGE_TYPES[file.contentType];
    if (!ext) return badRequest(res, 'Image must be JPEG, PNG, WebP, or GIF');
    fs.mkdirSync(config.uploadDir, { recursive: true });
    const name = `${crypto.randomUUID()}${ext}`;
    fs.writeFileSync(path.join(config.uploadDir, name), file.data);
    imagePath = `/uploads/${name}`;
  }

  const result = db.run(
    `INSERT INTO submissions (user_id, competition_id, title, description, category, image_path, status)
     VALUES (?, ?, ?, ?, ?, ?, 'pending')`,
    [ctx.user.id, competitionId, title, description, category, imagePath]
  );
  const row = fetchById(Number(result.lastInsertRowid));
  json(res, 201, { submission: serialize(row) });
});

function registerRoutes(router) {
  router.get('/api/submissions', list);
  // /mine must be registered before /:id (":id" would otherwise match "mine").
  router.get('/api/submissions/mine', mine);
  router.get('/api/submissions/:id', detail);
  router.post('/api/submissions', create);
}

module.exports = { registerRoutes, serialize, fetchById, approvedByCompetition, AGG, CATEGORIES };
