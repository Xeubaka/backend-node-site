'use strict';

// Response helpers. Every error goes out through the same envelope:
//   { "error": { "code": string, "message": string } }

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function error(res, status, code, message) {
  json(res, status, { error: { code, message } });
}

// An Error subclass routes can throw to produce a specific envelope. Anything
// else that bubbles up becomes a generic 500.
class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const badRequest = (res, msg = 'Invalid request') =>
  error(res, 400, 'bad_request', msg);
const unauthorized = (res, msg = 'Authentication required') =>
  error(res, 401, 'unauthorized', msg);
const forbidden = (res, msg = 'Forbidden') =>
  error(res, 403, 'forbidden', msg);
const notFound = (res, msg = 'Not found') =>
  error(res, 404, 'not_found', msg);
const conflict = (res, msg = 'Conflict') =>
  error(res, 409, 'conflict', msg);
const serverError = (res, msg = 'Internal server error') =>
  error(res, 500, 'server_error', msg);

module.exports = {
  json,
  error,
  HttpError,
  badRequest,
  unauthorized,
  forbidden,
  notFound,
  conflict,
  serverError,
};
