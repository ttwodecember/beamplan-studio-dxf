import test from 'node:test';
import assert from 'node:assert/strict';
import { detectRasterPlan } from '../src/raster.js';
import { confirmRasterColumn, discardRasterCandidate, rasterProject, reviewItems } from '../src/model.js';

const width = 960;
const height = 650;
const white = () => new Uint8ClampedArray(width * height * 4).fill(255);

function rectangle(image, x1, y1, x2, y2, shade = 0) {
  for (let y = y1; y <= y2; y++) {
    for (let x = x1; x <= x2; x++) {
      image.fill(shade, (y * width + x) * 4, (y * width + x) * 4 + 3);
    }
  }
}

function drawing(shift = 0) {
  const image = white();
  const xs = [180, 460, 740].map(x => x + shift);
  for (const x of xs) {
    for (let y = 176; y < 545; y += 13) rectangle(image, x, y, x, y + 5, 95);
  }
  for (const y of [120, 148]) rectangle(image, xs[0], y, xs[2], y, 64);
  for (const y of [224, 232, 345, 355, 474, 482]) {
    rectangle(image, xs[0], y, xs[2], y + 1);
  }
  for (const x of xs) {
    rectangle(image, x - 4, 228, x - 3, 478);
    rectangle(image, x + 4, 228, x + 5, 478);
    for (const y of [228, 478]) rectangle(image, x - 7, y - 7, x + 7, y + 7);
  }
  return image;
}

test('reads columns and spans from two different raster positions and excludes dimension rows', () => {
  for (const shift of [0, 34]) {
    const found = detectRasterPlan(drawing(shift), width, height);
    assert.equal(found.columns.length, 6);
    assert.equal(found.spans.length, 8);
    assert.deepEqual(found.columns.map(point => point.x), [180, 460, 740, 180, 460, 740].map(x => x + shift));
    assert.ok(found.spans.every(span => Math.min(span.a.y, span.b.y) >= 223));
  }
});

test('blank image does not create columns, spans, or sample fallback', () => {
  assert.deepEqual(detectRasterPlan(white(), width, height), { spans: [], columns: [], truncated: false });
});

test('detected geometry is provisional, independently connected, and reviewable', () => {
  const found = detectRasterPlan(drawing(), width, height);
  const project = rasterProject({ name: 'synthetic.png', coordinateUnit: 'px', imageSize: { width, height } }, found);
  assert.equal(new Set(project.beams.flatMap(beam => [beam.startNodeId, beam.endNodeId])).size, 16);
  assert.ok(project.beams.every(beam => beam.name === '' && beam.length.value === null && beam.length.unit === null));
  assert.ok(reviewItems(project).some(item => item.kind === 'crossing' && Math.abs(item.position.y - 350) < 2));
  assert.equal(reviewItems(project).filter(item => item.kind === 'column').length, 6);
  const [first, second] = project.columns;
  assert.throws(() => confirmRasterColumn(project, first.id, { x: -1, y: 228, name: 'C1' }), /ตำแหน่งเสา/);
  confirmRasterColumn(project, first.id, { x: 181, y: 230, name: 'C1' });
  assert.equal(project.nodes.find(node => node.id === first.nodeId).status, 'confirmed');
  assert.equal(reviewItems(project).filter(item => item.kind === 'column').length, 5);
  discardRasterCandidate(project, second.id);
  discardRasterCandidate(project, project.beams[0].id);
  assert.equal(project.columns.length, 5);
  assert.equal(project.beams.length, 7);
});
