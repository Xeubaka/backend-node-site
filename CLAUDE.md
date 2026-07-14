# CLAUDE.md — Backend

Guidance for working in the **backend** package. See the root
[`implementation-plan.md`](../implementation-plan.md) for overall architecture.

## What this is

A JSON API for the Horus Awards platform, built on the **Node.js standard
library** — no Express/Fastify/Koa/Nest. A thin hand-rolled router over the
`http` module. Runs behind nginx, which owns TLS/static serving and proxies
`/api/*` here.

## Stack & constraints

- **Runtime**: Node.js **22+** (required for `node:sqlite`). Application layer
  uses built-ins only: `http`, `url`, `crypto`, `node:sqlite`, `stream`, `fs`,
  `path`, `node:test`.
- **Zero runtime dependencies.** The database client is the built-in
  `node:sqlite` module — no `pg`, no ORM, no web framework, no middleware stack.
  `package.json` should have no runtime `dependencies` (dev-only tooling like
  `c8` is fine).
- Keep all DB access behind `db/index.js` so the engine could be swapped later.
- **No framework magic**: routing, body parsing, and auth are explicit code we
  own and can test.

## Layout

```
backend/
├── server.js               # http.createServer, wiring, graceful shutdown
├── router.js               # method+path matching, param extraction
├── lib/
│   ├── request.js          # body parsing (JSON + multipart), query parsing
│   ├── response.js         # json(), error envelope, status helpers
│   ├── auth.js             # scrypt hashing, JWT sign/verify, guard(), requireAdmin()
│   ├── notify.js           # createNotification() + ws.pushToUser() — one call
│   ├── ws.js               # hand-rolled RFC-6455: handshake, frames, per-user registry
│   └── validate.js         # input validation helpers
├── db/
│   ├── index.js            # node:sqlite handle, query()/run(), transaction()
│   ├── migrations/*.sql    # schema, run in order
│   └── seed.js             # demo competition + submissions
├── routes/
│   ├── auth.js             # register, login, logout, me
│   ├── competitions.js     # list, detail
│   ├── submissions.js      # list, detail, create (multipart upload)
│   ├── ratings.js          # get aggregates, upsert my 5-star vote
│   ├── comments.js         # list, add (admin label derived from role)
│   ├── notifications.js    # list own, mark read, mark all read
│   └── admin.js            # requireAdmin: moderation queue, status change,
│                           #   competition CRUD
├── uploads/                # mounted volume for submitted images
└── test/                   # node:test suites
```

## Conventions

- **Error envelope**: every error response is
  `{ "error": { "code": string, "message": string } }` with an appropriate HTTP
  status. Use helpers in `lib/response.js`; never send raw stack traces.
- **Async**: use `async/await`; wrap route handlers so rejections become 500s
  with the standard envelope (no unhandled rejections crashing the process).
- **Validation at the boundary**: validate/normalize every request body and
  query param in the route before touching the DB. Reject with 400 + envelope.
- **SQL**: always parameterized queries (`node:sqlite` bound parameters, `?` or
  named `$name`). Never string-concatenate user input into SQL.
- **Passwords**: `crypto.scrypt` with a random per-user salt; store
  `salt:hash`. Constant-time compare with `crypto.timingSafeEqual`.
- **Auth (JWT)**: stateless bearer tokens signed with `SESSION_SECRET`
  (HMAC-SHA256 via `crypto` — hand-rolled, no jsonwebtoken dep). Token carries
  `sub` (user id) + `role`. `guard()` parses/verifies `Authorization: Bearer
  <token>`, checks expiry, → 401 if bad. `requireAdmin()` wraps `guard()` and
  → 403 if `role !== 'admin'`. No sessions table.
- **Admin boundary**: every `/api/admin/*` handler goes through `requireAdmin()`.
  The server is the real authority — never trust a client-side role claim.
- **Voting**: `PUT /api/submissions/:id/ratings` upserts the caller's 1–5 star
  row (`UNIQUE(submission_id, user_id)`). Validate `stars ∈ 1..5`. Public average
  vs judge score are computed by joining `ratings.user_id → users.role`. There is
  no admin-only scoring endpoint — an admin votes through the same route, and the
  server treats their rating as the judge score.
