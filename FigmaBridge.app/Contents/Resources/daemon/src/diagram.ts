// Mermaid flowchart subset -> positioned nodes/edges. Pure functions (no Figma): parsed and laid out in the daemon,
// drawn by the plugin. Supported: `graph|flowchart TD|TB|BT|LR|RL`, nodes A, A[text], A(text), A((text)), A{text}, A["quoted"],
// edges -->, ---, ==>, -.->, with labels via -->|text| or -- text -->, chains (A --> B --> C), `;` separators, `%%` comments.
// Not supported (reported as warnings or errors): subgraphs, styles, classDefs, sequence/class/state/ER/gantt diagrams.

export type Shape = 'rect' | 'round' | 'circle' | 'diamond';
export interface DNode { id: string; label: string; shape: Shape }
export interface DEdge { from: string; to: string; label?: string; arrow: boolean }
export interface Parsed { direction: 'TD' | 'BT' | 'LR' | 'RL'; nodes: DNode[]; edges: DEdge[]; warnings: string[] }

export function parseMermaid(src: string): Parsed {
  const warnings: string[] = [];
  const lines = src.replace(/\r/g, '').split('\n').flatMap((l) => l.split(';')).map((l) => l.replace(/%%.*$/, '').trim()).filter(Boolean);
  if (!lines.length) throw new Error('DIAGRAM_EMPTY: no Mermaid text given');
  const head = lines[0].match(/^(graph|flowchart)\s*(TD|TB|BT|LR|RL)?\s*$/i);
  if (!head) throw new Error(`DIAGRAM_UNSUPPORTED: only "graph"/"flowchart" diagrams are supported (got "${lines[0].slice(0, 40)}"). Sequence, class, state, ER and gantt diagrams are not.`);
  const dirRaw = (head[2] || 'TD').toUpperCase();
  const direction = (dirRaw === 'TB' ? 'TD' : dirRaw) as Parsed['direction'];

  const nodes = new Map<string, DNode>();
  const edges: DEdge[] = [];
  const touch = (id: string, label?: string, shape?: Shape) => {
    const n = nodes.get(id);
    if (!n) nodes.set(id, { id, label: label ?? id, shape: shape ?? 'rect' });
    else { if (label !== undefined) n.label = label; if (shape) n.shape = shape; }
  };

  for (const line of lines.slice(1)) {
    if (/^(subgraph|end|style|classDef|class|linkStyle|click|direction)\b/i.test(line)) { warnings.push(`ignored: ${line.slice(0, 50)}`); continue; }
    let i = 0;
    const ws = () => { while (i < line.length && /\s/.test(line[i])) i++; };
    const readNode = (): string | null => {
      ws();
      const m = line.slice(i).match(/^[A-Za-z0-9_À-￿]+/);
      if (!m) return null;
      const id = m[0]; i += id.length;
      const rest = line.slice(i);
      let label: string | undefined, shape: Shape | undefined, close = 0;
      const open = (o: string, c: string, sh: Shape) => {
        if (label !== undefined || !rest.startsWith(o)) return;
        const end = rest.indexOf(c, o.length);
        if (end < 0) throw new Error(`DIAGRAM_SYNTAX: unclosed "${o}" in "${line.slice(0, 60)}"`);
        label = rest.slice(o.length, end).trim().replace(/^"(.*)"$/, '$1'); shape = sh; close = end + c.length;
      };
      open('((', '))', 'circle'); open('([', '])', 'round'); open('[', ']', 'rect'); open('(', ')', 'round'); open('{', '}', 'diamond');
      i += close;
      touch(id, label, shape);
      return id;
    };
    const readArrow = (): { label?: string; arrow: boolean } | null => {
      ws();
      const s = line.slice(i);
      let m = s.match(/^--\s+([^>\-][^>]*?)\s*(-->|---)/);          // -- text -->
      if (m) { i += m[0].length; return { label: m[1].trim(), arrow: m[2] === '-->' }; }
      m = s.match(/^(-->|---|==>|-\.->|-\.-)(\|([^|]*)\|)?/);        // -->|text|
      if (m) { i += m[0].length; return { label: m[3]?.trim() || undefined, arrow: m[1] !== '---' && m[1] !== '-.-' }; }
      return null;
    };
    let prev = readNode();
    if (prev === null) { warnings.push(`could not read: ${line.slice(0, 50)}`); continue; }
    while (i < line.length) {
      const a = readArrow();
      if (!a) { if (line.slice(i).trim()) warnings.push(`trailing text ignored: ${line.slice(i).trim().slice(0, 40)}`); break; }
      const next = readNode();
      if (next === null) { warnings.push(`edge without target in: ${line.slice(0, 50)}`); break; }
      edges.push({ from: prev, to: next, label: a.label, arrow: a.arrow });
      prev = next;
    }
  }
  if (!nodes.size) throw new Error('DIAGRAM_EMPTY: no nodes found');
  if (nodes.size > 80) throw new Error(`DIAGRAM_TOO_BIG: ${nodes.size} nodes (max 80)`);
  return { direction, nodes: [...nodes.values()], edges, warnings };
}

