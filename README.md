# Recovery Ring

A UPI fraud-ring tracing and recovery agent, built on TrueForge. It reads victim reports, follows the money through a bank ledger, ranks which accounts a freeze could still recover, links victims of the same ring (with their consent), and prepares freeze requests and complaint packets. A human officer approves every action that cannot be undone. **All data is synthetic.**

## What is in the box
- `src/` two MCP tool servers (`/ledger/mcp` read-only bank ledger, `/cases/mcp` shared case store) and a web server.
- `public/` officer dashboard, victim status page (English, Bengali, Hindi, consent switches), offline-capable report form.
- `skills/` six skills for the agent. `agent/instructions.md` agent instructions and sub-agent roles.
- `data/` generated synthetic ledger (406 transactions, 85 accounts, 3 rings) and 9 victim reports.
- `tests/` 39 tests: `npm test`.

## Run it (Windows PowerShell)
Needs Node 22.14 or newer.
```
cd recovery-ring
npm install
npm run seed
npm start
```
Open http://localhost:3333 to see the pages. Leave this window running.

Second PowerShell window, make the tools reachable by TrueForge (it blocks localhost):
```
cloudflared tunnel --url http://localhost:3333
```
Copy the `https://....trycloudflare.com` address. It changes every time you restart.

Third window: `npx @truefoundry/trueforge@latest`, then open http://localhost:8790.

## Set up TrueForge
1. Settings → Connectors → Add MCP server, twice, Auth type **None**:
   - `<tunnel>/ledger/mcp`
   - `<tunnel>/cases/mcp`
2. *(Optional)* Settings → Sandbox providers — client-side sandbox FIFO/scoring workflows are retired; tracing and scoring run server-side.
3. Build Agent → paste `agent/instructions.md`. Add each folder in `skills/` as a skill.
4. Select MCP Tools: enable all tools from both servers (`find_transaction`, `get_account_transactions`, `trace_funds`, `verify_recoverability` on `/ledger/mcp`, plus `/cases/mcp` tools). In the shield menu, mark `send_freeze_request`, `file_complaint_packet`, `notify_linked_victims`, `confirm_mule` as needing approval. These four already declare themselves irreversible. The bookkeeping tools are unlabeled and run without a pause, by design.
5. Runtime Config → turn on Dynamic sub-agents.
6. Start a new chat: "Open the pending reports, trace each one, and tell me which accounts to freeze first."

## Demo flow
1. Agent opens cases, reads Bengali and Hindi reports, asks for what is missing (V-cases with missing transaction ID).
2. Server traces and scores (`trace_funds` and `verify_recoverability`) under active trace consent, surfacing any merchant counter-evidence signals.
3. Links cases into a ring; weak script-only links are flagged for review.
4. Freeze request shows the account first; you approve or deny.
5. Open the dashboard (updates every 3 seconds) and a victim status page. Turn link consent off and watch the case leave the ring.

## Limits, stated honestly
- The ledger is synthetic. Real banks do not expose data like this, and freeze and refund rules are set by banks, RBI and courts. Nothing here talks to a real bank.
- FIFO is an assumption inside accounts with unknown opening balances. The score is an estimate.
- The shared case store is one JSON file for the demo.

## Deployment persistence

Local development and the test suite continue to use the JSON file store. A deployed instance uses Supabase PostgreSQL when `DATABASE_URL` is set. The database must contain the `public.recovery_ring_state` table (see the deployment SQL supplied during setup). The application reads the singleton JSONB state row at startup and serializes writes before completing HTTP and MCP requests.

For the initial free competition deployment, run one application instance. The current JSONB snapshot adapter preserves the existing case-store shape and is not a multi-instance concurrency solution. Do not run `npm run seed` against a populated production database: it intentionally resets the case store.

Render should set `NODE_ENV=production` and provide `DATABASE_URL` using the Supabase Session Pooler URI. The server binds to `0.0.0.0`, uses Render's `PORT`, and exposes `/healthz` for health checks. Never commit the connection URI or database password.
