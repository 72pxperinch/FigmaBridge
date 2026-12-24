// Drives bridge/shim/shim.mjs through the official MCP stdio client.
// Usage: node test/shim-e2e.ts            (warm: app already running)
//        node test/shim-e2e.ts --cold     (quits the app first; the shim must relaunch it)
import { execSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const shim = new URL('../../shim/shim.mjs', import.meta.url).pathname.replace(/%20/g, ' ');
let failures = 0;
const check = (name: string, ok: boolean, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); if (!ok) failures++; };
const up = async () => { try { return (await fetch('http://127.0.0.1:47615/health', { signal: AbortSignal.timeout(1000) })).ok; } catch { return false; } };

if (process.argv.includes('--cold')) {
  try { execSync('pkill -f "FigmaBridge.app/Contents/MacOS/FigmaBridge"'); } catch {}
  await new Promise((r) => setTimeout(r, 2500));
  check('cold start: daemon is down before the shim runs', !(await up()));
}

const client = new Client({ name: 'shim-e2e', version: '0' });
const t0 = Date.now();
await client.connect(new StdioClientTransport({ command: process.execPath, args: [shim] }));
const initMs = Date.now() - t0;
check('initialize answered by the shim immediately', initMs < 2000, `${initMs} ms`);

const t1 = Date.now();
const tools = (await client.listTools()).tools.map((t) => t.name);
check('tools/list returns the bridge tools', tools.includes('use_figma') && tools.length >= 13, `${tools.length} tools in ${Date.now() - t1} ms`);

const st: any = await client.callTool({ name: 'bridge_status', arguments: {} });
const text = st.content?.[0]?.text ?? '';
check('tools/call proxied to the daemon', !st.isError && /"version"/.test(text));
// The plugin may take a few seconds to reconnect after a cold start.
let connected = /"pluginConnected": true/.test(text);
for (let i = 0; i < 20 && !connected; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  const s: any = await client.callTool({ name: 'bridge_status', arguments: {} });
  connected = /"pluginConnected": true/.test(s.content?.[0]?.text ?? '');
}
check('Figma plugin connected through the shim', connected);
if (connected) { const sel: any = await client.callTool({ name: 'get_selection', arguments: {} }); check('a Figma call works end to end via the shim', !sel.isError); }
check('daemon is up after the shim ran', await up());

await client.close();
console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
