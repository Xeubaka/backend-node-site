'use strict';

// Tiny hand-rolled router: registers (method, pattern) → handler, matches an
// incoming request, extracts :params, and dispatches. Handlers are
// async (req, res, ctx) where ctx = { params, query, url }.

const { error, HttpError, serverError } = require('./lib/response');

class Router {
  constructor() {
    this.routes = [];
  }

  // pattern e.g. "/api/submissions/:id/ratings"
  add(method, pattern, handler) {
    const keys = [];
    // Escape regex metacharacters (but not ':' — params are matched next), then
    // turn :param segments into capture groups.
    const regexSrc = pattern
      .replace(/[.*+?^${}()|[\]\\]/g, (c) => (c === '*' ? '.*' : '\\' + c))
      .replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, (_, key) => {
        keys.push(key);
        return '([^/]+)';
      });
    const regex = new RegExp('^' + regexSrc + '$');
    this.routes.push({ method: method.toUpperCase(), regex, keys, handler });
    return this;
  }

  get(p, h) { return this.add('GET', p, h); }
  post(p, h) { return this.add('POST', p, h); }
  put(p, h) { return this.add('PUT', p, h); }
  patch(p, h) { return this.add('PATCH', p, h); }
  delete(p, h) { return this.add('DELETE', p, h); }

  match(method, pathname) {
    for (const route of this.routes) {
      if (route.method !== method) continue;
      const m = route.regex.exec(pathname);
      if (!m) continue;
      const params = {};
      route.keys.forEach((key, i) => {
        params[key] = decodeURIComponent(m[i + 1]);
      });
      return { handler: route.handler, params };
    }
    return null;
  }

  // Dispatch. Returns true if a route handled it, false if no match (caller
  // decides on 404). Wraps handler errors into the standard envelope.
  async handle(req, res, url) {
    const found = this.match(req.method, url.pathname);
    if (!found) return false;
    const ctx = { params: found.params, query: url.searchParams, url };
    try {
      await found.handler(req, res, ctx);
    } catch (err) {
      if (res.headersSent) return true;
      if (err instanceof HttpError) {
        error(res, err.status, err.code, err.message);
      } else {
        // eslint-disable-next-line no-console
        console.error('Unhandled route error:', err);
        serverError(res);
      }
    }
    return true;
  }
}

module.exports = { Router };
