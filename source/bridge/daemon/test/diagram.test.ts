import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMermaid, layoutDiagram } from '../src/diagram.ts';

test('parses shapes, labels, chains and comments', () => {
  const p = parseMermaid(`graph TD
    %% a comment
    A[Start] --> B{Is it ok?}
    B -->|yes| C(Ship it) --> D((Done))
    B -- no --> E["Fix: tests"]; E --> B`);
  assert.equal(p.direction, 'TD');
  const byId = Object.fromEntries(p.nodes.map((n) => [n.id, n]));
  assert.equal(byId.A.label, 'Start'); assert.equal(byId.A.shape, 'rect');
  assert.equal(byId.B.shape, 'diamond'); assert.equal(byId.C.shape, 'round'); assert.equal(byId.D.shape, 'circle');
  assert.equal(byId.E.label, 'Fix: tests');
  assert.deepEqual(p.edges.map((e) => [e.from, e.to, e.label]), [['A', 'B', undefined], ['B', 'C', 'yes'], ['C', 'D', undefined], ['B', 'E', 'no'], ['E', 'B', undefined]]);
});

test('--- has no arrow; flowchart LR and TB aliases', () => {
  const p = parseMermaid('flowchart LR\nA --- B\nB ==> C');
  assert.equal(p.direction, 'LR');
  assert.equal(p.edges[0].arrow, false); assert.equal(p.edges[1].arrow, true);
  assert.equal(parseMermaid('graph TB\nA-->B').direction, 'TD');
});

test('unsupported diagram types and empty input are rejected clearly', () => {
  assert.throws(() => parseMermaid('sequenceDiagram\nA->>B: hi'), /DIAGRAM_UNSUPPORTED/);
  assert.throws(() => parseMermaid('   '), /DIAGRAM_EMPTY/);
  assert.throws(() => parseMermaid('graph TD\nA[unclosed --> B'), /DIAGRAM_SYNTAX/);
});

test('subgraph/style lines are ignored with warnings', () => {
  const p = parseMermaid('graph TD\nsubgraph x\nA-->B\nend\nstyle A fill:#f9f');
  assert.equal(p.edges.length, 1); assert.ok(p.warnings.length >= 2);
});

test('layout: ranks flow top-down, nodes do not overlap, edges end on borders', () => {
  const l = layoutDiagram(parseMermaid('graph TD\nA-->B\nA-->C\nB-->D\nC-->D'));
  const y = Object.fromEntries(l.nodes.map((n) => [n.id, n.y]));
  assert.ok(y.A < y.B && y.A < y.C && y.B < y.D && y.C < y.D && Math.abs(y.B - y.C) < 1);
  for (const a of l.nodes) for (const b of l.nodes) if (a !== b) {
    const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    assert.equal(overlap, false, `${a.id} overlaps ${b.id}`);
  }
  for (const n of l.nodes) { assert.ok(n.x >= 0 && n.y >= 0 && n.x + n.w <= l.width + 1 && n.y + n.h <= l.height + 1); }
  const e = l.edges.find((e) => e.from === 'A' && e.to === 'B')!;
  const A = l.nodes.find((n) => n.id === 'A')!, B = l.nodes.find((n) => n.id === 'B')!;
  assert.ok(Math.abs(e.y1 - (A.y + A.h)) < 1 || e.y1 >= A.y);   // leaves A's bottom/side
  assert.ok(e.y2 <= B.y + B.h && e.head && e.head.length === 2);
});

test('layout: LR goes left to right; BT and RL mirror', () => {
  const lr = layoutDiagram(parseMermaid('graph LR\nA-->B-->C'));
  const x = Object.fromEntries(lr.nodes.map((n) => [n.id, n.x]));
  assert.ok(x.A < x.B && x.B < x.C);
  const bt = layoutDiagram(parseMermaid('graph BT\nA-->B'));
  assert.ok(bt.nodes.find((n) => n.id === 'A')!.y > bt.nodes.find((n) => n.id === 'B')!.y);
  const rl = layoutDiagram(parseMermaid('graph RL\nA-->B'));
  assert.ok(rl.nodes.find((n) => n.id === 'A')!.x > rl.nodes.find((n) => n.id === 'B')!.x);
});

test('layout: cycles and self loops do not hang or throw', () => {
  const l = layoutDiagram(parseMermaid('graph TD\nA-->B\nB-->C\nC-->A\nC-->C'));
  assert.equal(l.nodes.length, 3); assert.equal(l.edges.length, 4);
  const y = Object.fromEntries(l.nodes.map((n) => [n.id, n.y]));
  assert.ok(y.A < y.B && y.B < y.C);
});

test('limits: too many nodes is rejected', () => {
  const src = 'graph TD\n' + Array.from({ length: 81 }, (_, i) => `N${i}-->N${i + 1}`).join('\n');
  assert.throws(() => parseMermaid(src), /DIAGRAM_TOO_BIG/);
});

test('layout: opposite edges between the same two nodes do not overlap', () => {
  const l = layoutDiagram(parseMermaid('graph TD\nA-->B\nB-->A'));
  const [e1, e2] = l.edges;
  const sep = Math.hypot((e1.x1 + e1.x2) / 2 - (e2.x1 + e2.x2) / 2, (e1.y1 + e1.y2) / 2 - (e2.y1 + e2.y2) / 2);
  assert.ok(sep > 10, `edges only ${sep.toFixed(1)}px apart`);
});
