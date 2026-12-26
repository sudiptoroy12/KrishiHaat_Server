# KrishiHaat - Server

Express.js + MongoDB (Mongoose) API for the KrishiHaat Farm-to-Home Harvest
Pre-Order Platform. Written in **JavaScript (ES Modules)** with the feature-based
modular pattern (Module 57): every feature lives in `src/modules/<feature>/` with
its own `route -> controller -> service -> model`.

Payments run through **Stripe Checkout (test mode)**; the browser only ever
receives a Checkout `url` to redirect to. Payment truth is written exclusively
by the signature-verified Stripe webhook.

- **Live API:** https://krishi-haat-server-henna.vercel.app
  (`GET /api/health` reports runtime and database state)
- **Repository:** https://github.com/sudiptoroy12/KrishiHaat_Server
- **Frontend:** https://krishihaat.vercel.app (see
  [`../client/README.md`](../client/README.md))

## Quick start

```bash
npm install
cp .env.example .env    # then fill in real values
npm run dev             # development (nodemon) -> http://localhost:5000
npm start               # production
npm test                # full integration suite (spawns the API on :5055)
npm run seed            # optional: load the demo dataset (see Seed data)
```

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Start with hot reload (nodemon) |
| `npm start` | Start in production mode |
| `npm test` | Run the integration suite (`tests/run-tests.mjs`) |
| `npm run seed` | Load the idempotent demo dataset (`seed/seed.js`) |

## Seed data

`npm run seed` loads a realistic demo dataset into the **development**
database (it refuses to run with `NODE_ENV=production`):

- **6 accounts** - 1 admin, 2 verified operators, 1 unverified operator
  (exercises the "waiting for admin verification" 403), 2 buyers. All are
  created through **Better Auth sign-up** (real password hashing, accounts
  and sessions); the admin/verified flags are then promoted with Mongoose,
  exactly like the admin endpoints do.
- **10 crops** covering all 6 categories (Ginger is deactivated on purpose).
- **11 batches** across every status - `open` (incl. one sold-out batch),
  `dispatched`, `delivered`, `cancelled` - with
  `availableKg = totalKg - kg paid for`, the same rule the webhook enforces.
- **20 sample orders** - paid, `refund_pending`, pending and failed.
- **17 payment rows** (`VALID`) for the orders whose money was captured.

**Credentials** come only from `SEED_*_EMAIL` / `SEED_*_PASSWORD` variables in
`.env` (see the `SEED_*` block in `.env.example`). The script fails fast when
any of them is missing and never prints a password.

**Payment honesty:** seeded payment rows use synthetic session ids
(`cs_seed_<tranId>`) with **no** `stripeEventId` and **no** `paymentIntentId`.
They are demo records, not Stripe transactions - refunding one therefore fails
cleanly with `400 This payment has no payment intent to refund` instead of
pretending to move money.

**Idempotent:** every row is keyed (email / crop name / batch title / `tranId`
/ session id) and written with `$setOnInsert`, so running it twice creates
nothing the second time. The script prints a created/skipped summary and then
verifies the dataset (counts, statuses, stock, payment consistency) against
the assignment's requirements.

## Project structure

```
src/
  server.js             # boot: env -> DB connect -> app.listen
  app.js                # middleware pipeline + /api mounting
  config/               # env.js, db.js, betterauth.js, stripe.js, gemini.js
  routes/index.js       # route registry (health, user, Better Auth, modules)
  middlewares/          # security, logger, verifyToken, verifyRole,
                        # rateLimit, errorHandler, notFound
  modules/<feature>/    # crop, batch, order, payment, user, upload, ai, stats
  services/             # imgbb.js (server-side image hosting)
  utils/                # apiError, respond, validate, jwt, tranId, districts
seed/seed.js            # idempotent demo dataset (npm run seed)
tests/run-tests.mjs     # plain-Node integration suite (no test framework)
```

