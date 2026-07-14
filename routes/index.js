'use strict';

const { Router } = require('../router');
const db = require('../db');
const { json } = require('../lib/response');

// Build the full API router. Health first, then feature modules.
function buildRouter() {
  const router = new Router();

  router.get('/api/health', async (req, res) => {
    try {
      db.get('SELECT 1 AS ok');
      json(res, 200, { status: 'ok' });
    } catch {
      json(res, 503, { status: 'degraded' });
    }
  });

  require('./auth').registerRoutes(router);
  require('./competitions').registerRoutes(router);
  require('./submissions').registerRoutes(router);
  require('./ratings').registerRoutes(router);
  require('./comments').registerRoutes(router);
  require('./notifications').registerRoutes(router);
  require('./admin').registerRoutes(router);

  return router;
}

module.exports = { buildRouter };
