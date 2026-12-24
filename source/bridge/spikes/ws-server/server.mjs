// Phase 0 spike server: answers "can a Figma plugin reach ws://127.0.0.1?" and records
// what the plugin iframe actually sends (Origin, Host, UA). Not the real daemon.
import http from 'node:http';
import { appendFileSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.PORT || 47615);
const HOST = '127.0.0.1';
const LOG_DIR = fileURLToPath(new URL('./logs/', import.meta.url)); // not .pathname: it keeps %20 for spaces
mkdirSync(LOG_DIR, { recursive: true });
const LOG = LOG_DIR + 'spike.jsonl';
const TOKEN = process.env.TOKEN || randomBytes(16).toString('hex');

function log(kind, data = {}) {
  const rec = { t: new Date().toISOString(), kind, ...data };
  console.log(`[${rec.t}] ${kind}`, JSON.stringify(data));
  appendFileSync(LOG, JSON.stringify(rec) + '\n');
}

const server = http.createServer((req, res) => {
  log('http', { method: req.method, url: req.url, host: req.headers.host, origin: req.headers.origin ?? null });
  // Spike-only command endpoint (stdin was unreliable under npm/terminal): curl -s 'http://127.0.0.1:47615/cmd?name=undo-test'
  if (req.url.startsWith('/cmd')) {
    const u = new URL(req.url, 'http://x');
    const name = u.searchParams.get('name');
    const n = Number(u.searchParams.get('n')) || undefined;
    const ws = [...wss.clients][0];
    res.writeHead(200, { 'content-type': 'application/json' });
    if (!ws || !name) return res.end(JSON.stringify({ error: 'no plugin connected or no name' }));
    return call(ws, name, { n }).then((r) => {
      log('rpc-result', { cmd: name, r: JSON.stringify(r).slice(0, 300) });
      res.end(JSON.stringify({ ok: r.ok, error: r.error, bytes: JSON.stringify(r).length, result: JSON.stringify(r.result ?? null).slice(0, 300) }));
    });
  }
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, clients: wss.clients.size }));
  }
  res.writeHead(404).end();
});

// verifyClient only RECORDS in the spike; it never rejects. The real daemon will enforce.
const wss = new WebSocketServer({ server, path: '/plugin' });
let nextId = 1;
const pending = new Map();

wss.on('connection', (ws, req) => {
  const id = nextId++;
  const h = req.headers;
  const url = new URL(req.url, `http://${h.host}`);
  log('ws-connect', {
    id,
    // The key spike output: is Origin "null", absent, or something else?
    originHeaderPresent: 'origin' in h,
    origin: h.origin ?? null,
    host: h.host,
    userAgent: h['user-agent'] ?? null,
    remote: req.socket.remoteAddress,
    tokenOk: url.searchParams.get('token') === TOKEN,
    allHeaders: h,
  });
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return log('ws-bad-json', { id }); }
    log('ws-msg', { id, type: msg.type, bytes: raw.length });
    if (msg.type === 'hello') {
      ws.send(JSON.stringify({ type: 'welcome', id, serverTime: Date.now() }));
      // Round-trip test: ask the plugin to report on the open file.
      call(ws, 'ping', {}).then((r) => log('rpc-ping-result', { id, r }));
    } else if (msg.type === 'result' && pending.has(msg.callId)) {
      pending.get(msg.callId)(msg);
      pending.delete(msg.callId);
    } else if (msg.type === 'heartbeat') {
      // keep-alive spike: lets us see gaps in the log if the plugin is throttled
    }
  });
  ws.on('close', (code) => log('ws-close', { id, code }));
  ws.on('error', (e) => log('ws-error', { id, message: String(e) }));
});

function call(ws, cmd, args) {
  const callId = `c${Date.now()}${Math.floor(Math.random() * 1e3)}`;
  return new Promise((resolve) => {
    pending.set(callId, resolve);
    ws.send(JSON.stringify({ type: 'call', callId, cmd, args }));
    setTimeout(() => { if (pending.delete(callId)) resolve({ error: 'timeout' }); }, 10_000);
  });
}

// Interactive: type a command name in this terminal to drive connected plugins.
//   ping | undo-test | big <n> | selection
process.stdin.setEncoding('utf8');
process.stdin.on('data', async (line) => {
  const [cmd, arg] = line.trim().split(/\s+/);
  if (!cmd) return;
  for (const ws of wss.clients) {
    const r = await call(ws, cmd, { n: Number(arg) || undefined });
    log('rpc-result', { cmd, r: JSON.stringify(r).slice(0, 500) });
  }
});

server.listen(PORT, HOST, () => {
  log('listening', { host: HOST, port: PORT, token: TOKEN });
  console.log(`\nSpike server ready: ws://${HOST}:${PORT}/plugin?token=${TOKEN}`);
  console.log('Commands: ping | undo-test | big <n> | selection\n');
});