`ai` and `stats` deliberately have **no model** - they only read other
collections, so the API keeps exactly **5 application collections**
(`users`, `crops`, `batches`, `orders`, `payments`). Better Auth owns its own
`accounts` / `sessions` / `verifications` as auth infrastructure.

## Endpoints

All responses use `{ success: true, ... }` on success and
`{ success: false, message }` on failure. `401` = no/invalid token,
`403` = wrong role or unverified operator.

### Auth
| Method | Path | Access |
| --- | --- | --- |
| * | `/api/auth/*` | public (Better Auth: register, login, Google, session) |
| POST | `/api/auth/token` | session holder - exchange session -> our JWT (30 req/min/IP) |

### Crops
| Method | Path | Access |
| --- | --- | --- |
| GET | `/api/crops?active=` | public |
| POST | `/api/crops` | admin |
| PATCH | `/api/crops/:id` | admin |
| DELETE | `/api/crops/:id` | admin (only if no batch uses it) |

### Batches
| Method | Path | Access |
| --- | --- | --- |
| GET | `/api/batches?search=&category=&district=&sort=&page=&limit=&status=` | public (search/filter/sort/pagination) |
| GET | `/api/batches/:id` | public |
| GET | `/api/batches/mine` | operator |
| POST | `/api/batches` | verified operator |
| PATCH | `/api/batches/:id` | owner operator (only while open) |
| DELETE | `/api/batches/:id` | owner operator (no active orders) |
| PATCH | `/api/batches/:id/status` | owner operator (open->dispatched/cancelled, dispatched->delivered) |
| GET | `/api/batches/:id/orders` | owner operator (buyer list + summary) |
| GET | `/api/admin/batches?status=` | admin |

### Orders
| Method | Path | Access |
| --- | --- | --- |
| POST | `/api/orders` | user - server-recomputed `totalAmount` + server-side Checkout Session -> `{ url }` |
| GET | `/api/orders/my?status=` | user |
| GET | `/api/orders/:id` | owner (404 for everyone else, admins included) |

### Payments
| Method | Path | Access |
| --- | --- | --- |
| POST | `/api/payment/webhook` (alias: `/api/payments/webhook`) | Stripe - **no auth**: `stripe-signature` over the raw body is the authentication; sole writer of payment truth |
| GET | `/api/payment/session?session_id=` | user - display-only success-page lookup (never mutates) |
| POST | `/api/payment/refunds` | admin - refund a `refund_pending` order |
| GET | `/api/payments/my?status=` | user |
| GET | `/api/admin/payments?status=` | admin - all transactions + valid revenue |

### Users / profile / admin
| Method | Path | Access |
| --- | --- | --- |
| GET | `/api/profile` | any logged-in |
| PATCH | `/api/profile` | any logged-in (never email/role/isVerified) |
| GET | `/api/admin/users?role=` | admin |
| PATCH | `/api/admin/users/:id/verify` | admin |

### Uploads
| Method | Path | Access |
| --- | --- | --- |
| POST | `/api/uploads/image` | public (30 req/min/IP) - ImgBB proxy for profile/batch images; response contains only the hosted URL, never the key |

### Stats (aggregation only - no model)
| Method | Path | Access |
| --- | --- | --- |
| GET | `/api/user/stats` | user - total orders, active orders, kg purchased, total spent |
| GET | `/api/operator/stats` | operator - total/open batches, kg sold, revenue (own batches) |
| GET | `/api/admin/stats` | admin - users, operators (+pending), batches, revenue + 12-month orders chart |

### AI
| Method | Path | Access |
| --- | --- | --- |
| POST | `/api/ai/assistant` | user - Harvest Assistant (10 req/min/user) |

## AI feature: the Harvest Assistant

`POST /api/ai/assistant` with `{ "message": "..." }` returns `{ "reply": "..." }`.

The browser always calls **our** endpoint - never Google - so the
`GEMINI_API_KEY` never leaves the server (R5). The server builds a
three-part prompt:

1. **System instruction** - a friendly, on-topic KrishiHaat assistant that
   only recommends from the data provided and stays concise.
