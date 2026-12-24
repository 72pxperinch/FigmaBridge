// Main thread: scene access, no network. Receives commands from the UI iframe (which holds the socket).
figma.showUI(__html__, { width: 300, height: 150, title: 'Figma Bridge', themeColors: true });

(async () => {
  // Spike 2/pairing: persist a token across launches so the user never pastes it twice.
  let token = await figma.clientStorage.getAsync('bridgeToken');
  figma.ui.postMessage({ type: 'init', token: token || null, fileName: figma.root.name, editorType: figma.editorType });
})();

// ---------- Phase 2 helpers ----------
const MIXED = () => figma.mixed;
const isMixed = (v) => v === figma.mixed;
const hex2 = (v) => Math.round(v * 255).toString(16).padStart(2, '0');
const toHex = (c, a) => '#' + hex2(c.r) + hex2(c.g) + hex2(c.b) + (a !== undefined && a < 1 ? hex2(a) : '');
const r2 = (n) => (typeof n === 'number' ? Math.round(n * 100) / 100 : n);

async function varName(id) {
  try { const v = await figma.variables.getVariableByIdAsync(id); return v ? v.name : id; } catch (e) { return id; }
}
async function boundNames(bv) {
  // node/paint boundVariables -> { field: "collection/var" | [names] }
  const out = {};
  if (!bv) return out;
  for (const k of Object.keys(bv)) {
    const b = bv[k];
    if (Array.isArray(b)) out[k] = await Promise.all(b.map((x) => varName(x.id)));
    else if (b && b.id) out[k] = await varName(b.id);
  }
  return out;
}
async function summarizePaint(p) {
  const base = { type: p.type };
  if (p.visible === false) base.visible = false;
  if (p.opacity !== undefined && p.opacity !== 1) base.opacity = r2(p.opacity);
  if (p.type === 'SOLID') {
    base.color = toHex(p.color);
    const bv = await boundNames(p.boundVariables);
    if (Object.keys(bv).length) base.bound = bv;
  } else if (p.type.indexOf('GRADIENT') === 0) {
    base.stops = p.gradientStops.map((s) => ({ pos: r2(s.position), color: toHex(s.color, s.color.a) }));
  } else if (p.type === 'IMAGE') {
    base.scaleMode = p.scaleMode;
    base.imageHash = p.imageHash;
  }
  return base;
}
async function summarizePaints(paints) {
  if (isMixed(paints)) return 'mixed';
  if (!paints || !paints.length) return undefined;
  return Promise.all(paints.map(summarizePaint));
}
function summarizeEffects(effects) {
  if (!effects || !effects.length) return undefined;
  return effects.map((e) => {
    const o = { type: e.type };
    if (e.visible === false) o.visible = false;
    if (e.radius !== undefined) o.radius = r2(e.radius);
    if (e.color) o.color = toHex(e.color, e.color.a);
    if (e.offset) o.offset = [r2(e.offset.x), r2(e.offset.y)];
    if (e.spread) o.spread = r2(e.spread);
    return o;
  });
}
const mx = (v) => (isMixed(v) ? 'mixed' : v);

// Bounded breadth-limited tree walk. `visit(node, depth)` returns the summary object (no children);
// the walker attaches `children`. budget.left counts remaining nodes; truncation is reported.
async function walk(node, depth, maxDepth, budget, visit) {
  budget.left--;
  const out = await visit(node, depth);
  if ('children' in node && node.children.length) {
    if (depth >= maxDepth) { out.childCount = node.children.length; return out; }
    out.children = [];
    for (const c of node.children) {
      if (budget.left <= 0) { out.truncated = true; break; }
      out.children.push(await walk(c, depth + 1, maxDepth, budget, visit));
    }
  }
  return out;
}
function geom(n) {
  const o = { id: n.id, name: n.name, type: n.type };
  if ('x' in n) { o.x = r2(n.x); o.y = r2(n.y); }
  if ('width' in n) { o.w = r2(n.width); o.h = r2(n.height); }
  if (n.visible === false) o.visible = false;
  return o;
}
async function resolveRoots(nodeId) {
  if (nodeId) {
    const n = await figma.getNodeByIdAsync(nodeId);
    if (!n) throw new Error('node not found: ' + nodeId);
    return [n];
  }
  const sel = figma.currentPage.selection;
  return sel.length ? sel.slice() : [figma.currentPage];
}

