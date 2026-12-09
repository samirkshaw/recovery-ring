# Contributing to Recovery Ring

Thank you for your interest in contributing to Recovery Ring! This repository is a synthetic demonstration prototype built for CodeRelay 5.0.

## Ground Rules

1. **Synthetic data only:** Never commit real victim reports, real phone numbers, real UPI handles, or real banking/transaction records.
2. **No secrets or credentials:** Never commit `.env` files, `DATABASE_URL` connection strings, API keys, passwords, or private tunnel URLs.
3. **Preserve safety and consent invariants:** Changes to `src/lib/cases.mjs` or `src/servers/` must preserve `trace`, `share`, and `link` consent enforcement, origin UTR validation, and `destructiveHint: true` annotations on irreversible MCP tools.
4. **Keep public and private data separate:** Public changes and tests must work exclusively with the synthetic demo dataset under `data/demo/`.

## Local Development

1. Fork and clone the repository.
2. Install dependencies (Node.js `>=22.14`):
   ```bash
   npm install
   ```
3. Run the public test suite before and after making changes:
   ```bash
   npm test
   ```
   Public tests run against isolated temporary directories and do not require PostgreSQL or modify `data/store.json`.

## Pull Requests

- Keep pull requests focused and include unit or end-to-end test coverage in `tests/` for behavioral changes.
- Verify formatting and trailing whitespace with `git diff --check`.
- Do not commit generated runtime state (`data/store.json`) or local screenshots containing sensitive host details.