2. **Real platform data** - a compact digest of the current *open* batches
   (`availableKg > 0`: title, crop, district, harvest date, price/kg, kg
   available, min order, delivery charge, farm) plus the active crop list,
   read live from MongoDB. Answers therefore recommend actual batches on
   this platform rather than generic farming advice.
3. **The buyer's question.**

Failures are mapped to friendly messages with no upstream jargon: an
unconfigured key -> `503`, free-tier quota (`429`) -> a "please wait a
minute" `429`, provider 5xx/network -> `502`. Transient provider failures
(notably `503 UNAVAILABLE` under high demand, and network drops) are
retried with **bounded exponential backoff + jitter — max 3 total
attempts** — before the `502` mapping applies; `400`/`401`/`403`/`429`
are never retried. The endpoint is rate-limited to 10 requests per minute
**per account email** to protect the free tier.

## Authentication: Better Auth + JWT

Two layers (plan 7):

1. **Sessions — Better Auth** (`/api/auth/*`, mounted in `routes/index.js`).
   Email/password sign-up and sign-in (minimum 6 characters, with the extra
   password rules validated in a `before` hook) plus optional Google
   sign-in — the Google provider only exists when `GOOGLE_CLIENT_ID` and
   `GOOGLE_CLIENT_SECRET` are set. The MongoDB adapter runs with
   `usePlural: true`, so Better Auth owns `users`, `sessions`, `accounts`
   and `verifications`; **`users` is the same collection the Mongoose
   `User` model writes** (one user store, never a second), with `role`,
   `phone`, `district`, `address`, `farmName` and `isVerified` registered
   through `additionalFields` (defaults: `role: "user"`,
   `isVerified: false`). Better Auth's `trustedOrigins` is fed from
   `CLIENT_URL`.
2. **API authorization — our JWT.** The browser exchanges its Better Auth
   session for an HS256 JWT via `POST /api/auth/token` (30 req/min/IP).
   Every protected route then reads `Authorization: Bearer <jwt>`
   (`middlewares/verifyToken.js`), and `verifyRole` checks the role that was
   **re-read from MongoDB after verification** — never from the request
   body. Tokens expire after `JWT_EXPIRES_IN` (default `7d`) and are signed
   with `JWT_SECRET`.

`401` = missing/invalid/expired token (log in again); `403` = valid token
but wrong role — including an operator still waiting for admin verification.

## Payments: Stripe Checkout (test mode) + webhook

**Stripe is the approved payment provider — test mode only.** Keys are
always `sk_test_...` / `whsec_...`; live keys are never used.

1. **Checkout** — `POST /api/orders` recomputes `totalAmount` server-side
   from the batch and creates a Checkout Session (`src/config/stripe.js`).
   The browser only ever receives `{ url }` and redirects to it.
2. **Return URLs** — Stripe sends the buyer to `CLIENT_PAYMENT_SUCCESS_URL`,
   `CLIENT_PAYMENT_FAIL_URL` or `CLIENT_PAYMENT_CANCEL_URL`. Each URL must
   append `?session_id={CHECKOUT_SESSION_ID}` (the success URL especially)
   so the result page can fetch the session for display — that lookup is
   read-only and never mutates anything.
3. **Webhook — the sole writer of payment truth.** Only the
   signature-verified webhook inserts payment rows, marks orders paid and
   decrements `availableKg` with a conditional atomic `$inc` (overselling is
   structurally impossible).

### Webhook setup

The same handler is mounted on **both** paths with `express.raw` for
`application/json` mounted *before* the JSON parser (`src/app.js`), so the
`stripe-signature` header can be verified against the untouched body:

| Environment | Endpoint |
| --- | --- |
| Local (`stripe listen`) | `http://localhost:5000/api/payment/webhook` |
| Production (Stripe Dashboard → Developers → Webhooks) | `https://krishi-haat-server-henna.vercel.app/api/payment/webhook` |

- **Local:** run `stripe listen --forward-to localhost:5000/api/payment/webhook`
  and copy the printed signing secret into `STRIPE_WEBHOOK_SECRET`.