const handlers = {
  async ping() {
    return {
      fileName: figma.root.name,
      editorType: figma.editorType,
      page: figma.currentPage.name,
      selection: figma.currentPage.selection.length,
      // Spike 2: does this stay true as the user switches files/pages?
      now: Date.now(),
    };
  },
  async selection() {
    return figma.currentPage.selection.map((n) => ({ id: n.id, name: n.name, type: n.type }));
  },
  // Phase 1: run Plugin API code as the body of an async function with `figma` in scope.
  // One call = one undo step (commitUndo in finally). Result must be JSON-serializable.
  async use_figma({ code }) {
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const fn = new AsyncFunction('figma', code);
    try {
      const out = await fn(figma);
      return out === undefined ? null : JSON.parse(JSON.stringify(out));
    } finally {
      figma.commitUndo();
    }
  },
  async get_screenshot({ nodeId, scale }) {
    let node = null;
    if (nodeId) node = await figma.getNodeByIdAsync(nodeId);
    else node = figma.currentPage.selection[0] || figma.currentPage;
    if (!node) throw new Error('node not found: ' + nodeId);
    if (!('exportAsync' in node)) throw new Error('node cannot be exported: ' + node.type);
    const s = scale || 1;
    const bytes = await node.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value: s } });
    return {
      base64: figma.base64Encode(bytes),
      nodeId: node.id,
      name: node.name,
      width: 'width' in node ? node.width : null,
      height: 'height' in node ? node.height : null,
      scale: s,
    };
  },
  // ---- Phase 2 read tools ----
  async get_metadata({ nodeId, depth, maxNodes }) {
    const budget = { left: maxNodes || 1500 };
    const maxDepth = depth === undefined ? 3 : depth;
    if (!nodeId && figma.currentPage.selection.length === 0) {
      // No node given and nothing selected: overview of the file (pages + top-level frames of the current page).
      const budget2 = { left: budget.left };
      const page = await walk(figma.currentPage, 0, Math.min(maxDepth, 1), budget2, async (n) => geom(n));
      return { file: figma.root.name, editorType: figma.editorType, currentPage: figma.currentPage.id, pages: figma.root.children.map((p) => ({ id: p.id, name: p.name })), tree: page, nodesVisited: (maxNodes || 1500) - budget2.left };
    }
    const roots = await resolveRoots(nodeId);
    const trees = [];
    for (const r of roots) trees.push(await walk(r, 0, maxDepth, budget, async (n) => geom(n)));
    return { file: figma.root.name, trees, nodesVisited: (maxNodes || 1500) - budget.left };
  },

  async get_design_context({ nodeId, depth, maxNodes, includeCss }) {
    const budget = { left: maxNodes || 300 };
    const maxDepth = depth === undefined ? 4 : depth;
    const compCache = {};
    const visit = async (n, d) => {
      const o = geom(n);
      if ('layoutMode' in n && n.layoutMode !== 'NONE') {
        o.layout = {
          mode: n.layoutMode, gap: r2(n.itemSpacing),
          padding: [r2(n.paddingTop), r2(n.paddingRight), r2(n.paddingBottom), r2(n.paddingLeft)],
          primaryAlign: n.primaryAxisAlignItems, counterAlign: n.counterAxisAlignItems,
        };
        if (n.layoutWrap === 'WRAP') o.layout.wrap = true;
      }
      if ('layoutSizingHorizontal' in n) o.sizing = { h: n.layoutSizingHorizontal, v: n.layoutSizingVertical };
      if ('layoutPositioning' in n && n.layoutPositioning === 'ABSOLUTE') o.absolute = true;
      if ('fills' in n) { const f = await summarizePaints(n.fills); if (f) o.fills = f; }
      if ('strokes' in n) { const s = await summarizePaints(n.strokes); if (s) { o.strokes = s; o.strokeWeight = mx(n.strokeWeight); } }
      if ('effects' in n) { const e = summarizeEffects(n.effects); if (e) o.effects = e; }
      if ('cornerRadius' in n) {
        const cr = n.cornerRadius;
        if (isMixed(cr)) o.cornerRadius = [r2(n.topLeftRadius), r2(n.topRightRadius), r2(n.bottomRightRadius), r2(n.bottomLeftRadius)];
        else if (cr) o.cornerRadius = r2(cr);
      }
      if ('opacity' in n && n.opacity !== 1) o.opacity = r2(n.opacity);
      if ('clipsContent' in n && n.clipsContent && n.type === 'FRAME') o.clips = true;
      if (n.type === 'TEXT') {
        o.text = {
          characters: n.characters, fontFamily: isMixed(n.fontName) ? 'mixed' : n.fontName.family,
          fontStyle: isMixed(n.fontName) ? 'mixed' : n.fontName.style, fontSize: mx(n.fontSize),
          lineHeight: isMixed(n.lineHeight) ? 'mixed' : n.lineHeight, letterSpacing: isMixed(n.letterSpacing) ? 'mixed' : n.letterSpacing,
          align: n.textAlignHorizontal,
        };
      }
      if (n.type === 'INSTANCE') {
        const mc = await n.getMainComponentAsync();
        if (mc) { o.component = { id: mc.id, name: mc.name, key: mc.key, set: mc.parent && mc.parent.type === 'COMPONENT_SET' ? mc.parent.name : undefined }; }
        if (n.componentProperties) o.props = Object.keys(n.componentProperties).reduce((a, k) => { a[k] = n.componentProperties[k].value; return a; }, {});
      } else if (n.type === 'COMPONENT') { o.componentKey = n.key; }
      const bv = await boundNames(n.boundVariables);
      if (Object.keys(bv).length) o.bound = bv;
      if (includeCss && d === 0 && 'getCSSAsync' in n) { try { o.css = await n.getCSSAsync(); } catch (e) { /* optional */ } }
      return o;
    };
    const roots = await resolveRoots(nodeId);
    const trees = [];
    for (const r of roots) trees.push(await walk(r, 0, maxDepth, budget, visit));
    return { file: figma.root.name, trees, nodesVisited: (maxNodes || 300) - budget.left };
  },

  async get_variable_defs({ nodeId, includeStyles }) {
    const cols = await figma.variables.getLocalVariableCollectionsAsync();
    const vars = await figma.variables.getLocalVariablesAsync();
    const colName = {};
    const collections = cols.map((c) => { colName[c.id] = c.name; return { id: c.id, name: c.name, modes: c.modes.map((m) => ({ id: m.modeId, name: m.name })), defaultModeId: c.defaultModeId }; });
    const conv = async (v) => {
      if (v && typeof v === 'object' && v.type === 'VARIABLE_ALIAS') return { alias: await varName(v.id) };
      if (v && typeof v === 'object' && 'r' in v) return toHex(v, v.a);
      return v;
    };
    const variables = [];
    for (const v of vars.slice(0, 2000)) {
      const values = {};
      for (const m of Object.keys(v.valuesByMode)) values[m] = await conv(v.valuesByMode[m]);
      variables.push({ id: v.id, name: v.name, collection: colName[v.variableCollectionId], type: v.resolvedType, values, scopes: v.scopes });
    }
    const out = { collections, variables };
    if (nodeId) {
      const n = await figma.getNodeByIdAsync(nodeId);
      if (!n) throw new Error('node not found: ' + nodeId);
      out.boundToNode = await boundNames(n.boundVariables);
    }
    if (includeStyles) {
      const ps = await figma.getLocalPaintStylesAsync();
      const ts = await figma.getLocalTextStylesAsync();
      out.paintStyles = await Promise.all(ps.map(async (s) => ({ id: s.id, name: s.name, paints: await summarizePaints(s.paints) })));
      out.textStyles = ts.map((s) => ({ id: s.id, name: s.name, fontFamily: s.fontName.family, fontStyle: s.fontName.style, fontSize: s.fontSize }));
    }
    return out;
  },

  async get_figjam({ nodeId, maxNodes }) {
    if (figma.editorType !== 'figjam') throw new Error('NOT_FIGJAM: the open file is a ' + figma.editorType + ' file; get_figjam only works in FigJam');
    const budget = { left: maxNodes || 500 };
    const visit = async (n) => {
      const o = geom(n);
      if (n.type === 'STICKY' || n.type === 'SHAPE_WITH_TEXT' || n.type === 'CODE_BLOCK') { o.text = n.text ? n.text.characters : n.code; }
      if (n.type === 'SHAPE_WITH_TEXT') o.shape = n.shapeType;
      if (n.type === 'SECTION') o.section = true;
      if (n.type === 'CONNECTOR') {
        o.from = n.connectorStart && n.connectorStart.endpointNodeId; o.to = n.connectorEnd && n.connectorEnd.endpointNodeId;
        if (n.text && n.text.characters) o.text = n.text.characters;
      }
      if (n.type === 'TABLE') o.table = { rows: n.numRows, cols: n.numColumns };
      return o;
    };
    const roots = await resolveRoots(nodeId);
    const trees = [];
    for (const r of roots) trees.push(await walk(r, 0, 6, budget, visit));
    return { file: figma.root.name, trees, nodesVisited: (maxNodes || 500) - budget.left };
  },

  // ---- Phase 2 assets ----
  async export_nodes({ nodeIds, format, scale }) {
    const fmt = format || 'PNG';
    const out = [];
    for (const id of nodeIds.slice(0, 20)) {
      const n = await figma.getNodeByIdAsync(id);
      if (!n || !('exportAsync' in n)) { out.push({ nodeId: id, error: 'not found or not exportable' }); continue; }
      if (fmt === 'SVG') {
        out.push({ nodeId: id, name: n.name, format: 'SVG', text: await n.exportAsync({ format: 'SVG_STRING' }) });
      } else {
        const settings = fmt === 'PDF' ? { format: 'PDF' } : { format: fmt, constraint: { type: 'SCALE', value: scale || 1 } };
        out.push({ nodeId: id, name: n.name, format: fmt, base64: figma.base64Encode(await n.exportAsync(settings)) });
      }
    }
    return out;
  },
  async place_image({ base64, name, x, y, width, height, parentId }) {
    try {
      const img = figma.createImage(figma.base64Decode(base64));
      const size = await img.getSizeAsync();
      const rect = figma.createRectangle();
      rect.name = name || 'image';
      rect.resize(width || size.width, height || size.height);
      rect.fills = [{ type: 'IMAGE', imageHash: img.hash, scaleMode: 'FILL' }];
      const parent = parentId ? await figma.getNodeByIdAsync(parentId) : figma.currentPage;
      if (!parent || !('appendChild' in parent)) throw new Error('bad parentId');
      parent.appendChild(rect);
      if (x !== undefined) rect.x = x;
      if (y !== undefined) rect.y = y;
      return { id: rect.id, width: rect.width, height: rect.height, imageHash: img.hash };
    } finally { figma.commitUndo(); }
  },
  async place_svg({ svg, name, x, y, parentId }) {
    try {
      const node = figma.createNodeFromSvg(svg);
      node.name = name || 'svg';
      const parent = parentId ? await figma.getNodeByIdAsync(parentId) : figma.currentPage;
      if (!parent || !('appendChild' in parent)) throw new Error('bad parentId');
      parent.appendChild(node);
      if (x !== undefined) node.x = x;
      if (y !== undefined) node.y = y;
      return { id: node.id, width: node.width, height: node.height };
    } finally { figma.commitUndo(); }
  },

  // ---- Phase 2 checkpoints: clones parked on a "__bridge_checkpoints" page ----
  async checkpoint({ label, nodeIds }) {
    let nodes;
    if (nodeIds && nodeIds.length) { nodes = []; for (const id of nodeIds) { const n = await figma.getNodeByIdAsync(id); if (!n) throw new Error('node not found: ' + id); nodes.push(n); } }
    else nodes = figma.currentPage.selection.slice();
    if (!nodes.length) throw new Error('NOTHING_TO_SNAPSHOT: select nodes or pass nodeIds');
    let page = figma.root.children.find((p) => p.name === '__bridge_checkpoints');
    if (!page) { page = figma.createPage(); page.name = '__bridge_checkpoints'; }
    await page.loadAsync();
    const id = 'cp' + Date.now().toString(36);
    const items = [];
    for (const n of nodes) {
      if (!n.parent || n.type === 'PAGE' || n.type === 'DOCUMENT') throw new Error('cannot snapshot ' + n.type);
      const snap = n.clone();
      page.appendChild(snap);
      snap.name = '[' + id + '] ' + n.name;
      items.push({ origId: n.id, origName: n.name, parentId: n.parent.id, index: n.parent.children.indexOf(n), snapId: snap.id });
    }
    const list = JSON.parse(page.getPluginData('checkpoints') || '[]');
    list.push({ id, label: label || '', t: Date.now(), items });
    page.setPluginData('checkpoints', JSON.stringify(list.slice(-50)));
    figma.commitUndo();
    return { id, label: label || '', snapshots: items.length };
  },
  async list_checkpoints() {
    const page = figma.root.children.find((p) => p.name === '__bridge_checkpoints');
    if (!page) return [];
    return JSON.parse(page.getPluginData('checkpoints') || '[]').map((c) => ({ id: c.id, label: c.label, t: c.t, nodes: c.items.map((i) => ({ id: i.origId, name: i.origName })) }));
  },
  async rollback({ checkpointId }) {
    const page = figma.root.children.find((p) => p.name === '__bridge_checkpoints');
    if (!page) throw new Error('NO_CHECKPOINTS');
    const cp = JSON.parse(page.getPluginData('checkpoints') || '[]').find((c) => c.id === checkpointId);
    if (!cp) throw new Error('unknown checkpoint: ' + checkpointId);
    await page.loadAsync();
    const restored = [];
    try {
      for (const it of cp.items) {
        const snap = await figma.getNodeByIdAsync(it.snapId);
        if (!snap) { restored.push({ origId: it.origId, error: 'snapshot missing' }); continue; }
        const orig = await figma.getNodeByIdAsync(it.origId);
        let parent = await figma.getNodeByIdAsync(it.parentId);
        if (!parent || parent.removed || !('insertChild' in parent)) parent = figma.currentPage;
        const copy = snap.clone();
        copy.name = it.origName;
        parent.insertChild(Math.min(it.index, parent.children.length), copy);
        if (orig && !orig.removed) orig.remove();
        restored.push({ origId: it.origId, newId: copy.id });
      }
    } finally { figma.commitUndo(); }
    return { checkpoint: cp.id, restored, note: 'Restored nodes are fresh copies with NEW ids; references to old ids are stale.' };
  },

  // ---- Phase 5: local design-system search (components, styles, variables in THIS file) ----
  async search_design_system({ query, types, limit }) {
    const q = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
    const want = new Set(types && types.length ? types : ['component', 'style', 'variable']);
    const max = limit || 40;
    const match = (s) => { const t = String(s).toLowerCase(); return q.every((w) => t.indexOf(w) >= 0); };
    const out = { components: [], styles: [], variables: [] };
    if (want.has('component')) {
      await figma.loadAllPagesAsync();
      const comps = figma.root.findAllWithCriteria({ types: ['COMPONENT', 'COMPONENT_SET'] });
      for (const c of comps) {
        const setName = c.parent && c.parent.type === 'COMPONENT_SET' ? c.parent.name : undefined;
        if (c.type === 'COMPONENT' && setName) { if (!match(setName + ' ' + c.name)) continue; }
        else if (!match(c.name)) continue;
        let page = c; while (page && page.type !== 'PAGE') page = page.parent;
        out.components.push({ id: c.id, name: c.name, set: setName, type: c.type, key: c.key, description: c.description || undefined, page: page ? page.name : undefined });
        if (out.components.length >= max) break;
      }
    }
    if (want.has('style')) {
      const groups = [['paint', await figma.getLocalPaintStylesAsync()], ['text', await figma.getLocalTextStylesAsync()], ['effect', await figma.getLocalEffectStylesAsync()], ['grid', await figma.getLocalGridStylesAsync()]];
      for (const [kind, list] of groups) for (const s of list) if (match(s.name) && out.styles.length < max) out.styles.push({ id: s.id, name: s.name, kind });
    }
    if (want.has('variable')) {
      const cols = {}; for (const c of await figma.variables.getLocalVariableCollectionsAsync()) cols[c.id] = c.name;
      for (const v of await figma.variables.getLocalVariablesAsync()) if (match(v.name + ' ' + (cols[v.variableCollectionId] || '')) && out.variables.length < max) out.variables.push({ id: v.id, name: v.name, collection: cols[v.variableCollectionId], type: v.resolvedType });
    }
    return out;
  },

  // ---- Phase 5: draw a laid-out diagram (layout computed by the daemon) ----
  async draw_diagram({ layout, title, x, y }) {
    const isJam = figma.editorType === 'figjam';
    const PAD = 24;
    const w = layout.width + PAD * 2, h = layout.height + PAD * 2;
    let ox = x, oy = y;
    if (ox === undefined || oy === undefined) { const c = figma.viewport.center; ox = Math.round(c.x - w / 2); oy = Math.round(c.y - h / 2); }
    try {
      let container;
      if (isJam) { container = figma.createSection(); container.resizeWithoutConstraints(w, h); }
      else { container = figma.createFrame(); container.resize(w, h); container.fills = []; container.clipsContent = false; }
      container.name = title || 'Diagram';
      container.x = ox; container.y = oy;
      const ids = {};
      const SHAPE = { rect: 'SQUARE', round: 'ROUNDED_RECTANGLE', circle: 'ELLIPSE', diamond: 'DIAMOND' };
      if (!isJam) await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
      const gray = { type: 'SOLID', color: { r: 0.42, g: 0.45, b: 0.5 } };

      // edges first (under the nodes in design files); FigJam connectors are made after the shapes exist
      if (!isJam) {
        for (const e of layout.edges) {
          const pts = [[e.x1, e.y1], [e.x2, e.y2]];
          let d = 'M ' + (e.x1 + PAD) + ' ' + (e.y1 + PAD) + ' L ' + (e.x2 + PAD) + ' ' + (e.y2 + PAD);
          if (e.head) d += ' M ' + (e.head[0][0] + PAD) + ' ' + (e.head[0][1] + PAD) + ' L ' + (e.x2 + PAD) + ' ' + (e.y2 + PAD) + ' L ' + (e.head[1][0] + PAD) + ' ' + (e.head[1][1] + PAD);
          const v = figma.createVector();
          v.name = 'edge ' + e.from + ' > ' + e.to;
          container.appendChild(v);
          v.vectorPaths = [{ windingRule: 'NONE', data: d }];
          v.strokes = [gray]; v.strokeWeight = 2; v.strokeCap = 'ROUND'; v.strokeJoin = 'ROUND'; v.fills = [];
          void pts;
        }
      }
      for (const n of layout.nodes) {
        if (isJam) {
          const s = figma.createShapeWithText();
          s.shapeType = SHAPE[n.shape] || 'SQUARE';
          container.appendChild(s);
          s.resize(n.w, n.h); s.x = n.x + PAD; s.y = n.y + PAD;
          s.text.characters = n.label; s.name = n.id;
          ids[n.id] = s.id;
        } else {
          const f = figma.createFrame();
          f.name = n.label; f.fills = []; f.clipsContent = false;
          container.appendChild(f);
          f.resize(n.w, n.h); f.x = n.x + PAD; f.y = n.y + PAD;
          let bg;
          if (n.shape === 'diamond') {
            bg = figma.createVector(); f.appendChild(bg);
            bg.vectorPaths = [{ windingRule: 'NONZERO', data: 'M ' + n.w / 2 + ' 0 L ' + n.w + ' ' + n.h / 2 + ' L ' + n.w / 2 + ' ' + n.h + ' L 0 ' + n.h / 2 + ' Z' }];
          } else if (n.shape === 'circle') {
            bg = figma.createEllipse(); f.appendChild(bg); bg.resize(n.w, n.h);
          } else {
            bg = figma.createRectangle(); f.appendChild(bg); bg.resize(n.w, n.h);
            bg.cornerRadius = n.shape === 'round' ? n.h / 2 : 8;
          }
          bg.name = 'shape'; bg.x = 0; bg.y = 0;
          bg.fills = [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }];
          bg.strokes = [gray]; bg.strokeWeight = 2;
          const t = figma.createText(); f.appendChild(t);
          t.fontName = { family: 'Inter', style: 'Regular' }; t.fontSize = 14;
          t.fills = [{ type: 'SOLID', color: { r: 0.12, g: 0.12, b: 0.14 } }];
          t.textAutoResize = 'NONE'; t.resize(Math.max(20, n.w - 24), n.h);
          t.textAlignHorizontal = 'CENTER'; t.textAlignVertical = 'CENTER';
          t.characters = n.label; t.x = 12; t.y = 0; t.name = 'label';
          ids[n.id] = f.id;
        }
      }
      for (const e of layout.edges) {
        if (isJam) {
          const c = figma.createConnector();
          container.appendChild(c);
          c.connectorStart = { endpointNodeId: ids[e.from], magnet: 'AUTO' };
          c.connectorEnd = { endpointNodeId: ids[e.to], magnet: 'AUTO' };
          if (e.arrow) c.connectorEndStrokeCap = 'ARROW_LINES';
          if (e.label) c.text.characters = e.label;
        } else if (e.label) {
          const t = figma.createText(); container.appendChild(t);
          t.fontName = { family: 'Inter', style: 'Regular' }; t.fontSize = 12;
          t.fills = [{ type: 'SOLID', color: { r: 0.3, g: 0.32, b: 0.36 } }];
          t.characters = e.label; t.name = 'label ' + e.from + ' > ' + e.to;
          t.x = Math.round(e.lx + PAD + 6); t.y = Math.round(e.ly + PAD - t.height / 2);
        }
      }
      figma.currentPage.selection = [container];
      figma.viewport.scrollAndZoomIntoView([container]);
      return { containerId: container.id, editor: figma.editorType, nodeIds: ids, size: [w, h], edges: layout.edges.length };
    } finally { figma.commitUndo(); }
  },

  // Spike 4: one call -> one undo step? Creates 3 rects, then commitUndo(). Press Cmd+Z once and see how many vanish.
  async 'undo-test'() {
    const made = [];
    for (let i = 0; i < 3; i++) {
      const r = figma.createRectangle();
      r.name = `undo-test-${i}`;
      r.x = i * 120;
      r.resize(100, 100);
      made.push(r.id);
    }
    figma.commitUndo();
    return { made };
  },
  // Spike 7: payload scale. Returns an n-node fake tree so we can see postMessage/WebSocket limits.
  async big({ n }) {
    const count = n || 1000;
    const nodes = [];
    for (let i = 0; i < count; i++) nodes.push({ id: `0:${i}`, name: `node-${i}`, type: 'FRAME', w: 100, h: 100 });
    return { count, nodes };
  },
};

figma.ui.onmessage = async (msg) => {
  if (msg.type === 'resize') {
    // The UI measures its own content; keep the window snug (clamped so it never collapses or balloons).
    figma.ui.resize(300, Math.max(120, Math.min(420, msg.h)));
    return;
  }
  if (msg.type === 'save-token') {
    await figma.clientStorage.setAsync('bridgeToken', msg.token);
    return;
  }
  if (msg.type !== 'call') return;
  try {
    const h = handlers[msg.cmd];
    if (!h) throw new Error('unknown command: ' + msg.cmd);
    const result = await h(msg.args || {});
    figma.ui.postMessage({ type: 'result', callId: msg.callId, ok: true, result });
  } catch (e) {
    figma.ui.postMessage({ type: 'result', callId: msg.callId, ok: false, error: String(e && e.message || e) });
  }
};
