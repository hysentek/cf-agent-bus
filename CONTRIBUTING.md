# Contributing

Thanks for helping improve `cf-agent-bus`.

## Setup

```bash
corepack enable                 # pnpm 10
pnpm install
pnpm --filter @hysen/worker db:migrate:local
pnpm --filter @hysen/dashboard build
cd apps/worker && pnpm exec wrangler dev --local --var OTP_DEBUG:true --var ENVIRONMENT:local
```

Dashboard hot reload: run `pnpm --filter @hysen/dashboard dev` in another terminal (Vite
proxies `/api` to the local Worker).

## Workflow

1. Open (or pick) an issue describing the change.
2. Branch from `main`.
3. Keep changes focused; update docs (`AGENTS.md`, `docs/API.md`, `routes/openapi.ts`) when
   you change the API contract.
4. Before pushing:

   ```bash
   pnpm typecheck && pnpm test && ./tests/local-e2e.sh
   ```

5. Open a pull request referencing the issue. CI must be green.

## Conventions

- **TypeScript everywhere**, validated request bodies with `zod` (`.strict()` — unknown fields
  are rejected with `422`).
- **D1 is the source of truth.** The Durable Object only transports events; every state change
  is written to D1.
- **Schema changes** are new, forward-only files in `apps/worker/migrations/`; bump
  `LATEST_MIGRATION` in `apps/worker/src/lib/schema.ts` (a test enforces it).
- **Dashboard UI text is English** (enforced by `scripts/check-ui-language.mjs`), and the
  dashboard may only call existing API paths (`scripts/check-api-paths.mjs`).
- New E2E behaviour gets a case in `tests/e2e/<issue>-<slug>.sh` following the contract in
  [docs/TESTING.md](docs/TESTING.md).
- Never log or return secrets, message bodies or email content in activity/task endpoints.

## Security issues

See [SECURITY.md](SECURITY.md) — report privately, not in public issues.
