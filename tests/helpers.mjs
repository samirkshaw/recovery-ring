import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

export function useTempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-test-'));
  process.env.STORE_PATH = path.join(dir, 'store.json');
  return dir;
}

export async function startApp() {
  const { createApp } = await import('../src/server.mjs');
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

let rpcId = 1;
// Calls an MCP endpoint the same way TrueForge does, and returns the parsed result.
export async function rpc(base, endpoint, method, params = {}) {
  const res = await fetch(`${base}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params }),
  });
  const text = await res.text();
  const line = text.split('\n').find((l) => l.startsWith('data:'));
  const msg = JSON.parse(line ? line.slice(5) : text);
  if (msg.error) throw new Error(`${method}: ${JSON.stringify(msg.error)}`);
  return msg.result;
}

export async function tool(base, endpoint, name, args = {}) {
  const r = await rpc(base, endpoint, 'tools/call', { name, arguments: args });
  const text = r.content?.[0]?.text ?? '';
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { isError: !!r.isError, json };
}
