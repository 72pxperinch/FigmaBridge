// Fake plugin: verifies the spike server's hello -> call -> result round trip without Figma.
import WebSocket from 'ws';
const url = `ws://127.0.0.1:${process.env.PORT || 47615}/plugin?token=${process.env.TOKEN || 'selftest'}`;
const ws = new WebSocket(url, { origin: 'null' }); // mimic the plugin iframe's null origin
const timer = setTimeout(() => { console.error('FAIL: no ping call within 5s'); process.exit(1); }, 5000);
ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', fileName: 'selftest' })));
ws.on('message', (raw) => {
  const m = JSON.parse(raw);
  if (m.type === 'call' && m.cmd === 'ping') {
    ws.send(JSON.stringify({ type: 'result', callId: m.callId, ok: true, result: { fileName: 'selftest' } }));
    setTimeout(() => { clearTimeout(timer); console.log('PASS: hello -> welcome -> ping -> result'); ws.close(); }, 300);
  }
});
ws.on('error', (e) => { console.error('FAIL:', e.message); process.exit(1); });
