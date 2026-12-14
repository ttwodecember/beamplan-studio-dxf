import assert from 'node:assert/strict';
import test from 'node:test';
import { gridIntersections } from '../src/drafting.js';
import { addColumn, beamPoints, blankProject, placeColumn, traceBeam } from '../src/model.js';
import { createPlot } from '../src/plot.js';

const xy = (x, y) => ({ x, y });
const fixture = () => [
  { label: '2', a: xy(201, 0), b: xy(200, 1000), axis: 'x', handle: 'D1',
    lineA: xy(200, 0), lineB: xy(200, 1000) },
  { label: 'B', a: xy(0, 401), b: xy(1000, 400), axis: 'y', handle: 'D2',
    lineA: xy(0, 400), lineB: xy(1000, 400) },
  { label: '3', a: xy(600, 0), b: xy(600, 260), axis: 'x', handle: 'D3',
    lineA: xy(600, 0), lineB: xy(600, 260) },
];

test('grid intersection uses axis coordinates and respects the extent of short axes', () => {
  const axes = fixture();
  const expected = [{ x: 200, y: 400, grid: 'B / 2',
    snapEvidence: { kind: 'grid', gridLabels: ['B', '2'], handles: ['D2', 'D1'] } }];
  assert.deepEqual(gridIntersections(axes), expected);
  assert.deepEqual(gridIntersections(axes.map(({ lineA, lineB, ...guide }) => guide)), expected);
});

test('the canvas snaps both tools, restricts DWG vertices to the overlay, and locks a beam with Shift', t => {
  const project = blankProject({ name: 'Mock drawing', kind: 'cad', coordinateUnit: 'm' });
  project.guides = fixture();
  project.cadUnderlay = { segments: [{ a: xy(650, 450), b: xy(700, 480), handle: 'E9' }], labels: [] };
  const baseColumn = addColumn(project, xy(800, 700), 'C1');
  addColumn(project, xy(200, 700), 'C2');
  const state = { project, mode: 'column', showBeams: true, showColumns: true, showImage: false, snap: true,
    draft: [], reviews: [], showReview: false, showDimensions: false, midpointSnap: false };
  const listeners = new Map();
  const noop = () => {};
  const context = new Proxy({}, { get: (target, key) => target[key] ?? noop });
  const canvas = {
    clientWidth: 1400, clientHeight: 800, getContext: () => context,
    getBoundingClientRect: () => ({ left: 0, top: 0 }), setPointerCapture: noop,
    addEventListener: (key, callback) => listeners.set(key, callback), classList: { add: noop, remove: noop },
  };
  const environment = { document: { querySelector: () => ({}) }, ResizeObserver: class { observe() {} },
    devicePixelRatio: 1 };
  for (const [key, value] of Object.entries(environment)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  let selection;
  const plot = createPlot(canvas, () => state, result => { selection = result; }, noop);
  plot.fit();
  const send = (kind, x, y, shiftKey = false) => listeners.get(kind)({
    clientX: 700 + (x - 500) * .56, clientY: 385 + (y - 500) * .56,
    pointerId: 1, pointerType: 'mouse', button: 0, shiftKey,
  });
  const click = (x, y, shiftKey) => {
    send('pointerdown', x, y, shiftKey);
    send('pointerup', x, y, shiftKey);
  };
  click(796, 702);
  assert.equal(selection.node, baseColumn);
  assert.throws(() => placeColumn(project, selection.node), /มีเสา/);
  click(203, 404);
  const column = placeColumn(project, selection.node, 'C2');
  assert.deepEqual([column.x, column.y, column.evidence.kind], [200, 400, 'user-grid']);

  click(652, 451);
  assert.equal(selection.node, null);
  state.showImage = true;
  click(652, 451);
  assert.deepEqual(selection.node, { ...xy(650, 450), snapEvidence: { kind: 'cad-vertex', handle: 'E9' } });

  state.mode = 'beam';
  send('pointerdown', 202, 403);
  send('pointermove', 652, 458, true);
  send('pointerup', 652, 458, true);
  assert.equal(selection.first, column);
  const beam = traceBeam(project, selection.first, selection.node ?? selection.coordinate, 'B1');
  const [, end] = beamPoints(project, beam);
  assert.equal(end.y, 400);
  assert.ok(Math.abs(end.x - 652) < 1e-8);
  assert.equal(beam.length.status, 'pending');
});
