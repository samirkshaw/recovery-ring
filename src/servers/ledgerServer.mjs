// MCP server 1: the synthetic bank ledger. Every tool here is read-only.
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { accountTransactions, accountProfile, bankOf } from '../lib/ledger.mjs';
import { traceFunds } from '../lib/trace.mjs';
import { scoreTraces } from '../lib/score.mjs';
import {
  assertTraceConsent,
  assertFindTransactionAuthorized,
  assertAccountTxIntakeAuthorized,
  CaseError,
} from '../lib/cases.mjs';
import { ok, fail, READ_ONLY } from './util.mjs';

function summarizeCounterEvidence(account) {
  const p = accountProfile(account);
  if (!p.known) return { merchant_like: false, signals: [] };
  const manyPayers = p.unique_payers >= 20;
  const smallMedian = p.median_inbound_amount != null && p.median_inbound_amount < 500;
  const slowForwarding = p.share_forwarded_within_2h != null && p.share_forwarded_within_2h < 0.3;
  const merchantLike = manyPayers && smallMedian;
  const signals = [];
  if (merchantLike) {
    signals.push('many_unrelated_payers', 'small_typical_amounts');
    if (slowForwarding) signals.push('low_2h_forwarding_share');
  }
  return { merchant_like: merchantLike, signals };
}

export function buildLedgerServer() {
  const server = new McpServer({ name: 'ledger', version: '1.0.0' });
  const guarded = (fn) => async (args) => {
    try {
      return await fn(args);
    } catch (e) {
      if (e instanceof CaseError) return fail(e.code, e.message);
      console.error(e);
      return fail('internal_error', 'Something went wrong inside the tool server.');
    }
  };

  server.registerTool(
    'find_transaction',
    {
      description: 'Verify one victim payment transaction by its UTR (transaction ID) under an active, trace-consenting case. Returns who paid whom, how much and when, or says it was not found.',
      inputSchema: {
        case_id: z.string().describe('Case ID authorizing the transaction verification'),
        utr: z.string().describe('The 12-digit transaction ID'),
      },
      annotations: READ_ONLY,
    },
    guarded(async ({ case_id, utr }) => {
      const { tx } = assertFindTransactionAuthorized(case_id, utr);
      return tx ? ok(tx) : fail('not_found', `No transaction with ID ${utr}. Ask the victim to check the ID or give the date, time and amount.`);
    })
  );

  server.registerTool(
    'get_account_transactions',
    {
      description: 'Pre-UTR intake lookup: list outbound transactions for a consenting case\'s victim_account when first_payment_utr is not yet known, filtered by reported amount and time window where available.',
      inputSchema: {
        case_id: z.string().describe('Case ID authorizing pre-UTR intake lookup'),
        account: z.string().describe('Victim UPI ID matching the case victim_account'),
        direction: z.literal('out').optional(),
        since: z.string().optional().describe('ISO time, only transactions at or after this'),
        limit: z.number().int().min(1).max(50).optional(),
      },
      annotations: READ_ONLY,
    },
    guarded(async (a) => {
      const auth = assertAccountTxIntakeAuthorized(a.case_id, a.account, a.direction || 'out');
      const res = accountTransactions(auth.account, { direction: 'out', since: a.since, limit: 500 });
      let txs = res.transactions.filter((t) => !auth.blockedUtrs.has(t.id));
      if (auth.amountLost != null) txs = txs.filter((t) => t.amount === auth.amountLost);
      if (auth.timeWindow.minMs != null) {
        txs = txs.filter((t) => {
          const ms = Date.parse(t.time);
          return ms >= auth.timeWindow.minMs && ms <= auth.timeWindow.maxMs;
        });
      }
      const cap = Math.min(a.limit ?? 20, 50);
      return ok({
        account: auth.account,
        total: txs.length,
        returned: Math.min(txs.length, cap),
        truncated: txs.length > cap,
        transactions: txs.slice(0, cap),
      });
    })
  );

  server.registerTool(
    'trace_funds',
    {
      description: 'Follow one victim payment forward through the ledger (FIFO inside each account, opening balances unknown). Returns every hop, where the money is still traced to, and how much reached a cash-out point. Authoritative server-side trace.',
      inputSchema: { origin_utr: z.string().describe('UTR of the victim payment'), as_of: z.string().optional() },
      annotations: READ_ONLY,
    },
    guarded(async ({ origin_utr, as_of }) => {
      const utr = origin_utr.trim();
      assertTraceConsent(utr);
      const t = traceFunds(utr, as_of || null);
      return t.found ? ok(t) : fail('not_found', `No transaction with ID ${origin_utr}.`);
    })
  );

  server.registerTool(
    'verify_recoverability',
    {
      description: 'Compute the recoverability ranking on the server for consented victim payments. Formula: expected_recoverable = still_traced * exp(-d / tau). d defaults to 30 minutes and tau comes from the account\'s own hold times (default 120 minutes when it has fewer than 2 samples). Returns a ranked list of accounts to review for freezing, including minimized merchant counter-evidence signals.',
      inputSchema: {
        origin_utrs: z.array(z.string()).min(1).describe('UTRs of the victim payments to include'),
        freeze_delay_minutes: z.number().min(1).max(1440).optional(),
      },
      annotations: READ_ONLY,
    },
    guarded(async ({ origin_utrs, freeze_delay_minutes }) => {
      const utrs = origin_utrs.map((u) => {
        const utr = u.trim();
        assertTraceConsent(utr);
        return utr;
      });
      const traces = utrs.map((u) => traceFunds(u));
      const missing = traces.filter((t) => !t.found).map((t) => t.origin_id);
      if (missing.length === traces.length) return fail('not_found', `None of these transaction IDs exist: ${missing.join(', ')}`);
      const scored = scoreTraces(traces, freeze_delay_minutes ? { freeze_delay_minutes } : {});
      const ranking = scored.ranking.map((r) => ({
        ...r,
        bank: bankOf(r.account),
        tau_source: r.tau_source === 'default' ? 'default' : 'account history',
        counter_evidence: summarizeCounterEvidence(r.account),
      }));
      return ok({ ...scored, ranking, ignored_unknown_ids: missing });
    })
  );

  return server;
}
