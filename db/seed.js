'use strict';

// Idempotent seed: an admin user (from env), one active competition, and a few
// demo submissions so the gallery renders on first boot. Safe to run repeatedly.

const db = require('./index');
const { hashPassword } = require('../lib/auth');
const config = require('../config');

const DEMO_SUBMISSIONS = [
  { title: 'Emerald Kitchen Island', category: 'kitchen', description: 'Deep green quartzite waterfall island.' },
  { title: 'Calacatta Feature Wall', category: 'living', description: 'Book-matched Calacatta gold slabs.' },
  { title: 'Onyx Backlit Vanity', category: 'bathroom', description: 'Backlit honey onyx vanity top.' },
  { title: 'Nero Marquina Bar', category: 'kitchen', description: 'Black marble bar with brass inlay.' },
  { title: 'Travertine Spa Bath', category: 'bathroom', description: 'Warm travertine wet room.' },
  { title: 'Patagonia Quartzite Suite', category: 'living', description: 'Dramatic blue quartzite panels.' },
];

function seed() {
  return db.transaction(() => {
    // Admin user.
    let admin = db.get('SELECT id FROM users WHERE email = ?', [config.admin.email]);
    if (!admin) {
      const res = db.run(
        'INSERT INTO users (email, password_hash, display_name, role) VALUES (?, ?, ?, ?)',
        [config.admin.email, hashPassword(config.admin.password), 'Horus Admin', 'admin']
      );
      admin = { id: Number(res.lastInsertRowid) };
    }

    // A demo (non-admin) author for the sample gallery (credentials from env).
    let author = db.get('SELECT id FROM users WHERE email = ?', [config.demo.email]);
    if (!author) {
      const res = db.run(
        'INSERT INTO users (email, password_hash, display_name, role) VALUES (?, ?, ?, ?)',
        [config.demo.email, hashPassword(config.demo.password), config.demo.name, 'user']
      );
      author = { id: Number(res.lastInsertRowid) };
    }

    // Active competition with an open submission window (opened yesterday,
    // closes in ~30 days) so the submit form has something to select.
    let comp = db.get('SELECT id FROM competitions WHERE slug = ?', ['horus-awards-2025']);
    if (!comp) {
      const opens = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
      const closes = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
      const res = db.run(
        `INSERT INTO competitions (slug, title, year, description, is_active, submission_opens_at, submission_closes_at)
         VALUES (?, ?, ?, ?, 1, ?, ?)`,
        ['horus-awards-2025', 'Horus Awards 2025', 2025, 'The best stones design competition.', opens, closes]
      );
      comp = { id: Number(res.lastInsertRowid) };
    }

    // Demo submissions (only if the gallery is empty).
    const count = db.get('SELECT COUNT(*) AS n FROM submissions').n;
    if (count === 0) {
      for (const s of DEMO_SUBMISSIONS) {
        db.run(
          `INSERT INTO submissions (user_id, competition_id, title, description, category, status)
           VALUES (?, ?, ?, ?, ?, 'approved')`,
          [author.id, comp.id, s.title, s.description, s.category]
        );
      }
    }

    // A past, closed competition with an awarded winner — so the awards carousel
    // demonstrates the "ended" state (winner + contestants) out of the box.
    let past = db.get('SELECT id FROM competitions WHERE slug = ?', ['horus-awards-2024']);
    if (!past) {
      const opens = new Date('2024-01-01T00:00:00Z').toISOString();
      const closes = new Date('2024-06-30T00:00:00Z').toISOString();
      const pres = db.run(
        `INSERT INTO competitions (slug, title, year, description, is_active, submission_opens_at, submission_closes_at)
         VALUES (?, ?, ?, ?, 1, ?, ?)`,
        ['horus-awards-2024', 'Horus Awards 2024', 2024, 'Last year’s stone design competition.', opens, closes]
      );
      past = { id: Number(pres.lastInsertRowid) };

      const pastEntries = [
        { title: 'Statuario Grand Staircase', category: 'living', description: 'Sweeping statuario marble staircase.' },
        { title: 'Blue Roma Kitchen', category: 'kitchen', description: 'Blue Roma quartzite waterfall counters.' },
        { title: 'Basalt Zen Bath', category: 'bathroom', description: 'Honed basalt spa bathroom.' },
      ];
      let winnerId = null;
      for (const s of pastEntries) {
        const r = db.run(
          `INSERT INTO submissions (user_id, competition_id, title, description, category, status)
           VALUES (?, ?, ?, ?, ?, 'approved')`,
          [author.id, past.id, s.title, s.description, s.category]
        );
        if (winnerId === null) winnerId = Number(r.lastInsertRowid);
      }
      // Award the first entry as the winner.
      db.run('UPDATE competitions SET winner_submission_id = ? WHERE id = ?', [winnerId, past.id]);
    }

    return { adminId: admin.id, competitionId: comp.id };
  });
}

module.exports = { seed };
