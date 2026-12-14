import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addColumn, addReference, alignStudy, beamById, beamPoints, blankProject, crossings, decideCrossing,
  estimateLength, lengthInUnit, planLengthUnit, quickSpans, readProject, reviewItems,
  setLength, setName, setPlanLengthUnit, spanLengthInUnit, studyProject, traceBeam, units, updateEndpoint,
} from '../src/model.js';

test('the synthetic preview keeps the ten columns and independent B1 spans', () => {
  const project = studyProject();
  assert.deepEqual(project.columns.map(column => project.nodes.find(node => node.id === column.nodeId).grid),
    ['A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'B4', 'C1', 'C2']);
  assert.equal(project.beams.length, 20);
  const first = beamById(project, 'SP-001');
  const sameName = beamById(project, 'SP-009');
  assert.equal(first.name, sameName.name);
  assert.notEqual(first.startNodeId, sameName.startNodeId);
  setName(first, 'B1-แก้');
  assert.equal(sameName.name, 'B1');
  assert.equal(first.length.value, null);
  assert.equal(first.length.source.referenceId, 'X12');
  assert.equal(first.length.candidate.value, 3.2);
  setLength(first, 3.2, 'm', '', true);
  assert.equal(first.length.unit, 'm');
  assert.equal(first.length.source.kind, 'direct-grid');
  assert.equal(sameName.length.status, 'pending');
  assert.ok(!reviewItems(project).some(item => item.id === 'SP-001:length'));
});

test('changing the plan unit is reversible for every unit pair and preserves the original measurement', () => {
  const project = studyProject();
  project.source.drawingUnit = 'm';
  const [first, second] = project.beams;
  setLength(first, 3.2, 'm', '', true);
  const before = structuredClone(project);
  assert.equal(planLengthUnit(project), 'm');
  assert.deepEqual(lengthInUnit(1, 'ft', 'in'), { value: 12, unit: 'in' });
  assert.deepEqual(lengthInUnit(1, 'in', 'mm'), { value: 25.4, unit: 'mm' });
  for (const from of units) {
    for (const to of units) {
      const forward = lengthInUnit(4.8, from, to);
      const backward = lengthInUnit(forward.value, to, from);
      assert.ok(Math.abs(backward.value - 4.8) < 1e-10, `${from} → ${to} → ${from}`);
    }
  }
  for (const unit of ['cm', 'ft', 'mm', 'in', 'm']) setPlanLengthUnit(project, unit);
  assert.deepEqual(spanLengthInUnit(first.length, planLengthUnit(project)), { value: 3.2, unit: 'm' });
  assert.deepEqual(spanLengthInUnit(second.length, 'cm'), { value: 350, unit: 'cm' });
  assert.equal(second.length.status, 'pending');
  const reopened = readProject(JSON.parse(JSON.stringify(project)));
  assert.equal(reopened.lengthUnit, 'm');
  setPlanLengthUnit(project, null);
  assert.deepEqual(project, before);
});

test('confirmation in equivalent units retains evidence and leaves unitless candidates provisional', () => {
  const project = studyProject();
  setPlanLengthUnit(project, 'cm');
  const [beam, other] = project.beams;
  const source = beam.length.source;
  setLength(beam, 320, 'cm', '', true);
  assert.equal(beam.length.source, source);
  assert.equal(beam.length.candidate.value, 3.2);
  assert.deepEqual(spanLengthInUnit(beam.length, 'm'), { value: 3.2, unit: 'm' });
  other.length.candidate.unitHint = null;
  assert.deepEqual(spanLengthInUnit(other.length, 'cm'), { value: 3.5, unit: null });
  assert.equal(other.length.status, 'pending');
  assert.equal(other.length.value, null);
});

test('each unresolved touch remains disconnected until reviewed', () => {
  const project = studyProject();
  const candidates = crossings(project);
  assert.equal(candidates.length, 6);
  assert.ok(candidates.every(item => {
    const [first, second] = item.beamIds.map(id => beamById(project, id));
    return !beamPoints(project, first).some(node => beamPoints(project, second).includes(node));
  }));
  const cross = candidates.find(item => item.id === 'SP-012/SP-017');
  decideCrossing(project, cross, true);
  assert.equal(beamById(project, 'SP-012'), undefined);
  assert.equal(project.retiredBeams[0].id, 'SP-012');
  const children = project.beams.filter(beam => beam.parentBeamId === 'SP-012');
  assert.equal(children.length, 2);
  const joint = project.decisions.at(-1).nodeId;
  assert.ok(children.every(beam => beamPoints(project, beam).some(node => node.id === joint) && beam.length.value === null));
  assert.equal(beamById(project, 'SP-017').startNodeId, joint);
});

test('a negative crossing decision is saved and reevaluated when its geometry changes', () => {
  const project = blankProject({ name: 'Synthetic', coordinateUnit: 'px' });
  const first = traceBeam(project, { x: 10, y: 10 }, { x: 110, y: 10 });
  const second = traceBeam(project, { x: 40, y: 0 }, { x: 40, y: 70 });
  decideCrossing(project, crossings(project)[0], false);
  assert.equal(crossings(project).length, 0);
  assert.equal(project.nodes.length, 4);
  updateEndpoint(project, first, 'end', { x: 120, y: 11 });
  assert.deepEqual(crossings(project)[0].beamIds, [first.id, second.id]);
});

test('a changed endpoint resets the pending dimensions for that span only', () => {
  const project = studyProject();
  const beam = project.beams[0];
  const other = project.beams[9];
  const start = other.startNodeId;
  setLength(beam, 3.2, 'm', '', true);
  updateEndpoint(project, beam, 'start', { x: 297, y: 224 });
  assert.notEqual(beam.startNodeId, start);
  assert.equal(other.startNodeId, start);
  assert.equal(beam.length.value, null);
  assert.equal(beam.previousLength.value, 3.2);
});

test('calibration retains a candidate with provenance and ignores a perpendicular reference', () => {
  const project = blankProject({ name: 'Synthetic', coordinateUnit: 'px' });
  const beam = traceBeam(project, { x: 0, y: 10 }, { x: 60, y: 10 });
  const ref = addReference(project, { x: 0, y: 0 }, { x: 100, y: 0 }, 10, 'm', 'known baseline');
  estimateLength(project, beam, ref);
  assert.equal(beam.length.candidate.value, 6);
  assert.equal(beam.length.source.referenceId, ref.id);
  assert.equal(beam.length.status, 'pending');
  const vertical = addReference(project, { x: 0, y: 0 }, { x: 0, y: 100 }, 10, 'm', 'other direction');
  assert.throws(() => estimateLength(project, beam, vertical), /ขนาน/);
});

test('an affine registration maps all control points without treating px as length', () => {
  const project = studyProject();
  const targets = project.source.anchors.map(({ x, y }) => ({ x: x * .66 + 22, y: y * .58 - 12 }));
  alignStudy(project, targets);
  for (const [index, grid] of ['A1', 'A4', 'C1'].entries()) {
    const point = project.nodes.find(node => node.grid === grid);
    assert.ok(Math.hypot(point.x - targets[index].x, point.y - targets[index].y) < 1e-8);
  }
  assert.equal(project.beams[0].length.value, null);
  assert.equal(crossings(project).length, 6);
  assert.deepEqual(readProject(JSON.parse(JSON.stringify(project))), project);
  assert.throws(() => readProject({ schemaVersion: 1 }), /โครงสร้างข้อมูล/);
});

test('connecting a third member at a confirmed junction preserves the first two connections', () => {
  const project = blankProject({ name: 'Synthetic', coordinateUnit: 'px' });
  const west = traceBeam(project, { x: 0, y: 50 }, { x: 50, y: 50 });
  const east = traceBeam(project, { x: 50, y: 50 }, { x: 100, y: 50 });
  const north = traceBeam(project, { x: 50, y: 0 }, { x: 50, y: 50 });
  decideCrossing(project, crossings(project).find(item => item.id === `${west.id}/${east.id}`), true);
  const joint = west.endNodeId;
  decideCrossing(project, crossings(project).find(item => item.id === `${west.id}/${north.id}`), true);
  assert.equal(west.endNodeId, joint);
  assert.equal(east.startNodeId, joint);
  assert.equal(north.endNodeId, joint);
  assert.equal(crossings(project).length, 0);
});

test('quick draw offers adjacent confirmed points only and excludes an existing overlapping beam', () => {
  const project = blankProject({ name: 'Synthetic', coordinateUnit: 'px' });
  const a = addColumn(project, { x: 0, y: 4 });
  const b = addColumn(project, { x: 80, y: 7 });
  const c = addColumn(project, { x: 155, y: 10 });
  traceBeam(project, { x: 39, y: 6 }, { x: 45, y: 44 });
  assert.deepEqual(quickSpans(project), [[a, b], [b, c]]);
  const beam = traceBeam(project, ...quickSpans(project)[0], 'B7');
  assert.equal(beam.name, 'B7');
  assert.equal(beam.nameStatus, 'confirmed');
  assert.equal(beam.length.value, null);
  assert.deepEqual(beamPoints(project, beam), [a, b]);
  assert.deepEqual(quickSpans(project), [[b, c]]);
  assert.ok(crossings(project).some(item => item.beamIds.includes(beam.id)));
});

test('quick draw follows registered grid orientation for a rotated scan', () => {
  const anchors = [{ x: 0, y: 0 }, { x: 100, y: 30 }, { x: -30, y: 100 }];
  const project = blankProject({ name: 'Rotated', coordinateUnit: 'px', anchors });
  const a = addColumn(project, anchors[0]);
  const b = addColumn(project, anchors[1]);
  const c = addColumn(project, anchors[2]);
  assert.deepEqual(quickSpans(project), [[a, b], [a, c]]);
});
