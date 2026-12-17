# KrishiHaat — Server

Express.js + MongoDB (Mongoose) API for the KrishiHaat Farm-to-Home Harvest
Pre-Order Platform. Written in **JavaScript (ES Modules)** with the feature-based
modular pattern (Module 57): every feature lives in `src/modules/<feature>/` with
its own `route → controller → service → model`.

## Quick start

```bash
npm install
cp .env.example .env    # then fill in real values
npm run dev             # development (nodemon) → http://localhost:5000
npm start               # production
```

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Start with hot reload (nodemon) |
| `npm start` | Start in production mode |

## Endpoints

- `GET /` — service info
- `GET /api/health` — health check (status, environment, database, uptime)

Feature endpoints are added per module — see `DEVELOPMENT_PLAN.md` §8.

## Environment

All configuration lives in `.env` (gitignored). Copy `.env.example` and fill
in real values. **Never commit or hardcode credentials** — MongoDB, Better Auth,
JWT, SSLCommerz and Gemini secrets stay on the server only.
