import assert from 'node:assert/strict';
import test from 'node:test';
import { extractCad } from '../src/cad.js';
import {
  beamMidpoints, beamPoints, cadProject, crossings, dismissCadOutline, readProject,
  resolveCadAnnotation, reviewItems, traceBeam,
} from '../src/model.js';

const point = (x, y) => ({ x, y });
const poly = (handle, layer, x, y, width, height) => ({
  type: 'LWPOLYLINE', flag: 512, layer, handle,
  vertices: [point(x, y), point(x + width, y), point(x + width, y + height), point(x, y + height)],
});

function fixture(insunits) {
  return { header: { INSUNITS: insunits }, entities: [
    poly('B1', 'beam', .1, -.1, 3.8, .2),
    poly('B2', 'beam', 1.9, .1, .2, 2.8),
    poly('C1', 'co', -.1, -.1, .2, .2), poly('C2', 'co', 3.9, -.1, .2, .2),
    { type: 'TEXT', handle: 'T1', text: 'GB1', startPoint: point(1.8, .18), rotation: 0 },
    { type: 'TEXT', handle: 'T2', text: 'GB1', startPoint: point(2.2, 1.5), rotation: Math.PI / 2 },
    { type: 'TEXT', handle: 'T3', text: 'GB2', startPoint: point(3.5, 2.8), rotation: 0 },
    { type: 'DIMENSION', subclassMarker: 'AcDbRotatedDimension', rotationAngle: 0,
      handle: 'D1', subDefinitionPoint1: point(0, -1), subDefinitionPoint2: point(4, -1.08),
      definitionPoint: point(4, -1.4), measurement: 4 },
  ] };
}

test('a CAD framing extract keeps repeated names, dimension handles and unresolved joints', () => {
  const [data] = extractCad(fixture(6), 'synthetic.dxf');
  const project = cadProject(data);
  assert.equal(project.columns.length, 2);
  assert.deepEqual(project.beams.map(beam => beam.name), ['GB1', 'GB1']);
  assert.notEqual(project.beams[0].id, project.beams[1].id);
  assert.deepEqual(project.beams.map(beam => beam.length.status), ['confirmed', 'pending']);
  assert.equal(project.beams[0].length.source.referenceId, 'CAD-D1');
  assert.deepEqual(project.references.map(ref => [ref.value, ref.a.y, ref.b.y]), [[4, 4.3, 4.3]]);
  const [cross] = crossings(project);
  assert.deepEqual(cross.beamIds, project.beams.map(beam => beam.id));
  assert.equal(new Set(project.beams.flatMap(beam => [beam.startNodeId, beam.endNodeId])).size, 4);
  assert.equal(project.cadAnnotations[0].handle, 'T3');
  resolveCadAnnotation(project, 'T3', project.beams[1].id);
  assert.equal(project.beams[0].name, 'GB1');
  assert.equal(project.beams[1].name, 'GB2');
  assert.deepEqual(readProject(JSON.parse(JSON.stringify(project))), project);
});

test('CAD coordinates without an established drawing unit remain separate from actual length', () => {
  const [data] = extractCad(fixture(0), 'synthetic.dxf');
  const project = cadProject(data);
  assert.equal(project.source.drawingUnit, null);
  assert.equal(project.beams[0].length.value, null);
  assert.equal(project.beams[0].length.candidate.value, 4);
});

test('snapping a new span to two midpoints preserves each source and keeps the joints pending', () => {
  const project = cadProject(extractCad(fixture(6), 'synthetic.dxf')[0]);
  const [first, last] = beamMidpoints(project);
  const newSpan = traceBeam(project, first, last, 'GB3');
  const points = beamPoints(project, newSpan);
  assert.deepEqual(points.map(p => [p.x, p.y, p.evidence.beamId]), [
    [first.x, first.y, first.midpointOf], [last.x, last.y, last.midpointOf],
  ]);
  assert.ok(crossings(project).some(pair => pair.beamIds.includes(newSpan.id)));
  assert.equal(project.decisions.length, 0);
});

test('repeated sideways text attaches to distinct vertical beams without filling a missing name', () => {
  const label = (handle, x) => ({
    handle, type: 'TEXT', layer: 'text', text: 'GB1', startPoint: point(x, 2),
    textHeight: .16, rotation: 0,
  });
  const db = { header: { INSUNITS: 6 }, entities: [
    poly('H', 'beam', 0, 0, 6, .2), poly('V1', 'beam', 1.9, .2, .2, 3.6),
    poly('V2', 'beam', 4.9, .2, .2, 3.6),
    { type: 'LINE', layer: 'beam', handle: 'UNK', startPoint: point(6, 1), endPoint: point(7.5, 1) },
    label('T1', 1.53), label('T2', 4.53),
  ] };
  const project = cadProject(extractCad(db, 'synthetic.dxf')[0]);
  assert.equal(project.beams.length, 3);
  assert.equal(project.beams.filter(beam => beam.name === 'GB1').length, 2);
  assert.equal(project.beams.filter(beam => beam.nameStatus === 'pending').length, 1);
  assert.deepEqual(project.beams.flatMap(beam => beam.labelEvidence).sort((a, b) => a.handle.localeCompare(b.handle)),
    [{ handle: 'T1', placement: 'repeated-side' }, { handle: 'T2', placement: 'repeated-side' }]);
  const outline = reviewItems(project).find(item => item.kind === 'outline' && item.handle === 'UNK');
  assert.ok(outline);
  dismissCadOutline(project, outline.id);
  assert.ok(!reviewItems(project).some(item => item.id === outline.id));
  assert.equal(project.beams.length, 3);
  assert.equal(readProject(JSON.parse(JSON.stringify(project))).cadOutlines.find(edge => edge.id === outline.id).status, 'reviewed');

  db.entities.pop();
  const partial = cadProject(extractCad(db, 'synthetic.dxf')[0]);
  assert.deepEqual(partial.cadAnnotations.map(label => label.handle), ['T1']);
});
