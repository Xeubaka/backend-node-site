'use strict';

// Entry point. Boots the DB (migrate + seed), builds the router, starts the HTTP
// server, and wires the WebSocket upgrade for /api/ws.

const http = require('node:http');
const config = require('./config');
const db = require('./db');
const { seed } = require('./db/seed');
const { buildRouter } = require('./routes');
const { notFound } = require('./lib/response');
const ws = require('./lib/ws');

function createServer() {
  const router = buildRouter();

  const server = http.createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      return notFound(res);
    }
    const handled = await router.handle(req, res, url);
    if (!handled && !res.headersSent) notFound(res, 'Route not found');
  });

  // WebSocket upgrade — only for /api/ws.
  server.on('upgrade', (req, socket) => {
    let pathname = '/';
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch { /* ignore */ }
    if (pathname === '/api/ws') {
      ws.handleUpgrade(req, socket);
    } else {
      socket.destroy();
    }
  });

  return server;
}

function boot() {
  db.init(config.dbPath);
  db.migrate();
  seed();

  const server = createServer();
  server.listen(config.port, () => {
    // eslint-disable-next-line no-console
    console.log(`Horus Awards API listening on :${config.port}`);
  });

  const shutdown = () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  return server;
}

// Only boot when run directly (tests import createServer without listening).
if (require.main === module) {
  boot();
}

module.exports = { createServer, boot };