// ---------------- layout ----------------
export interface PNode extends DNode { x: number; y: number; w: number; h: number }
export interface PEdge extends DEdge { x1: number; y1: number; x2: number; y2: number; head: [number, number][] | null; lx: number; ly: number }
export interface Layout { direction: Parsed['direction']; nodes: PNode[]; edges: PEdge[]; width: number; height: number; warnings: string[] }

const GAP_LAYER = 90, GAP_NODE = 44;

function sizeOf(n: DNode): { w: number; h: number } {
  const textW = Math.min(240, Math.max(...n.label.split('\n').map((l) => l.length)) * 7.6);
  if (n.shape === 'circle') { const d = Math.max(72, textW + 28); return { w: d, h: d }; }
  if (n.shape === 'diamond') return { w: Math.max(120, textW + 70), h: 84 };
  return { w: Math.max(104, textW + 40), h: 52 };
}

/** Where the segment from the centre of `n` towards (tx,ty) leaves the node's outline. */
function border(n: PNode, tx: number, ty: number): [number, number] {
  const cx = n.x + n.w / 2, cy = n.y + n.h / 2;
  const dx = tx - cx, dy = ty - cy;
  if (dx === 0 && dy === 0) return [cx, cy];
  let t: number;
  if (n.shape === 'circle') t = (n.w / 2) / Math.hypot(dx, dy);
  else if (n.shape === 'diamond') t = 1 / (Math.abs(dx) / (n.w / 2) + Math.abs(dy) / (n.h / 2));
  else t = Math.min(dx !== 0 ? (n.w / 2) / Math.abs(dx) : Infinity, dy !== 0 ? (n.h / 2) / Math.abs(dy) : Infinity);
  return [cx + dx * t, cy + dy * t];
}