- **Comments**: any logged-in user may post; the "admin" label is derived from
  the author's current `role` on read (join), not stored on the comment.
- **Notifications**: actions affecting a user's submission must call
  `notify.createNotification(...)` **inside the same transaction** as the change,
  addressed to the owner, then push live via `ws.pushToUser()` **after commit**.
  Triggers: admin status change (`status_change`), **admin** rating (`judged`),
  any comment (`comment`). Non-admin votes do **not** notify. Skip
  self-notification when the actor owns the submission. In-app only (no email).
- **WebSocket** (`lib/ws.js`): hand-rolled RFC-6455 on the `http` server's
  `upgrade` event — no `ws`/`socket.io` dependency. Compute the accept key with
  built-in `crypto` SHA-1; parse/encode text frames; handle ping/pong + close.
  Client authenticates with a first `{type:"auth",token}` message (never a URL
  query param). Keep a `Map<userId, Set<socket>>`; clean up on close. Delivery is
  best-effort over the socket; the DB row is the source of truth (client backfills
  via REST on connect).
- **Config via env**: `PORT`, `DB_PATH` (SQLite file), `SESSION_SECRET`,
  `UPLOAD_DIR`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` (seed the first admin). No secrets
  in code. Fail fast on missing required env at startup.
- **Health**: `GET /api/health` opens/pings the SQLite handle; used by compose
  healthcheck.
- Keep handlers small; push reusable logic into `lib/` so it's unit-testable
  without spinning the full server.

## Database

- Engine: built-in `node:sqlite` (`DatabaseSync`). The DB is a single file at
  `DB_PATH`, on a mounted volume so data survives container restarts.
- Migrations are plain `.sql` files applied in filename order on boot (or via a
  `npm run migrate` script). Idempotent where practical.
- `seed.js` inserts the "Horus Awards 2025" competition and demo submissions so
  the gallery is populated on first run.
- All access goes through `db/index.js` — no `node:sqlite` imports elsewhere.

## Testing

- **Framework**: `node:test` + `node:assert`. Coverage via Node's built-in
  `--experimental-test-coverage` (no `c8` dependency).
- **Integration**: start the server against a disposable SQLite DB (an in-memory
  `:memory:` handle or a temp file), exercise real routes end-to-end (register →
  login → create submission → list), assert status + JSON shape + envelope.
- **Unit**: `lib/auth.js`, `lib/validate.js`, `router.js`, `lib/request.js`
  parsers tested in isolation.
- **Admin/notifications**: assert non-admins get 403 on every `/api/admin/*`
  route; assert each status change / admin rating / comment creates exactly one
  notification for the correct owner (and none on self-owned actions, and none
  for non-admin votes).
- **Voting/comments**: `stars` outside 1..5 rejected; second vote upserts (no
  duplicate row); admin label reflects author role.
- **WebSocket**: unit-test `lib/ws.js` accept-key handshake and frame
  encode/decode; integration-test that a connected+authed client receives a
  pushed notification after an admin action.
- Target ≥80% line/branch coverage on business logic.
- Run: `npm test`. Coverage: `npm run test:coverage`.
- Tests must not depend on external network or a hand-started DB — use a
  `:memory:` SQLite handle so each run is isolated and fast.

## Local development

- `docker compose up` from repo root brings up backend + nginx (SQLite is a file
  in the backend's mounted volume — no separate DB container).
- Backend is **not** exposed on the host — reach it via nginx at `/api/*`.
- Logs go to stdout (captured by compose).

## Keep docs current

Whenever you change env vars, scripts, routes, the data model, or setup steps,
update [`README.md`](./README.md) in the same change. The README is the source of
truth for setting this service up and must never drift from the code.

## Don't

- Don't add Express/Fastify/Koa/Nest, an ORM, `jsonwebtoken`, or `ws`/`socket.io`
  — hand-roll JWT and the WebSocket layer with `crypto`. Aim for zero runtime
  dependencies. (`ws` is the sanctioned fallback *only* if the hand-rolled WS
  layer proves unreliable — see plan §9.)
- Don't concatenate user input into SQL.
- Don't return stack traces or leak internal errors to clients.
- Don't import `node:sqlite` outside `db/index.js`.
- Don't store secrets or plaintext passwords.
