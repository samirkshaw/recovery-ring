# Recovery Ring Supabase persistence patch

This patch adds a PostgreSQL-backed persistence adapter while preserving the existing synchronous case-management functions and local JSON test backend.

## Files in this patch
- `src/lib/store.mjs`: local JSON + Supabase PostgreSQL JSONB snapshot adapter.
- `src/server.mjs`: async store startup, request-boundary flushes, Render-compatible `0.0.0.0` binding and `/healthz`.
- `src/servers/util.mjs`: waits for queued database writes before completing MCP tool calls.
- `src/data/seed.mjs`: supports explicit seeding when `DATABASE_URL` is configured.
- `package.json`: adds `pg`.
- `supabase/schema.sql`: records the table definition already created in Supabase.

## Apply
1. Extract this patch into the existing deployment project folder and allow it to overwrite matching files.
2. In that project folder, run `npm install`. This installs `pg` and updates `package-lock.json` to match `package.json`.
3. Run `npm test` and confirm the existing tests still pass.
4. Do not set `DATABASE_URL` on your local machine yet; local tests should continue using the JSON store.
5. Do not run `npm run seed` against a populated Supabase database; it resets the case store.

## Runtime design and limitation
- Without `DATABASE_URL`, the app uses the existing JSON file store.
- With `DATABASE_URL`, startup loads `public.recovery_ring_state` and writes serialized JSONB snapshots.
- HTTP and MCP request handlers wait for pending database writes before returning.
- Run one Render application instance for this initial deployment. This adapter does not provide multi-instance write coordination.
- Use the Supabase Session Pooler URI as a Render environment variable named `DATABASE_URL`. Never commit the URI or password.
- Render should set `NODE_ENV=production`; startup refuses to run in production without `DATABASE_URL`.
