# KrishiHaat - Server

Express.js + MongoDB (Mongoose) API for the KrishiHaat Farm-to-Home Harvest
Pre-Order Platform. Written in **JavaScript (ES Modules)** with the feature-based
modular pattern (Module 57): every feature lives in `src/modules/<feature>/` with
its own `route -> controller -> service -> model`.

Payments run through **Stripe Checkout (test mode)**; the browser only ever
receives a Checkout `url` to redirect to. Payment truth is written exclusively
by the signature-verified Stripe webhook.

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
  modules/<feature>/    # crop, batch, order, payment, user, ai, stats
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
| `GEMINI_MODEL` | no | default `gemini-2.0-flash` |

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
