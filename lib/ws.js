'use strict';

// Minimal hand-rolled WebSocket (RFC 6455) server on top of the raw socket from
// the HTTP `upgrade` event. Zero dependencies — handshake + framing use crypto.
// Scope: text frames, ping/pong, close. No fragmentation, no extensions.
//
// Auth: the client sends {type:"auth",token} as its first message; we verify the
// JWT and register the socket under the user id. Notifications are pushed with
// pushToUser(userId, payload).

const crypto = require('node:crypto');
const { verifyToken } = require('./auth');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const AUTH_TIMEOUT_MS = 10000;
const PING_INTERVAL_MS = 30000;

// userId (number) -> Set<socket>
const clients = new Map();

function acceptKey(key) {
  return crypto.createHash('sha1').update(key + GUID).digest('base64');
}

// Encode a server->client frame (unmasked). opcode default 0x1 (text).
function encodeFrame(data, opcode = 0x1) {
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

// Decode one frame from the front of buf. Returns { opcode, payload, rest } or
// null if the buffer does not yet hold a complete frame.
function decodeFrame(buf) {
  if (buf.length < 2) return null;
  const b1 = buf[1];
  const opcode = buf[0] & 0x0f;
  const masked = (b1 & 0x80) !== 0;
  let len = b1 & 0x7f;
  let offset = 2;
  if (len === 126) {
    if (buf.length < offset + 2) return null;
    len = buf.readUInt16BE(offset);
    offset += 2;
  } else if (len === 127) {
    if (buf.length < offset + 8) return null;
    len = Number(buf.readBigUInt64BE(offset));
    offset += 8;
  }
  let maskKey = null;
  if (masked) {
    if (buf.length < offset + 4) return null;
    maskKey = buf.subarray(offset, offset + 4);
    offset += 4;
  }
  if (buf.length < offset + len) return null;
  let payload = buf.subarray(offset, offset + len);
  if (masked) {
    const out = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i++) out[i] = payload[i] ^ maskKey[i & 3];
    payload = out;
  }
  return { opcode, payload, rest: buf.subarray(offset + len) };
}

function register(userId, socket) {
  if (!clients.has(userId)) clients.set(userId, new Set());
  clients.get(userId).add(socket);
}

function unregister(userId, socket) {
  const set = clients.get(userId);
  if (!set) return;
  set.delete(socket);
  if (set.size === 0) clients.delete(userId);
}

// Push a JSON payload to every live socket for a user. Best-effort.
function pushToUser(userId, payload) {
  const set = clients.get(Number(userId));
  if (!set || set.size === 0) return 0;
  const frame = encodeFrame(JSON.stringify(payload));
  let sent = 0;
  for (const socket of set) {
    if (socket.writable) {
      socket.write(frame);
      sent += 1;
    }
  }
  return sent;
}

function closeSocket(socket, code = 1000) {
  try {
    const payload = Buffer.alloc(2);
    payload.writeUInt16BE(code, 0);
    socket.write(encodeFrame(payload, 0x8));
  } catch { /* ignore */ }
  socket.end();
}

// Handle an HTTP upgrade for /api/ws.
function handleUpgrade(req, socket) {
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    return;
  }
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`
  );

  let buffer = Buffer.alloc(0);
  let userId = null;

  const authTimer = setTimeout(() => {
    if (userId === null) closeSocket(socket, 1008);
  }, AUTH_TIMEOUT_MS);

  const pingTimer = setInterval(() => {
    if (socket.writable) socket.write(encodeFrame(Buffer.alloc(0), 0x9));
  }, PING_INTERVAL_MS);

  const cleanup = () => {
    clearTimeout(authTimer);
    clearInterval(pingTimer);
    if (userId !== null) unregister(userId, socket);
  };

  function onText(text) {
    let msg;
    try { msg = JSON.parse(text); } catch { return; }
    if (userId === null) {
      if (msg && msg.type === 'auth' && typeof msg.token === 'string') {
        const payload = verifyToken(msg.token);
        if (payload && payload.sub) {
          userId = Number(payload.sub);
          register(userId, socket);
          clearTimeout(authTimer);
          socket.write(encodeFrame(JSON.stringify({ type: 'auth_ok' })));
        } else {
          closeSocket(socket, 1008);
        }
      }
      // Ignore any non-auth message until authenticated.
    }
    // Authenticated clients are receivers; inbound messages are ignored for now.
  }

  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    let frame;
    while ((frame = decodeFrame(buffer)) !== null) {
      buffer = frame.rest;
      switch (frame.opcode) {
        case 0x1: // text
          onText(frame.payload.toString('utf8'));
          break;
        case 0x8: // close
          closeSocket(socket, 1000);
          return;
        case 0x9: // ping -> pong
          socket.write(encodeFrame(frame.payload, 0xA));
          break;
        case 0xA: // pong
          break;
        default:
          break;
      }
    }
  });

  socket.on('close', cleanup);
  socket.on('error', () => { cleanup(); socket.destroy(); });
}

// Test/introspection helper.
function _clientsCount() {
  let n = 0;
  for (const set of clients.values()) n += set.size;
  return n;
}

module.exports = {
  handleUpgrade,
  pushToUser,
  encodeFrame,
  decodeFrame,
  acceptKey,
  _clients: clients,
  _clientsCount,
};
