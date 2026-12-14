import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addColumn, addReference, analysisExport, blankProject, editStructuralPoint, reviewItems,
  setLength, setRasterScale, traceBeam,
} from '../src/model.js';
import { extractCad } from '../src/cad.js';

const xy = (x, y, z = 0) => ({ x, y, z });

test('exclude overlapping full spans and nearby disconnected ends from analysis', () => {
  const project = blankProject({ name: 'synthetic', drawingUnit: 'm', coordinateUnit: 'm', snapTolerance: .008 });
  const columns = [[0, 0], [4, 0], [2, .02], [2, 2], [0, 10], [4, 10]].map(([x, y]) => addColumn(project, xy(x, y)));
  const [a, b, c, d, e, f] = columns;
  for (const [first, last] of [[a, b], [b, a], [c, d], [e, f]]) {
    setLength(traceBeam(project, first, last, 'B1'), 4, 'm', 'synthetic measurement', false);
  }
  const issues = reviewItems(project);
  assert(issues.some(item => item.kind === 'duplicate'));
  assert(issues.some(item => item.kind === 'gap'));
  const result = analysisExport(project);
  assert.deepEqual(result.beams.map(beam => beam.id), ['SP-004']);
  assert.equal(result.omitted.length, 3);
  assert.equal(result.nodes.length, 2);
  editStructuralPoint(project, e.id, { x: 1, y: 10, name: '', columnId: project.columns[4].id });
  assert.equal(analysisExport(project).beams.length, 0);
});

test('keep raster calibration as evidence and preserve review status', () => {
  const project = blankProject({ name: 'synthetic pixels', coordinateUnit: 'px' });
  const beam = traceBeam(project, addColumn(project, xy(0, 0)), addColumn(project, xy(200, 0)), 'B2');
  const reference = addReference(project, xy(0, 0), xy(100, 0), 5, 'm', 'Grid dimension');
  setRasterScale(project, reference);
  assert.equal(beam.length.candidate.value, 10);
  assert.equal(analysisExport(project).beams.length, 0);
  setLength(beam, 10, 'm', '', true);
  assert.equal(analysisExport(project).nodes[1].x, 10);
});

test('mapped native centerlines retain layer settings, Z and conflicting dimension evidence', () => {
  const source = { header: { INSUNITS: 0 }, entities: [
    { type: 'LINE', layer: 'CUSTOM', handle: 'A', startPoint: xy(0, 0, 3), endPoint: xy(4, 0, 3) },
    { type: 'LINE', layer: 'CUSTOM', handle: 'B', startPoint: xy(0, 0, 4), endPoint: xy(4, 5, 4) },
    { type: 'DIMENSION', subclassMarker: 'AcDbRotatedDimension', rotationAngle: 0, handle: 'D',
      subDefinitionPoint1: xy(0, 0), subDefinitionPoint2: xy(4, 0), definitionPoint: xy(4, 1), measurement: 4, text: '4.5' },
  ] };
  const [plan] = extractCad(source, 'test.dxf', 'DXF', { beamLayer: 'CUSTOM', beamMode: 'centerlines',
    unit: 'm', elevation: '3', coordinates: 'world', story: 'Story 3' });
  assert.equal(plan.spans.length, 1);
  assert.equal(plan.source.story, 'Story 3');
  assert.equal(plan.source.elevation, 3);
  assert.equal(plan.spans[0].geometry, 4);
  assert.equal(plan.spans[0].dimensions[0].value, 4.5);
  assert.equal(plan.spans[0].confirmed, false);
  assert.equal(plan.spans[0].dimensionConflict, true);
});