- **Production:** register the URL above in the Stripe Dashboard and store
  the endpoint's signing secret in `STRIPE_WEBHOOK_SECRET`. The plural alias
  `/api/payments/webhook` is served as well, for dashboards configured with
  that path — whichever the dashboard is configured with, only one URL needs
  to work.

Events handled (`src/modules/payment/service.js`):
`checkout.session.completed` (capture → PAID + stock decrement),
`checkout.session.async_payment_failed`, `checkout.session.expired`, and
`charge.refunded` (refund completion). Every other event type is
acknowledged with `200` and ignored; unexpected processing errors return
`500` so Stripe retries.

## Gemini AI configuration

The Harvest Assistant (`POST /api/ai/assistant`) calls Google Gemini through
`@google/genai` (`src/config/gemini.js`):

| Variable | Default | Notes |
| --- | --- | --- |
| `GEMINI_API_KEY` | *(unset)* | Server-only — never sent to the browser. While unset (or still the `your-…` placeholder) the assistant honestly returns `503` instead of leaking jargon. |
| `GEMINI_MODEL` | `gemini-3.8-flash` | Google retired `gemini-2.0-flash`, so the fallback must be a model that exists. |
| `GEMINI_TIMEOUT_MS` | `20000` | Per-attempt timeout; a timeout ends the bounded retry sequence (max 3 attempts, exponential backoff + jitter) before the `502` mapping. |
| `GEMINI_BASE_URL` | *(empty)* | Test-only override — the suite points it at a local stub. Empty = real Google API. |

Configure at least `GEMINI_API_KEY` in `.env`; everything else has safe
defaults. The endpoint is additionally rate-limited to 10 requests per minute
per account email to protect the free tier (see "AI feature" above).

## MongoDB configuration

- **`MONGODB_URI` is the only database setting** — a local instance
  (`mongodb://127.0.0.1:27017/krishihaat`) or a cluster such as MongoDB
  Atlas. Whatever you use must be reachable from wherever the API runs
  (Atlas IP allowlist / Vercel network egress).
- Connection handling lives in `src/config/db.js`: `connectDB()` reuses a
  warm connection (important on Vercel instances), deduplicates concurrent
  attempts, and uses a 10s server-selection timeout with a pool of 10.
  `src/server.js` connects **after** `listen`, so `/api/health` answers even
  while the database is still retrying; a missing database is fatal in
  production.
- Exactly **5 application collections** exist: `users`, `crops`, `batches`,
  `orders`, `payments`. Better Auth owns its own `accounts` / `sessions` /
  `verifications`; `ai` and `stats` have no model. **Never add another
  collection.**
- `GET /api/health` reports the live state (`database: connected |
  connecting | disconnected` and the raw `dbReadyState`) — use it to verify
  the connection after any deploy.
- `npm run seed` loads the idempotent demo dataset into the **development**
  database only (see "Seed data" above).

## Environment

All configuration lives in `.env` (gitignored). Copy `.env.example` and fill
in real values. **Never commit or hardcode credentials** - MongoDB, Better
Auth, JWT, Stripe and Gemini secrets stay on the server only. The client
`.env.local` holds only `NEXT_PUBLIC_*` values.

