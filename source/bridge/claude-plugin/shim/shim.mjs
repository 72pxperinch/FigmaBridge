#!/usr/bin/env node
// Figma Bridge stdio shim. Lets stdio-only MCP clients (Claude Desktop, Codex, Gemini CLI, Cursor, ...) use the bridge:
//   - reads port + token from ~/Library/Application Support/FigmaBridge/bridge.json (no secret lives in client configs)
//   - launches the Figma Bridge app if the daemon is not up
//   - answers `initialize` / `ping` itself instantly (clients have short startup timeouts) and serves a cached tools/list
//     while the app is still starting; real tool calls wait for the daemon
// Zero dependencies. Newline-delimited JSON-RPC on stdin/stdout; logs go to stderr.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';

const SHIM_VERSION = '0.4.1';
const STATE = join(homedir(), 'Library', 'Application Support', 'FigmaBridge');
const CONFIG = join(STATE, 'bridge.json');
const TOOLS_CACHE = join(STATE, 'tools-cache.json');
const APP_CANDIDATES = [join(homedir(), 'Applications', 'FigmaBridge.app'), '/Applications/FigmaBridge.app'];
const log = (...a) => process.stderr.write('[figma-bridge-shim] ' + a.join(' ') + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readConfig() {
  try { const c = JSON.parse(readFileSync(CONFIG, 'utf8')); return c.token && c.port ? c : null; } catch { return null; }
}
async function healthy(cfg) {
  if (!cfg) return false;
  try { const r = await fetch(`http://localhost:${cfg.port}/health`, { signal: AbortSignal.timeout(1500) }); return r.ok; } catch { return false; }
}
let launched = false;
function launchApp() {
  if (launched) return; launched = true;
  const app = APP_CANDIDATES.find((p) => existsSync(p));
  if (!app) { log('Figma Bridge app not found in ~/Applications or /Applications'); return; }
  log('launching', app);
  spawnSync('open', ['-g', app]);   // -g: do not steal focus
}
/** Wait until the daemon answers /health, launching the app once if needed. Returns fresh config or null. */
async function ensureDaemon(maxMs) {
  const end = Date.now() + maxMs;
  let cfg = readConfig();
  if (await healthy(cfg)) return cfg;
  launchApp();
  while (Date.now() < end) {
    await sleep(400);
    cfg = readConfig();           // the token/port may only appear once the daemon has started
    if (await healthy(cfg)) return cfg;
  }
  return null;
}

async function forward(cfg, msg) {
  const res = await fetch(`http://localhost:${cfg.port}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${cfg.token}` },
    body: JSON.stringify(msg),
    signal: AbortSignal.timeout(130_000),
  });
  if (res.status === 202 || res.status === 204) return [];
  const text = await res.text();
  if (!res.ok) throw new Error(`daemon HTTP ${res.status}: ${text.slice(0, 200)}`);
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('text/event-stream')) {
    return text.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5).trim()));
  }
  const parsed = JSON.parse(text);
  return Array.isArray(parsed) ? parsed : [parsed];
}

const out = (m) => process.stdout.write(JSON.stringify(m) + '\n');
const rpcError = (id, message) => ({ jsonrpc: '2.0', id, error: { code: -32000, message } });
const OFFLINE = 'Figma Bridge is not running and could not be started. Open the Figma Bridge app (menu bar), then retry.';

async function handle(msg) {
  const { id, method } = msg;
  const isRequest = id !== undefined && id !== null;

  // Answered locally so slow app start-up never trips a client's startup timeout.
  if (method === 'initialize') {
    return out({ jsonrpc: '2.0', id, result: {
      protocolVersion: msg.params?.protocolVersion ?? '2025-06-18',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'figma-bridge', version: SHIM_VERSION },
    } });
  }
  if (method === 'ping' && isRequest) return out({ jsonrpc: '2.0', id, result: {} });
  if (!isRequest) {                // notifications (e.g. notifications/initialized): nothing to relay for a stateless daemon
    return;
  }

  const patient = method === 'tools/call';
  const cfg = await ensureDaemon(method === 'tools/list' ? 6_000 : patient ? 25_000 : 8_000);
  if (!cfg) {
    if (method === 'tools/list' && existsSync(TOOLS_CACHE)) {
      try { return out({ jsonrpc: '2.0', id, result: JSON.parse(readFileSync(TOOLS_CACHE, 'utf8')) }); } catch { /* fall through */ }
    }
    return out(rpcError(id, OFFLINE));
  }
  try {
    for (const reply of await forward(cfg, msg)) {
      if (method === 'tools/list' && reply.result) {
        try { mkdirSync(STATE, { recursive: true }); writeFileSync(TOOLS_CACHE, JSON.stringify(reply.result)); } catch {}
      }
      out(reply);
    }
  } catch (e) {
    out(rpcError(id, `Figma Bridge request failed: ${e.message}`));
  }
}

const rl = createInterface({ input: process.stdin });
const inflight = new Set();
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg; try { msg = JSON.parse(line); } catch { return; }
  const p = handle(msg).catch((e) => log('error', e.message)).finally(() => inflight.delete(p));
  inflight.add(p);
});
rl.on('close', async () => { await Promise.allSettled([...inflight]); process.exit(0); });
