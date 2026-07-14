# Backend — Horus Awards API

JSON API for the Horus Awards stone-design platform. Built on the **Node.js
standard library** (no web framework) with the built-in **`node:sqlite`**
database — **zero runtime npm dependencies**. Runs behind nginx, which proxies
`/api/*` here.

> Conventions and coding rules live in [`CLAUDE.md`](./CLAUDE.md). Overall
> architecture is in [`../implementation-plan.md`](../implementation-plan.md).
> **Keep this README current whenever setup, env vars, or scripts change.**

## Requirements

- **Node.js 22+** (required for the built-in `node:sqlite` module).
- Docker + docker compose (for the containerized workflow).

## Environment variables

Copy `.env.example` to `.env` and fill in values (never commit `.env`).

| Variable          | Required | Default        | Purpose                                   |
|-------------------|----------|----------------|-------------------------------------------|
| `PORT`            | no       | `3000`         | Port the API listens on (internal only).  |
| `DB_PATH`         | yes      | `./data/app.db`| SQLite file path (on a mounted volume).   |
| `SESSION_SECRET`  | yes      | —              | Secret for signing JWTs (HMAC-SHA256).    |
| `UPLOAD_DIR`      | yes      | `./uploads`    | Where submission images are written.      |
| `ADMIN_EMAIL`     | yes      | —              | Seeded admin account email (first boot).  |
| `ADMIN_PASSWORD`  | yes      | —              | Seeded admin account password.            |
| `DEMO_EMAIL`      | no       | `demo@horus.test` | Seeded demo/test author email (per-environment). |
| `DEMO_PASSWORD`   | no       | `demo12345`    | Seeded demo/test author password.         |
| `DEMO_NAME`       | no       | `Demo Designer`| Seeded demo/test author display name.     |

The server **fails fast** at startup if a required variable is missing. Test /
demo credentials are env-driven so each environment gets its own accounts.

## Setup — local (no Docker)

```bash
cd backend
cp .env.example .env          # then edit secrets
npm run migrate               # apply db/migrations/*.sql
npm run seed                  # seed competition + admin + demo submissions
npm start                     # start the API on $PORT
```

The API is **not** meant to be hit directly in production (nginx fronts it), but
for local development you can call `http://localhost:3000/api/health`.

## Setup — Docker (recommended)

From the **repo root** (brings up backend + nginx together):

```bash
docker compose up --build
```

- SQLite lives in a mounted volume (no separate DB container).
- Migrations + seed run automatically on container start.
- Reach the API through nginx at `http://localhost/api/...`.

## What gets seeded on first boot

- One active competition: **Horus Awards 2025**.
- One **admin** user from `ADMIN_EMAIL` / `ADMIN_PASSWORD`.
- A handful of demo submissions so the gallery renders immediately.

## API overview

Full table in [`../implementation-plan.md`](../implementation-plan.md) §5.
Auth levels: **public**, **user** (JWT), **admin** (`role=admin`).

- `POST /api/auth/register|login`, `GET /api/auth/me`
- `GET /api/competitions` (`?open=1`), `GET /api/competitions/:slug` — includes
  submission window, `isOpen`, and awarded winner
- `GET /api/submissions`, `POST /api/submissions` (multipart, `competitionId`),
  `GET /api/submissions/mine` — the caller's own designs (any status)
- `GET/PUT /api/submissions/:id/ratings` — 5-star voting (any logged-in user;
  an admin's rating is the judge score)
- `GET/POST /api/submissions/:id/comments` — comments (admin authors get a label)
- `GET/PATCH/POST /api/notifications*` — in-app notification history / mark-read
- `GET /api/ws` — **WebSocket** upgrade for real-time notifications (client sends
  `{type:"auth",token}` as the first message; no token in the URL)
- `/api/admin/*` — moderation queue + status changes; competitions list with
  stats (most-voted), create/update with submission windows, and
  `POST /api/admin/competitions/:id/award` to premiate a winner
  (returns **403** for non-admins)
- `GET /api/health` — liveness (used by the compose healthcheck)

Errors use a standard envelope: `{ "error": { "code", "message" } }`.

### Notifications & WebSocket

Notifications are written to the DB (source of truth) **and** pushed live over
`/api/ws`. Triggers: an admin changing a submission's status (`status_change`),
an **admin** rating a submission (`judged`), and any comment (`comment`).
Non-admin votes do not notify. The WebSocket layer is **hand-rolled with `crypto`**
(RFC-6455) to keep zero runtime dependencies — see `lib/ws.js`. Clients backfill
missed notifications via `GET /api/notifications?unread=1` on reconnect.

## Testing

```bash
npm test                      # node:test suites (node --test)
npm run test:coverage         # built-in coverage (node --test --experimental-test-coverage)
```

Integration tests run against an in-memory SQLite handle (`:memory:`) — no
external DB or network needed. Covered explicitly: 403 for non-admins on
`/api/admin/*`; exactly one notification per triggering action (correct owner,
none on self-owned actions, none for non-admin votes); `stars` validation and
vote upsert; the WebSocket handshake + frame encode/decode; and a connected
client receiving a pushed notification after an admin action.

## Notes

- Do not add a web framework or ORM. Do not add `jsonwebtoken`, `ws`, or
  `socket.io` — JWTs and the WebSocket layer are hand-rolled with `crypto`. Keep
  the app at **zero runtime dependencies** (`ws` is the only sanctioned fallback
  if the hand-rolled WebSocket proves unreliable — see plan §9).
- All DB access goes through `db/index.js`.
- See [`../implementation-plan.md`](../implementation-plan.md) §11 for the
  optional `graphify` architecture graph (a dev/CI tool, not part of this
  service's runtime).
