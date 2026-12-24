# lunch-spots

Maintain the existing Lunch Radar catalog. The Slack agent and discovery tools have been retired.

## Loop

Use Node.js 22.13+ and npm. Run these checks from this directory.

```bash
npm ci
npm run check
npm test
npm run catalog:quality
```

## Layout

- `scripts/enrich-places.ts` updates existing restaurants. Preserve the checks in `scripts/lib/refresh-guard.ts` and `scripts/verify-refresh.ts`.
- `scripts/lib/` contains shared catalog types, matching and parsing rules.
- `ci/` uses Node's test runner with isolated fixtures. Keep network requests out of tests.
- D1 catalog store (Stage 0) details are in `db/README.md`, decisions in `db/DECISIONS.md`, gates in `db/STAGE0.md`. Prefer `npm run db:pull` / `db:push` around DB maintenance. Use `--write-web` only when intentionally replacing repository JSON.

## Constraints

- Keep the host code focused on verification, idempotency and safe writes.
- Use existing dependencies. Do not add npm dependencies on a first cut.
- Never serve a parent directory that exposes sibling files.
