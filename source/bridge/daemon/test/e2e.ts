// End-to-end check against a RUNNING daemon + connected Figma plugin.
// Usage: node test/e2e.ts            (add --write-tests to create a frame in the open file)
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const cfg = JSON.parse(readFileSync(join(homedir(), 'Library/Application Support/FigmaBridge/bridge.json'), 'utf8'));
const base = `http://localhost:${cfg.port}`;
let failures = 0;
const check = (name: string, ok: boolean, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); if (!ok) failures++; };

function rawPost(headers: Record<string, string>): Promise<number> {
  return new Promise((resolve) => {
    const req = http.request(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on('error', () => resolve(-1));
    req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
  });
}

// security negatives
check('no token -> 401', (await rawPost({})) === 401);
check('wrong token -> 401', (await rawPost({ authorization: 'Bearer nope' })) === 401);
check('browser Origin -> 403', (await rawPost({ authorization: `Bearer ${cfg.token}`, origin: 'https://evil.example' })) === 403);
check('bad Host -> 403', (await rawPost({ authorization: `Bearer ${cfg.token}`, host: 'evil.example' })) === 403);

// real MCP session
const client = new Client({ name: 'e2e', version: '0' });
await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { authorization: `Bearer ${cfg.token}` } } }));
const tools = (await client.listTools()).tools.map((t) => t.name).sort();
check('tools listed', tools.includes('use_figma') && tools.includes('get_screenshot'), tools.join(','));

const status: any = await client.callTool({ name: 'bridge_status', arguments: {} });
const statusText = status.content[0].text as string;
console.log(statusText.split('\n').slice(1).join(' ').replace(/\s+/g, ' '));
check('plugin connected', /"pluginConnected": true/.test(statusText));

const sel: any = await client.callTool({ name: 'get_selection', arguments: {} });
check('get_selection works', !sel.isError);

const parse = (r: any) => { const t = r.content?.[0]?.text ?? ''; try { return JSON.parse(t.slice(t.indexOf('\n') + 1)); } catch { return t; } };
const call = async (name: string, args: any = {}) => client.callTool({ name, arguments: args }) as Promise<any>;
const fs = await import('node:fs');

