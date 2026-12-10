# Recovery Ring

![CodeRelay 5.0](https://img.shields.io/badge/CodeRelay-5.0-B7FF00?style=flat-square&labelColor=111111)
![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522.14-339933?style=flat-square&logo=nodedotjs&logoColor=white)
![Protocol](https://img.shields.io/badge/MCP-Streamable_HTTP-00E5FF?style=flat-square)
![Data](https://img.shields.io/badge/Data-100%25_Synthetic-FFB020?style=flat-square)

**Consent-gated UPI fraud-ring tracing, recoverability scoring, and human-approved investigation workspace built on the Model Context Protocol (MCP) and TrueForge.**

> [!IMPORTANT]
> **Synthetic Prototype — Not Production-Ready:** Recovery Ring is a **demonstration prototype** built for CodeRelay 5.0. It does **not** connect to any live bank, NPCI/UPI rail, or law-enforcement system, and it does **not** guarantee fund recovery.
>
> - **Synthetic data only:** All accounts, transactions, victim reports, phone numbers, and URLs are 100% synthetic. **Do not submit real personal or financial information** to local or hosted instances.
> - **Unauthenticated endpoints:** `/ledger/mcp`, `/cases/mcp`, and `/api/*` have **no authentication, authorization, or rate limiting**. MCP `destructiveHint` confirmations are **client-side UI prompts** in TrueForge, not server-side authorization.

---

## Table of Contents

- [Problem Statement & Motivation](#problem-statement--motivation)
- [What Recovery Ring Does](#what-recovery-ring-does)
- [Live Demo (CodeRelay 5.0)](#live-demo-coderelay-50)
- [Key Features](#key-features)
- [Architecture Overview](#architecture-overview)
- [Technology Stack](#technology-stack)
- [Screenshots & Demo Flow](#screenshots--demo-flow)
- [Local Installation & Setup](#local-installation--setup)
- [Environment Variables](#environment-variables)
- [Testing](#testing)
- [Safety, Privacy & Limitations](#safety-privacy--limitations)
- [Future Scope](#future-scope)
- [Contributors & Acknowledgements](#contributors--acknowledgements)

---

## Problem Statement & Motivation

In fast-moving UPI payment scams (such as fake profile-expiry calls or malicious parcel-clearance APK links), organized fraud rings split and route stolen funds across multi-hop mule accounts within minutes. Meanwhile, initial cyber-cell intake is fragmented:

- **Delayed, messy victim reports:** Victims often report incidents in regional languages (such as Bengali or Hindi), through a helper, on unreliable mobile connections, or without a 12-digit Unique Transaction Reference (UTR).
- **Rotated infrastructure:** Scammers rotate first-hop collector UPI IDs across victims while funneling funds into shared downstream layer accounts.
- **False-positive freeze risk:** Legitimate high-volume merchants (e.g., local shops) can appear downstream when a victim mistypes a UPI handle, creating collateral harm if accounts are frozen blindly.
- **Privacy & oversight gaps:** Victims need granular control over how their data is traced, shared with banks, or linked to other cases, and irreversible actions require explicit human officer sign-off.

Recovery Ring demonstrates how an AI investigator orchestrated via **TrueForge** and **MCP tool servers** can accelerate triage and cross-case correlation while enforcing strict consent gates, transparent assumptions, and human-in-the-loop approvals.

---

## What Recovery Ring Does

Recovery Ring combines a Node.js web portal, two Streamable HTTP MCP servers (`/ledger/mcp` and `/cases/mcp`), a public synthetic demo ledger (`400` transactions across `80` accounts), and six agent skills (`skills/`) to support end-to-end fraud-ring triage:

1. **Intakes multilingual victim reports** via an offline-capable web form (`/submit.html`) with idempotent submission retries.
2. **Enforces revocable per-victim consent** (`trace`, `share`, and `link`) at both the HTTP API and MCP tool layers.
3. **Verifies the origin payment UTR** against victim-reported account, amount, and time window before allowing downstream tracing.
4. **Traces funds server-side** using First-In, First-Out (FIFO) lot accounting and computes exponential-decay recoverability rankings with merchant counter-evidence signals.
5. **Correlates related cases** into suspected fraud rings using exact shared identifiers (strong links) vs. scam-script cosine similarity (weak links flagged for officer review).
6. **Supports human-reviewed actions**—marking irreversible MCP tools with `destructiveHint: true` so compatible MCP clients (like TrueForge) pause for officer sign-off in chat before simulated freeze requests, complaint packets, ring notifications, or mule confirmations are recorded—and visualizes progress on a live Officer Dashboard (`/dashboard.html`) and Victim Status page (`/status.html`).


## Live Demo (CodeRelay 5.0)

The hosted demonstration is split across the public Recovery Ring web application, its backend, and a saved TrueForge agent.

| Component | Live URL | Purpose |
| :--- | :--- | :--- |
| **Frontend** | https://recovery-ring.vercel.app/ | Public overview and entry point for the victim and officer portals. |
| **Victim Report Form** | https://recovery-ring.vercel.app/submit.html | Submit a synthetic UPI-fraud report. |
| **Officer Dashboard** | https://recovery-ring.vercel.app/dashboard.html | View submissions, cases, investigation progress, and the audit log. |
| **Backend Health** | https://recovery-ring.onrender.com/healthz | Check whether the backend service is responding. |
| **Cases MCP Server** | https://recovery-ring.onrender.com/cases/mcp | Streamable HTTP MCP endpoint for case intake and investigation workflow tools. |
| **Ledger MCP Server** | https://recovery-ring.onrender.com/ledger/mcp | Streamable HTTP MCP endpoint for synthetic-ledger lookup, tracing, and recoverability tools. |
| **TrueForge Investigation Agent** | https://proxy-production-bd90f5d6.up.railway.app/agents/recovery-ring-financial-investigation-agent | Open the saved Recovery Ring investigation agent. |

### Judge access

- The saved TrueForge agent is protected by a **Basic Auth** login prompt. Judge-demo credentials are shared separately in the presentation/demo handout; passwords are intentionally not published in this repository.
- The frontend is publicly accessible. The backend REST and MCP endpoints currently do **not** enforce API authentication or rate limiting; do not submit real personal, banking, or victim information.
- The Render free service may sleep when idle. The first backend request after inactivity can take longer while the service wakes.
- The hosted backend uses the existing Supabase-backed demo state. **Do not run `npm run seed` or reset scripts against the hosted database.** Those commands are for local development/evaluation only.


---

## Key Features

### 1. Victim Complaint Intake
- Multilingual submission portal (`/submit.html`) supporting English, Bengali (`বাংলা`), and Hindi (`हिन्दी`), including helper-assisted filing (`assisted: true`).
- Browser `localStorage` offline queue (`rr_queue`) with automatic retry on `408`, `429`, `5xx`, or network failures and `client_request_id` idempotency to prevent duplicate reports.
- Missing-information requests (`request_missing_info`) displayed directly on the victim's status page when fields like an account handle or UTR need clarification.

### 2. Consent-Aware Investigation
- Three independent, revocable switches per case: **`trace`** (open case and follow money), **`share`** (send freeze requests or complaint packets), and **`link`** (discover related cases, group into rings, or send ring notifications).
- Consent is enforced **server-side** in `src/lib/cases.mjs` and `src/servers/ledgerServer.mjs`:
  - Turning off `trace` pauses the case (`paused_consent_withdrawn`), blocks `find_transaction`, `get_account_transactions`, `confirm_origin_payment`, `trace_funds`, `verify_recoverability`, and `record_trail`, excludes the case from `compute_pool_shares` and `get_ring` trail accounts, and redacts trail/score data from `get_case` and `/api/state`.
  - Turning off `share` blocks `send_freeze_request` and `file_complaint_packet`.
  - Turning off `link` blocks `find_related_cases`, immediately removes the case from its ring, and excludes it from `propose_ring` and `notify_linked_victims`.
  - Victim-facing views (`/api/case/:id`) never expose other victims' names, losses, or scam text.

### 3. UTR Verification
- `create_case` initializes `first_payment_utr` to `null` (ignoring any unverified client-supplied UTR).
- Known UTRs are validated with `find_transaction` and locked via `confirm_origin_payment`, which verifies `from === victim_account`, `amount === amount_lost`, and the reported time window (`-48h` to `+1h`), while failing closed on ambiguous or non-consenting records.
- For pre-UTR reports, `get_account_transactions` allows bounded outbound lookup strictly scoped to the consenting case's `victim_account` (filtered by reported amount and time window) and is blocked once a UTR is confirmed.

### 4. Multi-Hop FIFO Fund Tracing
- Authoritative server-side `trace_funds` tool (`src/lib/trace.mjs`) models fund movement forward from `origin_utr` using **FIFO lot matching** inside each account (`opening balances unknown`; outflows exceeding observed inflows are attributed to older unattributed funds).
- Tracks every hop, remaining `still_traced_in_accounts`, and `reached_cash_out` totals at `CASHOUT:` sinks.

### 5. Recoverability Estimation
- Server-side `verify_recoverability` tool (`src/lib/score.mjs`) ranks non-sink accounts using:
  $$\text{expected\_recoverable} = \text{still\_traced} \times e^{-d / \tau}$$
  where $d$ (`freeze_delay_minutes`, `1`–`1440`, default `30`) is expected freeze delay and $\tau$ is the account's amount-weighted mean FIFO hold time in minutes (used when `hold_samples >= 2` and `mean_hold_minutes > 0`; otherwise defaults to `120` minutes).
- Surfaces minimized **merchant counter-evidence signals** when `unique_payers >= 20` and `median_inbound_amount < 500` (`many_unrelated_payers`, `small_typical_amounts`, plus `low_2h_forwarding_share` if `share_forwarded_within_2h < 0.3`) so officers can spot legitimate look-alike merchants before freezing.
- Includes pro-rata frozen-pool restitution math (`compute_pool_shares`) capped at each linked victim's loss.

### 6. Related-Case Discovery
- `find_related_cases` classifies matches across consenting cases as:
  - **Strong links:** exact shared trail account, scammer phone number, phishing URL, or APK package name.
  - **Weak links:** English scam-script (`scam_text_en || scam_text`) unigram/bigram cosine similarity (`>= 0.25` threshold in `src/lib/similarity.mjs`), explicitly flagged as needing officer review and never auto-grouped.
- `propose_ring` groups consenting cases (`>= 2`, or `>= 1` when adding to an existing `ring_id`) into a `suspected` ring with recorded evidence basis.

### 7. Human-Approved Investigation Actions
- Exactly **four** MCP tools on `/cases/mcp` declare `destructiveHint: true` so compatible MCP clients (such as TrueForge's shield menu) pause for officer confirmation before calling them:
  1. `send_freeze_request` — records a simulated bank freeze request with amount at risk, expected recoverable estimate, reason, and mandatory counter-evidence check (rejects `CASHOUT:` sinks; requires `share` consent).
  2. `file_complaint_packet` — records a structured simulated complaint packet (requires `share` consent).
  3. `notify_linked_victims` — records generic notifications for consenting ring members (skips withdrawn `link` consent).
  4. `confirm_mule` — promotes an account from suspected to confirmed mule with evidence (rejects `CASHOUT:` sinks).
- **Important distinction:** `destructiveHint: true` is an **MCP client UI hint**, not server-side authentication or authorization. Because `/cases/mcp` is unauthenticated in this demo, direct HTTP callers are not blocked by server-side approval tokens.

---

## Architecture Overview

Recovery Ring runs as a **single Express.js process** serving the web portals, REST APIs, and two stateless Streamable HTTP MCP endpoints (`/ledger/mcp` and `/cases/mcp`). All business rules and consent checks live in `src/lib/cases.mjs` so both the web UI and MCP tools enforce identical invariants.

```mermaid
flowchart LR
    subgraph Clients["Users & Agent Client"]
        Victim["Victim / Helper Browser"]
        Officer["Officer Browser"]
        TF["TrueForge Agent\n(agent/instructions.md + skills/)"]
    end

    subgraph Server["Recovery Ring Server (src/server.mjs · Port 3333 / PORT)"]
        UI["Static Portals\n/ · /submit.html · /status.html · /dashboard.html"]
        API["REST API\n/api/submit · /api/case/:id · /api/consent · /api/state"]
        LedgerMCP["MCP Server 1: /ledger/mcp\n(Read-only: find_transaction, get_account_transactions,\ntrace_funds, verify_recoverability)"]
        CasesMCP["MCP Server 2: /cases/mcp\n(Intake, linking, pool math + 4 destructiveHint tools)"]
        Core["Domain & Consent Engine\nsrc/lib/cases.mjs · trace.mjs · score.mjs · similarity.mjs"]
    end

    subgraph Storage["Data & Persistence"]
        LedgerJSON["Public Demo Ledger\ndata/demo/ledger.json (400 txs, 80 accts)"]
        JsonStore["Local JSON Store\ndata/store.json (dev / tests)"]
        SupaDB["Supabase PostgreSQL\npublic.recovery_ring_state (JSONB)\nwhen DATABASE_URL is set"]
    end

    Victim --> UI
    Victim --> API
    Officer --> UI
    Officer --> API
    TF -- "Streamable HTTP (unauthenticated)" --> LedgerMCP
    TF -- "Streamable HTTP (client destructiveHint prompt)" --> CasesMCP

    API --> Core
    LedgerMCP --> Core
    CasesMCP --> Core
    LedgerMCP --> LedgerJSON
    Core --> JsonStore
    Core --> SupaDB
```

### Repository Layout

```text
recovery-ring/
├── agent/
│   └── instructions.md          # Main agent workflow, truth rules, and sub-agent roles
├── data/
│   └── demo/
│       ├── ledger.json          # Public synthetic demo ledger (400 transactions, 80 accounts)
│       └── submissions.json     # 9 public synthetic multilingual demo reports (SUB-001..SUB-009)
├── public/
│   ├── index.html               # Platform overview & portal directory
│   ├── submit.html              # Multilingual offline-capable victim report form
│   ├── status.html              # Victim case status & live consent toggles (en / bn / hi)
│   ├── dashboard.html           # Officer command dashboard (3s polling + SVG trail map)
│   └── styles.css               # Shared dark theme styles for the web portals
├── scripts/
│   └── eval.mjs                 # Cross-platform launcher for optional local private evaluation
├── skills/
│   ├── evidence-extraction/     # Translation, field extraction, UTR intake matching
│   ├── trace-money-trail/       # Origin verification & server-side FIFO tracing (+ retired fifo_trace.py)
│   ├── recoverability-score/    # Server-side scoring & counter-evidence inspection
│   ├── consent-rules/           # Per-victim consent enforcement rules
│   ├── freeze-request-format/   # Officer-approved freeze request template
│   └── complaint-packet/        # Complaint packet assembly & ring notification rules
├── src/
│   ├── server.mjs               # Express + MCP Streamable HTTP server & /healthz
│   ├── data/
│   │   ├── generateDemo.mjs     # Deterministic public demo generator (seed 20260915, no ground truth)
│   │   └── seed.mjs             # Resets store and seeds pending synthetic submissions
│   ├── lib/
│   │   ├── cases.mjs            # Case lifecycle, consent enforcement, linking, restitution, actions
│   │   ├── ledger.mjs           # Read-only ledger loader, hold-time & account profile metrics
│   │   ├── trace.mjs            # Forward FIFO fund tracer
│   │   ├── score.mjs            # Exponential-decay recoverability scorer
│   │   ├── similarity.mjs       # Unigram/bigram cosine similarity for scam scripts
│   │   ├── restitution.mjs      # Loss-capped pro-rata pool share allocator
│   │   ├── rng.mjs              # Deterministic PRNG (mulberry32)
│   │   └── store.mjs            # JSON file + Supabase PostgreSQL JSONB persistence adapter
│   └── servers/
│       ├── ledgerServer.mjs     # MCP server 1 (/ledger/mcp)
│       ├── caseServer.mjs       # MCP server 2 (/cases/mcp)
│       └── util.mjs             # MCP response helpers & destructiveHint annotations
├── supabase/
│   └── schema.sql               # PostgreSQL table definition for public.recovery_ring_state
├── tests/
│   ├── libs.test.mjs            # Unit tests for public demo generator, FIFO tracing, scoring, similarity, pool math
│   ├── e2e.test.mjs             # End-to-end MCP, consent, intake, UI queue, and dashboard tests
│   └── helpers.mjs              # Isolated temp-store & JSON-RPC test harness
├── APPLY-MIGRATION.md           # Deployment notes for the Supabase persistence adapter
└── package.json
```

---

## Technology Stack

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **Runtime** | Node.js (`>=22.14`, ESM) | Application runtime and built-in `node --test` runner |
| **Web & API Server** | `express` (`^5.1.0`) | Static portal hosting, REST endpoints (`/api/*`, `/healthz`), JSON body parsing |
| **Agent Tooling (MCP)** | `@modelcontextprotocol/sdk` (`^1.32.2`) | Streamable HTTP MCP servers (`/ledger/mcp`, `/cases/mcp`) with tool annotations |
| **Schema Validation** | `zod` (`^3.25.0`) | Strict input validation for MCP tool arguments |
| **Database Client** | `pg` (`^8.16.3`) | Optional PostgreSQL persistence (`public.recovery_ring_state` JSONB snapshot on Supabase) |
| **Frontend UI** | Vanilla HTML, CSS, JavaScript | Zero-build portals, `localStorage` offline queue, SVG trail graph, `en`/`bn`/`hi` localization |
| **Agent Orchestration** | TrueForge (`@truefoundry/trueforge`) + `cloudflared` | Optional external agent runtime, skill loading, dynamic sub-agents, and approval shield |

---

## Screenshots & Demo Flow

> [!NOTE]
> **Screenshot Placeholders:** Screenshot assets are not committed to the public repository yet (local captures are excluded via `.gitignore`). Add captured screenshots under `docs/screenshots/` and update the links below before presenting.

| View | Planned Path | What It Shows |
| :--- | :--- | :--- |
| **Overview Portal** | `[Placeholder: docs/screenshots/overview.png]` | CodeRelay 5.0 landing page (`/`) with pipeline overview and portal links. |
| **Victim Report Form** | `[Placeholder: docs/screenshots/submit.png]` | Multilingual fraud intake form (`/submit.html`) with granular consent switches and offline queue indicator. |
| **Victim Status & Consent** | `[Placeholder: docs/screenshots/status.png]` | Live timeline in English, Bengali, or Hindi (`/status.html`) with instant consent withdrawal toggles. |
| **Officer Dashboard** | `[Placeholder: docs/screenshots/dashboard.png]` | Auto-refreshing command view (`/dashboard.html`) with cases, SVG ring money-trail map, freeze requests, claims, and audit log. |

### Walkthrough Scenario (Public Demo Dataset)
1. **Multilingual intake & missing info:** `SUB-001` (Bengali), `SUB-002` (Hindi), and `SUB-003` (English) describe the same fake FASTag profile-expiry scam using rotated collector UPI IDs. `SUB-008` lacks a UTR and is matched via `get_account_transactions`; `SUB-009` has a mistyped UPI handle (`@northbnk`) and triggers `request_missing_info`.
2. **Tracing & recoverability:** Under active `trace` consent, `trace_funds` and `verify_recoverability` trace multi-hop splits and rank accounts by `expected_recoverable`.
3. **Counter-evidence protection:** `SUB-007` paid a legitimate kirana shop (`patel.kirana@eastbank`); `verify_recoverability` surfaces merchant counter-evidence signals (`many_unrelated_payers`, `small_typical_amounts`, `low_2h_forwarding_share`) for officer review.
4. **Ring correlation & weak-link review:** `SUB-001`–`SUB-003` link strongly via shared phone and downstream layer accounts; `SUB-004`, `SUB-005`, `SUB-008` link strongly via shared phishing URL and APK (`com.parcel.clear.demo`); `SUB-006` shares only a look-alike toll-tag script with `SUB-003` and is flagged as a `weak` match requiring officer review.
5. **Consent revocation & approval gating:** Turning off `link` consent on `/status.html` immediately removes the case from its ring on `/dashboard.html`; freeze requests, complaint packets, ring notifications, and mule confirmations pause for officer approval in TrueForge.

---

## Local Installation & Setup

### Prerequisites
- **Node.js `22.14+`** (tested on Node `v24.15.0`)
- **npm**
- *(Optional for agent demo)* `cloudflared` and **TrueForge** (`npx @truefoundry/trueforge@latest`)

### 1. Run Locally (JSON File Store)

```bash
git clone https://github.com/samirkshaw/recovery-ring.git
cd recovery-ring
npm install
npm run seed
npm start
```

Open `http://localhost:3333` in your browser:
- `/` — Overview & portal directory
- `/submit.html` — Victim report form
- `/status.html?case=CASE-001` — Victim status & consent controls
- `/dashboard.html` — Officer dashboard
- `/healthz` — Health check endpoint

> [!NOTE]
> On first startup (`npm start`), if the case store has no submissions, the server automatically seeds the 9 synthetic pending reports (`SUB-001`–`SUB-009`). Running `npm run seed` explicitly resets and re-seeds the store.

> [!WARNING]
> Running `npm run seed` intentionally resets the case store (`data/store.json`, or `public.recovery_ring_state` if `DATABASE_URL` is set) back to the 9 synthetic pending submissions. Never run `npm run seed` against a populated hosted demo database.

### 2. Connect TrueForge (Optional Agent Demo)

TrueForge blocks `localhost` MCP connectors by default, so expose the local server over HTTPS in a second terminal:

```bash
cloudflared tunnel --url http://localhost:3333
```

In a third terminal, launch TrueForge:

```bash
npx @truefoundry/trueforge@latest
```

Then open `http://localhost:8790` and configure the agent:
1. **Settings → Connectors → Add MCP server** (Auth type: **None**):
   - `<tunnel-or-deployed-url>/ledger/mcp`
   - `<tunnel-or-deployed-url>/cases/mcp`
2. *(Not required)* **Settings → Sandbox providers:** Client-side sandbox FIFO/scoring workflows (`skills/trace-money-trail/fifo_trace.py`) are retired; tracing and scoring run server-side.
3. **Build Agent:** Paste the contents of `agent/instructions.md` and import all six folders under `skills/`.
4. **Select MCP Tools:** Enable all tools from both servers (`find_transaction`, `get_account_transactions`, `trace_funds`, `verify_recoverability`, plus `/cases/mcp` tools). In the shield/approval menu, mark `send_freeze_request`, `file_complaint_packet`, `notify_linked_victims`, and `confirm_mule` as needing approval.
5. **Runtime Config:** Enable **Dynamic sub-agents** (`Extractor`, `Tracer`, `Linker`, `Drafter`).
6. **Start a chat:** `"Open the pending reports, trace each one, and tell me which accounts to freeze first."`

### 3. Hosted Competition Demo (Vercel + Render + Supabase + TrueForge)

> [!WARNING]
> This hosted configuration is intended **only for the CodeRelay 5.0 synthetic demonstration**, not for production workloads. The TrueForge web interface is protected by Basic Auth, but the Recovery Ring REST and MCP endpoints remain unauthenticated and the backend is intended to run as a single instance.

**Current hosted services**
- Frontend: [Vercel](https://recovery-ring.vercel.app/)
- Backend and MCP servers: [Render](https://recovery-ring.onrender.com/)
- Persistent state: Supabase PostgreSQL (`public.recovery_ring_state`)
- Saved investigation agent: [Open Recovery Ring Agent](https://proxy-production-bd90f5d6.up.railway.app/agents/recovery-ring-financial-investigation-agent) (Basic Auth required)

When `DATABASE_URL` is set, Recovery Ring loads and persists its singleton JSONB state in PostgreSQL (`public.recovery_ring_state`) instead of `data/store.json`:

1. Create the state table in Supabase using `supabase/schema.sql`.
2. Configure `NODE_ENV=production` and `DATABASE_URL` (Supabase Session Pooler URI) in your hosting environment (e.g., Render).
3. Run **one** application instance—the JSONB snapshot adapter serializes writes within a single process and does not coordinate writes across multiple instances.

---

## Environment Variables

Do **not** commit `.env` files or real credentials. Use placeholders in local documentation:

| Variable | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `PORT` | No | `3333` | HTTP port the Express + MCP server binds to (`0.0.0.0`). |
| `NODE_ENV` | Hosted demo | `development` | When set to `production`, startup refuses to run without `DATABASE_URL`. |
| `DATABASE_URL` | When `NODE_ENV=production` | *(unset)* | PostgreSQL connection URI (e.g., `postgresql://postgres.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres`). Uses `data/store.json` when unset. |
| `STORE_PATH` | No | `data/store.json` | Overrides the local JSON case-store file path (used by tests). |
| `LEDGER_PATH` | No | `data/demo/ledger.json` | Overrides the synthetic bank ledger JSON file path. |
| `SUBMISSIONS_PATH` | No | `data/demo/submissions.json` | Overrides the synthetic submissions JSON file path used when seeding. |

---

## Testing

The test suite uses Node's built-in test runner (`node --test`) against isolated temporary directories (`os.tmpdir()`) so it does not overwrite `data/store.json` or require a PostgreSQL database:

```bash
npm test
```

Current coverage (`45` public tests across `tests/libs.test.mjs` and `tests/e2e.test.mjs`):
- Deterministic public demo ledger generation (`src/data/generateDemo.mjs` -> `data/demo/`) without private role labels or ground-truth files
- Server-side FIFO tracing, recoverability scoring, merchant counter-evidence, script similarity, and pro-rata pool splitting
- MCP tool discovery, `destructiveHint` verification, UTR validation, and pre-UTR lookup scoping
- Consent gating (`trace`, `share`, `link`), withdrawal/restoration transitions, and data redaction
- Victim intake idempotency (`client_request_id`), `localStorage` offline queue retries, and officer dashboard rendering

### Public Demo vs. Private Evaluation Datasets

All default commands (`npm start`, `npm run seed`, `npm run generate`, `npm test`) run against the **public demo dataset** under `data/demo/`, which contains no private evaluation answers, account role tags, or ground-truth files.

For organizers running a local private evaluation dataset (gitignored and not included in the public repository), cross-platform npm scripts invoke `scripts/eval.mjs` on Windows PowerShell, CMD, macOS, and Linux:

| Public Demo Command | Local Private Evaluation Command |
| :--- | :--- |
| `npm start` | `npm run eval:start` |
| `npm run seed` | `npm run eval:seed` |
| `npm run generate` | `npm run eval:generate` |
| `npm test` | `npm run eval:test` |

---

## Safety, Privacy & Limitations

- **Synthetic data only:** All ledger records, victim reports, UPI handles (`@eastbank`, `@westbank`, `@northbank`), phone numbers (`+91-90001-*`), and URLs (`*.example`) are synthetic. Do not enter real victim PII or banking credentials into demo deployments.
- **No live banking or legal authority:** Freeze requests (`status: "sent (simulated)"`) and complaint packets (`status: "filed (simulated)"`) are recorded only in the local or demo store. Real freezes, liens, and refunds are governed by banks, NPCI, RBI, and courts.
- **Analytical assumptions:**
  - `trace_funds` assumes FIFO ordering inside accounts with **unknown opening balances**; outflows exceeding observed inflows are attributed to older unknown funds.
  - `expected_recoverable` is an exponential-decay estimate based on observed hold times or a `120`-minute default $\tau$, not an account balance or recovery guarantee.
  - Counter-evidence signals are decision-support indicators, never proof of innocence or guilt.
- **Unauthenticated demo endpoints:** For competition and TrueForge connector simplicity (`Auth: None`), `/ledger/mcp`, `/cases/mcp`, and `/api/*` do **not** enforce API authentication, session tokens, or rate limiting. Human-approval gating (`destructiveHint: true`) is enforced by the MCP client (TrueForge), not cryptographically by the server. Anyone with network access to a public deployment URL can call REST or MCP endpoints directly.
- **Single-instance persistence:** The PostgreSQL JSONB snapshot adapter (`public.recovery_ring_state`) assumes a single running server instance.

---

## Future Scope

- **Authentication & RBAC:** Add API key / OAuth2 authentication for MCP servers, signed session auth for the Officer Dashboard, and victim-scoped access tokens for `/api/case/:id` and `/api/consent`.
- **Server-side approval workflows:** Enforce two-person/officer cryptographic approval tokens server-side before executing irreversible actions rather than relying solely on MCP client `destructiveHint` prompts.
- **Normalized multi-instance database schema:** Migrate from a singleton JSONB snapshot to normalized PostgreSQL tables with row-level transactions and optimistic locking for horizontal scaling.
- **Live rail & agency adapters:** Replace the read-only synthetic ledger with audited adapters for bank/NPCI/I4C-compliant reporting formats and real-time webhook status updates.
- **Richer multilingual & OCR intake:** Support structured evidence extraction from screenshots and voice transcripts with confidence calibration across additional regional languages.

---

## Contributors & Acknowledgements

- **Author & Maintainer:** Samir Kumar Shaw (`samirkshaw`)
- **Built for:** **CodeRelay 5.0**
- **Powered by:** [Model Context Protocol (MCP)](https://modelcontextprotocol.io/), TrueForge, Express.js, and Supabase PostgreSQL.
