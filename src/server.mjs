// One process, one port, one tunnel:
//   /ledger/mcp   MCP server 1 (read-only bank ledger)
//   /cases/mcp    MCP server 2 (shared case store, approval-gated irreversible tools)
//   /dashboard.html  officer dashboard      /status.html  victim status and consent
//   /submit.html     victim form (works offline)
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { buildLedgerServer } from './servers/ledgerServer.mjs';
import { buildCaseServer } from './servers/caseServer.mjs';
import * as C from './lib/cases.mjs';
import { db } from './lib/store.mjs';
import { seedStore, ensureData } from './data/seed.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3333);

export function createApp() {
  ensureData();
  if (!Object.keys(db().submissions).length) seedStore();

  const app = express();
  app.use(express.json({ limit: '200kb' }));

  const mcp = (build) => async (req, res) => {
    const server = build();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => {
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  };
  app.post('/ledger/mcp', mcp(buildLedgerServer));
  app.post('/cases/mcp', mcp(buildCaseServer));
  app.get(['/ledger/mcp', '/cases/mcp'], (req, res) => res.status(405).send('Use POST'));

  const guard = (fn) => (req, res) => {
    try {
      res.json(fn(req));
    } catch (e) {
      if (e instanceof C.CaseError) return res.status(400).json({ error: e.code, message: e.message });
      console.error(e);
      res.status(500).json({ error: 'internal_error' });
    }
  };

  app.get('/api/state', guard(() => C.dashboardState()));
  app.get('/api/case/:id', guard((req) => C.victimView(req.params.id)));
  app.post('/api/consent', guard((req) => C.setConsent(req.body.case_id, req.body.scope, req.body.value, 'victim')));
  app.post('/api/submit', guard((req) => {
    const s = C.addSubmission(req.body || {});
    return { submission_id: s.submission_id, message: 'Received. You will see your case on the status page once it is opened.' };
  }));
  app.get('/api/submission/:id/case', guard((req) => {
    const c = Object.values(db().cases).find((x) => x.submission_id === req.params.id);
    return { case_id: c ? c.case_id : null };
  }));

  app.use(express.static(path.resolve(here, '../public')));
  return app;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  createApp().listen(PORT, '127.0.0.1', () => {
    console.log(`Recovery Ring tool server running on http://localhost:${PORT}`);
    console.log(`  Ledger MCP:  http://localhost:${PORT}/ledger/mcp`);
    console.log(`  Case MCP:    http://localhost:${PORT}/cases/mcp`);
    console.log(`  Dashboard:   http://localhost:${PORT}/dashboard.html`);
    console.log(`  Victim form: http://localhost:${PORT}/submit.html`);
    console.log('All data is synthetic.');
  });
}
