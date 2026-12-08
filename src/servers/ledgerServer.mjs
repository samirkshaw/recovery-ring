// MCP server 1: the synthetic bank ledger. Every tool here is read-only.
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { findTransaction, accountTransactions, accountProfile } from '../lib/ledger.mjs';
import { traceFunds } from '../lib/trace.mjs';
import { scoreTraces } from '../lib/score.mjs';
import { ok, fail, READ_ONLY } from './util.mjs';

export function buildLedgerServer() {
  const server = new McpServer({ name: 'ledger', version: '1.0.0' });

  server.registerTool(
    'find_transaction',
    {
      description: 'Look up one transaction by its UTR (transaction ID). Returns who paid whom, how much and when, or says it was not found. Use this first when the victim gave a transaction ID.',
      inputSchema: { utr: z.string().describe('The 12-digit transaction ID') },
      annotations: READ_ONLY,
    },
    async ({ utr }) => {
      const t = findTransaction(utr.trim());
      return t ? ok(t) : fail('not_found', `No transaction with ID ${utr}. Ask the victim to check the ID or give the date, time and amount.`);
    }
  );

  server.registerTool(
    'get_account_transactions',
    {
      description: 'List transactions for one account (UPI ID), oldest first. Use direction "in" or "out" to filter and "since" (ISO time) to narrow it. Results can be long, so use the filters. Use this to find a victim payment when no transaction ID is given: search the victim account with direction "out".',
      inputSchema: {
        account: z.string().describe('UPI ID, for example name@alphabank'),
        direction: z.enum(['in', 'out', 'both']).optional(),
        since: z.string().optional().describe('ISO time, only transactions at or after this'),
        limit: z.number().int().min(1).max(500).optional(),
      },
      annotations: READ_ONLY,
    },
    async (a) => ok(accountTransactions(a.account, { direction: a.direction, since: a.since, limit: a.limit ?? 200 }))
  );

  server.registerTool(
    'get_account_profile',
    {
      description: 'Behaviour summary of an account from its observed transactions: how many different people paid it, typical amounts, how fast money leaves it. Use it to look for counter-evidence, for example a shop-like account with many different payers and small regular amounts. It never shows a balance and never says whether an account is a mule.',
      inputSchema: { account: z.string() },
      annotations: READ_ONLY,
    },
    async ({ account }) => ok(accountProfile(account))
  );

  server.registerTool(
    'trace_funds',
    {
      description: 'Follow one victim payment forward through the ledger (FIFO inside each account, opening balances unknown). Returns every hop, where the money is still traced to, and how much reached a cash-out point. This is the server-side result to compare with your own sandbox calculation.',
      inputSchema: { origin_utr: z.string().describe('UTR of the victim payment'), as_of: z.string().optional() },
      annotations: READ_ONLY,
    },
    async ({ origin_utr, as_of }) => {
      const t = traceFunds(origin_utr.trim(), as_of || null);
      return t.found ? ok(t) : fail('not_found', `No transaction with ID ${origin_utr}.`);
    }
  );

  server.registerTool(
    'verify_recoverability',
    {
      description: 'Recompute the recoverability ranking on the server so you can check your own sandbox result before acting. Formula: expected_recoverable = still_traced * exp(-d / tau). d defaults to 30 minutes and tau comes from the account\'s own hold times (default 120 minutes when it has fewer than 2 samples). Returns a ranked list of accounts to freeze.',
      inputSchema: {
        origin_utrs: z.array(z.string()).min(1).describe('UTRs of the victim payments to include'),
        freeze_delay_minutes: z.number().min(1).max(1440).optional(),
      },
      annotations: READ_ONLY,
    },
    async ({ origin_utrs, freeze_delay_minutes }) => {
      const traces = origin_utrs.map((u) => traceFunds(u.trim()));
      const missing = traces.filter((t) => !t.found).map((t) => t.origin_id);
      if (missing.length === traces.length) return fail('not_found', `None of these transaction IDs exist: ${missing.join(', ')}`);
      return ok({ ...scoreTraces(traces, freeze_delay_minutes ? { freeze_delay_minutes } : {}), ignored_unknown_ids: missing });
    }
  );

  return server;
}