export function layoutDiagram(p: Parsed): Layout {
  const ids = p.nodes.map((n) => n.id);
  const out = new Map<string, string[]>(ids.map((i) => [i, []]));
  for (const e of p.edges) if (e.from !== e.to) out.get(e.from)!.push(e.to);

  // Drop back edges (DFS) so cycles do not break layering, then longest-path ranks.
  const state = new Map<string, 0 | 1 | 2>(), back = new Set<string>();
  const dfs = (u: string) => {
    state.set(u, 1);
    for (const v of out.get(u)!) {
      if (state.get(v) === 1) back.add(u + '>' + v);
      else if (!state.get(v)) dfs(v);
    }
    state.set(u, 2);
  };
  for (const id of ids) if (!state.get(id)) dfs(id);
  const rank = new Map<string, number>(ids.map((i) => [i, 0]));
  const order: string[] = [];
  const seen = new Set<string>();
  const topo = (u: string) => { if (seen.has(u)) return; seen.add(u); for (const v of out.get(u)!) if (!back.has(u + '>' + v)) topo(v); order.push(u); };
  for (const id of ids) topo(id);
  for (const u of order.reverse()) for (const v of out.get(u)!) if (!back.has(u + '>' + v)) rank.set(v, Math.max(rank.get(v)!, rank.get(u)! + 1));

  const layers: DNode[][] = [];
  for (const n of p.nodes) { const r = rank.get(n.id)!; (layers[r] ||= []).push(n); }
  const horizontal = p.direction === 'LR' || p.direction === 'RL';

  const placed = new Map<string, PNode>();
  const sized = (n: DNode) => ({ ...n, ...sizeOf(n), x: 0, y: 0 }) as PNode;
  // main axis size per layer, cross axis extent per layer
  const main = layers.map((l) => Math.max(...l.map((n) => { const s = sizeOf(n); return horizontal ? s.w : s.h; })));
  const cross = layers.map((l) => l.reduce((a, n) => { const s = sizeOf(n); return a + (horizontal ? s.h : s.w); }, 0) + GAP_NODE * (l.length - 1));
  const maxCross = Math.max(...cross);
  let pos = 0;
  layers.forEach((l, li) => {
    let c = (maxCross - cross[li]) / 2;
    for (const n of l) {
      const pn = sized(n);
      const mainSize = horizontal ? pn.w : pn.h, crossSize = horizontal ? pn.h : pn.w;
      const m = pos + (main[li] - mainSize) / 2;
      if (horizontal) { pn.x = m; pn.y = c; } else { pn.x = c; pn.y = m; }
      c += crossSize + GAP_NODE;
      placed.set(n.id, pn);
    }
    pos += main[li] + GAP_LAYER;
  });
  const totalMain = pos - GAP_LAYER;
  let width = horizontal ? totalMain : maxCross, height = horizontal ? maxCross : totalMain;
  if (p.direction === 'BT') for (const n of placed.values()) n.y = height - n.y - n.h;
  if (p.direction === 'RL') for (const n of placed.values()) n.x = width - n.x - n.w;

  const have = new Set(p.edges.map((e) => e.from + '>' + e.to));
  const hasReverse = new Set(p.edges.filter((e) => e.from !== e.to && have.has(e.to + '>' + e.from)).map((e) => e.from + '>' + e.to));
  const pedges: PEdge[] = p.edges.filter((e) => placed.has(e.from) && placed.has(e.to)).map((e) => {
    const a = placed.get(e.from)!, b = placed.get(e.to)!;
    let [x1, y1] = border(a, b.x + b.w / 2, b.y + b.h / 2);
    let [x2, y2] = border(b, a.x + a.w / 2, a.y + a.h / 2);
    if (e.from === e.to) { x1 = a.x + a.w; y1 = a.y + a.h / 2 - 8; x2 = a.x + a.w; y2 = a.y + a.h / 2 + 8; }
    let lox = 0, loy = 0;
    if (e.from === e.to) { /* loop: no label offset */ }
    else if (hasReverse.has(e.from + '>' + e.to)) {
      // A->B and B->A would draw on the same line: push each to its own side (opposite directions flip the perpendicular)
      const len0 = Math.hypot(x2 - x1, y2 - y1) || 1, px = -(y2 - y1) / len0 * 8, py = (x2 - x1) / len0 * 8;
      x1 += px; y1 += py; x2 += px; y2 += py;
      lox = px * 1.6; loy = py * 1.6;   // label sits on the outer side of its own arrow
    }
    let head: [number, number][] | null = null;
    if (e.arrow) {
      const len = Math.hypot(x2 - x1, y2 - y1) || 1, ux = (x2 - x1) / len, uy = (y2 - y1) / len, L = 12, ang = 0.45;
      const rot = (s: number): [number, number] => [x2 - L * (ux * Math.cos(s * ang) - uy * Math.sin(s * ang)), y2 - L * (ux * Math.sin(s * ang) + uy * Math.cos(s * ang))];
      head = [rot(1), rot(-1)];
    }
    return { ...e, x1, y1, x2, y2, head, lx: (x1 + x2) / 2 + lox, ly: (y1 + y2) / 2 + loy };
  });
  return { direction: p.direction, nodes: [...placed.values()], edges: pedges, width: Math.ceil(width), height: Math.ceil(height), warnings: p.warnings };
}
