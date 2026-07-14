'use strict';

// Request parsing helpers: query string, JSON body, and a minimal multipart
// parser for image uploads. All hand-rolled on the standard library.

const { HttpError } = require('./response');

const DEFAULT_MAX_BODY = 12 * 1024 * 1024; // 12 MB

// Collect the raw request body as a Buffer, enforcing a size cap.
function readBody(req, maxBytes = DEFAULT_MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new HttpError(413, 'payload_too_large', 'Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// Parse a JSON body into an object. Empty body → {}.
async function readJson(req, maxBytes = DEFAULT_MAX_BODY) {
  const buf = await readBody(req, maxBytes);
  if (buf.length === 0) return {};
  try {
    const parsed = JSON.parse(buf.toString('utf8'));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    return parsed;
  } catch {
    throw new HttpError(400, 'bad_request', 'Body must be a JSON object');
  }
}

// Parse a URLSearchParams-like query object into a plain object.
function parseQuery(searchParams) {
  const out = {};
  for (const [k, v] of searchParams.entries()) out[k] = v;
  return out;
}

// Minimal multipart/form-data parser. Returns { fields, files } where files is
// { fieldName: { filename, contentType, data: Buffer } }. Sufficient for a
// single image upload alongside text fields; not a general-purpose parser.
async function readMultipart(req, maxBytes = DEFAULT_MAX_BODY) {
  const contentType = req.headers['content-type'] || '';
  const match = /multipart\/form-data;\s*boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  if (!match) {
    throw new HttpError(400, 'bad_request', 'Expected multipart/form-data');
  }
  const boundary = '--' + (match[1] || match[2]).trim();
  const body = await readBody(req, maxBytes);

  const fields = {};
  const files = {};

  const boundaryBuf = Buffer.from(boundary);
  let start = body.indexOf(boundaryBuf);
  if (start === -1) throw new HttpError(400, 'bad_request', 'Malformed multipart body');
  start += boundaryBuf.length;

  while (start < body.length) {
    // End marker: boundary followed by "--".
    if (body[start] === 0x2d && body[start + 1] === 0x2d) break;
    // Skip the CRLF after the boundary.
    if (body[start] === 0x0d && body[start + 1] === 0x0a) start += 2;

    const headerEnd = body.indexOf('\r\n\r\n', start, 'latin1');
    if (headerEnd === -1) break;
    const headerText = body.toString('latin1', start, headerEnd);
    const contentStart = headerEnd + 4;

    const nextBoundary = body.indexOf(boundaryBuf, contentStart);
    if (nextBoundary === -1) break;
    // Content ends 2 bytes (CRLF) before the next boundary.
    const contentEnd = nextBoundary - 2;
    const partData = body.subarray(contentStart, contentEnd);

    const nameMatch = /name="([^"]*)"/i.exec(headerText);
    const filenameMatch = /filename="([^"]*)"/i.exec(headerText);
    const typeMatch = /content-type:\s*([^\r\n]+)/i.exec(headerText);

    if (nameMatch) {
      const name = nameMatch[1];
      if (filenameMatch && filenameMatch[1]) {
        files[name] = {
          filename: filenameMatch[1],
          contentType: typeMatch ? typeMatch[1].trim() : 'application/octet-stream',
          data: Buffer.from(partData),
        };
      } else {
        fields[name] = partData.toString('utf8');
      }
    }
    start = nextBoundary + boundaryBuf.length;
  }

  return { fields, files };
}

module.exports = { readBody, readJson, parseQuery, readMultipart };