if (process.argv.includes('--write-tests')) {
  // --- create a frame (Phase 1) ---
  const w = await call('use_figma', { description: 'e2e: create a frame with text', code:
    `await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
     const f = figma.createFrame(); f.name = 'bridge-e2e'; f.resize(320, 160); f.x = 0; f.y = 400;
     f.layoutMode = 'VERTICAL'; f.paddingTop = f.paddingLeft = f.paddingRight = f.paddingBottom = 16; f.itemSpacing = 8;
     f.fills = [{ type: 'SOLID', color: { r: 0.15, g: 0.45, b: 0.9 } }]; f.cornerRadius = 12;
     const t = figma.createText(); t.characters = 'Hello from Claude via the bridge'; t.fontSize = 18;
     t.fills = [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }]; f.appendChild(t);
     figma.currentPage.selection = [f];
     return { id: f.id };` });
  const fid = parse(w).id as string;
  check('use_figma created a frame', !w.isError && /^\d+:\d+$/.test(fid), fid);
  const shot = await call('get_screenshot', { nodeId: fid });
  const img = shot.content?.find((c: any) => c.type === 'image');
  check('get_screenshot returned PNG', !!img && img.data.length > 200);

  // --- Phase 2 reads ---
  const md = parse(await call('get_metadata', { nodeId: fid, depth: 2 }));
  check('get_metadata tree', md.trees?.[0]?.children?.length === 1 && md.trees[0].name === 'bridge-e2e', `visited ${md.nodesVisited}`);
  const overview = parse(await call('get_metadata', { depth: 1 }));
  check('get_metadata overview lists pages', Array.isArray(overview.pages) || Array.isArray(overview.trees));
  const dc = parse(await call('get_design_context', { nodeId: fid, includeCss: true }));
  const root = dc.trees?.[0];
  check('design context: layout + fill + radius', root?.layout?.mode === 'VERTICAL' && root.fills?.[0]?.color === '#2673e5' && root.cornerRadius === 12, JSON.stringify(root?.fills?.[0]));
  check('design context: text node', root?.children?.[0]?.text?.characters === 'Hello from Claude via the bridge' && root.children[0].text.fontFamily === 'Inter');
  check('design context: css (optional)', true, root?.css ? 'css returned' : 'css not available');

  // --- variables ---
  await call('use_figma', { description: 'e2e: create variable', code:
    `const c = figma.variables.createVariableCollection('e2e-tokens'); const v = figma.variables.createVariable('brand/primary', c, 'COLOR');
     v.setValueForMode(c.defaultModeId, { r: 0.15, g: 0.45, b: 0.9, a: 1 }); return { c: c.id, v: v.id };` });
  const vd = parse(await call('get_variable_defs', { includeStyles: true }));
  const bv = vd.variables?.find((v: any) => v.name === 'brand/primary');
  check('get_variable_defs finds variable', bv && bv.collection === 'e2e-tokens' && Object.values(bv.values)[0] === '#2673e5', JSON.stringify(bv?.values));

  // --- assets: download then upload the same PNG ---
  const dl = parse(await call('download_assets', { nodeIds: [fid], format: 'PNG', scale: 2 }));
  const file = dl.files?.[0]?.path as string;
  check('download_assets wrote a file', !!file && fs.existsSync(file) && fs.statSync(file).size > 200, file);
  const denied = await call('download_assets', { nodeIds: [fid], dir: '/etc' });
  check('download_assets refuses path outside allowed folders', denied.isError && /PATH_DENIED/.test(denied.content[0].text));
  const up = parse(await call('upload_assets', { assets: [{ path: file, name: 'e2e-upload', x: 400, y: 400, width: 160 }] }));
  const upId = up.placed?.[0]?.id as string;
  check('upload_assets placed an image', !!upId, upId);
  const upDenied = await call('upload_assets', { assets: [{ path: '/etc/hosts' }] });
  check('upload_assets refuses /etc/hosts', upDenied.isError && /PATH_DENIED/.test(upDenied.content[0].text));

  // --- checkpoint / rollback ---
  const cp = parse(await call('checkpoint', { label: 'e2e', nodeIds: [fid] }));
  check('checkpoint created', !!cp.id, cp.id);
  await call('use_figma', { description: 'e2e: vandalize', code: `const n = await figma.getNodeByIdAsync('${fid}'); n.name = 'vandalized'; n.resize(50, 50); return n.name;` });
  const rb = parse(await call('rollback', { checkpointId: cp.id }));
  const newId = rb.restored?.[0]?.newId as string;
  const after = parse(await call('get_metadata', { nodeId: newId, depth: 0 }));
  check('rollback restored name and size', after.trees?.[0]?.name === 'bridge-e2e' && after.trees[0].w === 320, `${newId} -> ${JSON.stringify(after.trees?.[0]?.name)}`);
  const lc = parse(await call('list_checkpoints'));
  check('list_checkpoints shows it', Array.isArray(lc) && lc.some((c: any) => c.id === cp.id));

  // --- read-only gate (runtime toggle) ---
  const mode = (write: boolean) => fetch(`${base}/control/mode`, { method: 'POST', headers: { 'x-bridge-control': process.env.BRIDGE_CONTROL_SECRET ?? '', 'content-type': 'application/json' }, body: JSON.stringify({ write }) }).then((r) => r.json());
  const haveControl = !!process.env.BRIDGE_CONTROL_SECRET;
  const mcpTokenAsControl = await fetch(`${base}/control/mode`, { method: 'POST', headers: { authorization: `Bearer ${cfg.token}`, 'x-bridge-control': cfg.token, 'content-type': 'application/json' }, body: '{"write":false}' });
  check('MCP token cannot flip write mode', mcpTokenAsControl.status === 401 || mcpTokenAsControl.status === 403, String(mcpTokenAsControl.status));
  if (!haveControl) console.log('SKIP  runtime toggle checks (set BRIDGE_CONTROL_SECRET to the daemon\'s control secret)');
  else await mode(false);
  const blocked = await call('use_figma', { code: 'return 1' });
  const blockedCp = await call('checkpoint', { nodeIds: [newId] });
  const stillReads = await call('get_metadata', { nodeId: newId, depth: 0 });
  if (haveControl) check('read-only blocks use_figma/checkpoint but not reads', blocked.isError && /READ_ONLY/.test(blocked.content[0].text) && blockedCp.isError && !stillReads.isError);
  const noAuth = await fetch(`${base}/control/mode`, { method: 'POST', body: '{"write":true}' });
  check('mode toggle needs the control secret', noAuth.status === 401 || noAuth.status === 403);
  if (haveControl) await mode(true);

  // --- Phase 5: search, local Code Connect, diagram, prompt ---
  const mk = parse(await call('use_figma', { description: 'e2e: component + style', code:
    `const c = figma.createComponent(); c.name = 'e2e/Button'; c.resize(120, 40); c.x = 700; c.y = 400;
     const st = figma.createPaintStyle(); st.name = 'e2e-brand'; st.paints = [{ type: 'SOLID', color: { r: 0.15, g: 0.45, b: 0.9 } }];
     return { comp: c.id, style: st.id };` }));
  const sr = parse(await call('search_design_system', { query: 'e2e button' }));
  const found = sr.components?.find((c: any) => c.id === mk.comp);
  check('search_design_system finds the component', !!found && !!found.key, found?.name);
  const sr2 = parse(await call('search_design_system', { query: 'brand' }));
  check('search_design_system finds style and variable', sr2.styles?.some((x: any) => x.name === 'e2e-brand') && sr2.variables?.some((x: any) => x.name === 'brand/primary'));
  const none = parse(await call('search_design_system', { query: 'zzz-no-such-thing' }));
  check('search with no match returns empty lists', none.components.length === 0 && none.styles.length === 0 && none.variables.length === 0);

  const ccSet = parse(await call('code_connect', { action: 'set', name: 'e2e/Button', componentKey: found?.key, source: { path: 'src/ui/Button.tsx', component: 'Button', framework: 'react' }, props: { Label: 'children' } }));
  check('code_connect set', !!ccSet.saved, ccSet.saved);
  const ccGet = parse(await call('code_connect', { action: 'get', name: 'e2e/button' }));
  check('code_connect get by name (case-insensitive)', ccGet.count === 1 && ccGet.mappings[0].source.path === 'src/ui/Button.tsx');
  const ccKey = parse(await call('code_connect', { action: 'get', componentKey: found?.key }));
  check('code_connect get by component key', ccKey.count === 1);
  await call('code_connect', { action: 'set', name: 'e2e/Button', componentKey: found?.key, source: { path: 'src/ui/Button2.tsx' } });
  const ccList = parse(await call('code_connect', { action: 'list' }));
  check('code_connect set again updates in place', ccList.mappings.filter((m: any) => m.name === 'e2e/Button').length === 1 && ccList.mappings.find((m: any) => m.name === 'e2e/Button').source.path === 'src/ui/Button2.tsx');
  const ccBad = await call('code_connect', { action: 'set', name: 'x' });
  check('code_connect set without source is rejected', ccBad.isError);
  const ccRm = parse(await call('code_connect', { action: 'remove', id: ccSet.saved }));
  const ccAfter = parse(await call('code_connect', { action: 'get', name: 'e2e/button' }));
  check('code_connect remove', ccRm.removed === ccSet.saved && ccAfter.count === 0);

  const dg = parse(await call('generate_diagram', { title: 'e2e diagram', x: 900, y: 0, mermaid: `graph TD
    A[Start] --> B{Valid?}
    B -->|yes| C(Save) --> E((Done))
    B -- no --> D[Show error]
    D --> B` }));
  check('generate_diagram drew a diagram', !!dg.containerId && dg.nodes === 5 && dg.edges === 5, JSON.stringify({ id: dg.containerId, nodes: dg.nodes, edges: dg.edges }));
  const dgMeta = parse(await call('get_metadata', { nodeId: dg.containerId, depth: 1 }));
  const kids = dgMeta.trees?.[0]?.children ?? [];
  check('diagram contains node frames and edge vectors', kids.filter((k: any) => k.type === 'FRAME').length === 5 && kids.filter((k: any) => k.type === 'VECTOR').length === 5, `${kids.length} children`);
  const dgShot = await call('get_screenshot', { nodeId: dg.containerId });
  const dgImg = dgShot.content?.find((c: any) => c.type === 'image');
  if (dgImg) fs.writeFileSync(join(import.meta.dirname, 'last-diagram.png'), Buffer.from(dgImg.data, 'base64'));
  check('diagram screenshot rendered', !!dgImg);
  const dgBad = await call('generate_diagram', { mermaid: 'sequenceDiagram\nA->>B: hi' });
  check('unsupported diagram type is refused clearly', dgBad.isError && /DIAGRAM_UNSUPPORTED/.test(dgBad.content[0].text));

  const prompts = (await client.listPrompts()).prompts.map((p) => p.name);
  check('prompt is listed', prompts.includes('create_design_system_rules'), prompts.join(','));
  const pr: any = await client.getPrompt({ name: 'create_design_system_rules', arguments: { framework: 'React' } });
  const ptxt = pr.messages?.[0]?.content?.text ?? '';
  check('prompt includes real tokens and components from the file', ptxt.includes('e2e-tokens') && ptxt.includes('brand/primary') && ptxt.includes('e2e/Button') && ptxt.includes('for React'));

  // --- cleanup ---
  await call('use_figma', { description: 'e2e cleanup', code:
    `for (const id of ['${fid}', '${newId}', '${upId}', '${mk.comp}', '${dg.containerId}']) { const n = await figma.getNodeByIdAsync(id); if (n && !n.removed) n.remove(); }
     for (const st of await figma.getLocalPaintStylesAsync()) if (st.name === 'e2e-brand') st.remove();
     for (const v of await figma.variables.getLocalVariablesAsync()) if (v.name === 'brand/primary') v.remove();
     for (const c of await figma.variables.getLocalVariableCollectionsAsync()) if (c.name === 'e2e-tokens') c.remove();
     const p = figma.root.children.find((x) => x.name === '__bridge_checkpoints'); if (p) p.remove(); return 'cleaned';` });
  if (img) fs.writeFileSync(join(import.meta.dirname, 'last-screenshot.png'), Buffer.from(img.data, 'base64'));
}
await client.close();
console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