| Variable | Required | Notes |
| --- | --- | --- |
| `NODE_ENV` | no | `development` / `production` (enables HSTS) |
| `PORT` | no | default `5000` |
| `MONGODB_URI` | **yes** | MongoDB connection string |
| `JWT_SECRET` | **yes** | signs our own JWTs |
| `JWT_EXPIRES_IN` | no | default `7d` |
| `BETTER_AUTH_SECRET` | **yes** | Better Auth session secret |
| `BETTER_AUTH_URL` | no | server base URL, default `http://localhost:5000` |
| `CLIENT_URL` | **yes** | comma-separated CORS allowlist + Better Auth `trustedOrigins` |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | no | Google login |
| `STRIPE_SECRET_KEY` | **yes** | `sk_test_...` (test mode only) |
| `STRIPE_WEBHOOK_SECRET` | **yes** | `whsec_...` from `stripe listen` / Dashboard |
| `STRIPE_CURRENCY` | no | default `bdt` |
| `CLIENT_PAYMENT_SUCCESS_URL` | yes* | append `?session_id={CHECKOUT_SESSION_ID}` |
| `CLIENT_PAYMENT_FAIL_URL` | yes* | |
| `CLIENT_PAYMENT_CANCEL_URL` | yes* | |
| `GEMINI_API_KEY` | **yes** | server-only; assistant returns `503` until set |
| `GEMINI_MODEL` | no | default `gemini-3.8-flash` (Google retired `gemini-2.0-flash`) |
| `GEMINI_TIMEOUT_MS` | no | per-attempt Gemini timeout (ms), default `20000` |
| `IMGBB_API_KEY` | no | image hosting for `POST /api/uploads/image`; uploads return `503` until set |

`STRIPE_API_HOST/PORT/PROTOCOL` and `GEMINI_BASE_URL` are optional test-only
endpoint overrides - empty by default, the test suite points them at local
mocks so the whole checkout, webhook and AI path runs offline.

## Testing

```bash
npm test
```

`tests/run-tests.mjs` starts a local mock Stripe and a local Gemini stub,
spawns the real API on `:5055`, resets the collections, then runs HTTP +
direct-MongoDB assertions covering: auth/profile/admin users, crops, batch
management, order rules with server-side math, the Stripe webhook
(idempotency, oversell prevention, refunds), the AI assistant (prompt
injection, error mapping, rate limit), dashboard aggregations, and a full
route/middleware matrix sweep.

## Deployment (Vercel)

**Live API:** https://krishi-haat-server-henna.vercel.app
(verify with `GET /api/health` → `"status": "ok"`, `"database": "connected"`).

The API runs as **native Express on Vercel** with zero configuration:
`vercel.json` contains `{}` (Vercel's Node defaults) and `package.json`
declares `"main": "src/server.js"`. No code changes are needed between local
and production — only environment values.

1. Import `sudiptoroy12/KrishiHaat_Server` into Vercel.
2. Set **every required variable** from the Environment table in Project
   Settings (Production + Preview): `MONGODB_URI`, `JWT_SECRET`,
   `BETTER_AUTH_SECRET`, `CLIENT_URL`, `STRIPE_SECRET_KEY`,
   `STRIPE_WEBHOOK_SECRET`, `GEMINI_API_KEY`, plus the three
   `CLIENT_PAYMENT_*_URL` values pointing at the **deployed** client (each
   with `?session_id={CHECKOUT_SESSION_ID}` on the success URL).
   - `CLIENT_URL` must list the deployed frontend origin(s), comma
     separated — it feeds both the CORS allowlist and Better Auth
     `trustedOrigins`.
   - `NODE_ENV=production` enables HSTS.
3. Deploy, then check `GET /api/health` reports `database: connected`
   (if not, the Atlas allowlist or `MONGODB_URI` is wrong).
4. Register the production webhook URL in the Stripe Dashboard and put its
   signing secret in `STRIPE_WEBHOOK_SECRET` (see "Payments" above).
5. Point the client's `NEXT_PUBLIC_API_URL` at this deployment.

## Security rules (plan 13)

- Prices and `totalAmount` are always recomputed server-side from the batch.
- Roles are read from MongoDB after JWT verification - never from the body.
- Only the signature-verified webhook can mark an order paid; amounts are
  re-checked against the Checkout session it re-retrieves from Stripe.
- `availableKg` changes only through a conditional atomic `$inc` inside the
  webhook - never read-modify-write, so overselling is impossible.
- Every user/operator query filters by the JWT email - no cross-user access.
- Profile updates cannot touch `email`, `role` or `isVerified`.
- Helmet-style headers, CORS allowlist with credentials off, body size
  limits, rate limiting on `/api/ai` and the token exchange.
