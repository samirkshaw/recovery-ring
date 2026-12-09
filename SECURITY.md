# Security Policy

## Project Scope & Demo Status

Recovery Ring is an **experimental synthetic demonstration prototype** created for CodeRelay 5.0. It is **not production-ready** and does not integrate with live banks, NPCI/UPI rails, or law-enforcement systems.

### Known Demo Design Limitations

The following behaviors are intentional for local and competition demonstrations:

- **Unauthenticated endpoints:** `/ledger/mcp`, `/cases/mcp`, and `/api/*` do not require authentication or rate limiting (built for TrueForge `Auth: None` demo connectivity).
- **Client-side approval prompts:** `destructiveHint: true` relies on the MCP client (such as TrueForge) to prompt a human officer before invoking irreversible tools; the server does not enforce cryptographic approval tokens.
- **Single-instance persistence:** The optional `public.recovery_ring_state` JSONB adapter assumes a single running server instance.

Do not deploy or test this prototype with real personal, financial, or law-enforcement data.

## Reporting a Vulnerability

If you discover a security vulnerability (such as an unintended data exposure, consent bypass, injection bug, or leaked credential):

- **Do not** open a public GitHub issue with exploit details or sensitive values.
- Report it privately via GitHub's **Private Vulnerability Reporting** in this repository's **Security** tab:
  - <https://github.com/samirkshaw/recovery-ring/security/advisories/new>
- Include steps to reproduce, affected files or endpoints, and potential impact.
