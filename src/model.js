import { columnNames, dimensions, guides, source, studyPoints, studySpans } from './sample.js';

const metersPerUnit = new Map([['m', 1], ['cm', .01], ['mm', .001], ['ft', .3048], ['in', .0254]]);
export const units = [...metersPerUnit.keys()];
const pending = () => ({ value: null, unit: null, status: 'pending', source: null });
const xy = ([x, y]) => ({ x, y });
const add = (p, q) => ({ x: p.x + q.x, y: p.y + q.y });
const sub = (p, q) => ({ x: p.x - q.x, y: p.y - q.y });
const scale = (p, s) => ({ x: p.x * s, y: p.y * s });
const cross = (p, q) => p.x * q.y - p.y * q.x;
const dot = (p, q) => p.x * q.x + p.y * q.y;
export const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const midpoint = (a, b) => scale(add(a, b), 0.5);

export function blankProject(projectSource) {
  return {
    schemaVersion: 1, source: projectSource, next: { node: 1, beam: 1, column: 1, dimension: 1 },
    nodes: [], columns: [], beams: [], references: [], guides: [],
    decisions: [], retiredBeams: [],
  };
}

export function planLengthUnit(project) {
  const unit = project.lengthUnit ?? project.source.drawingUnit;
  return metersPerUnit.has(unit) ? unit : null;
}

export function setPlanLengthUnit(project, unit) {
  if (unit === null) delete project.lengthUnit;
  else if (metersPerUnit.has(unit)) project.lengthUnit = unit;
  else throw new Error('เลือกหน่วยระยะของแปลน');
}

export function lengthInUnit(value, originalUnit, displayUnit) {
  const from = metersPerUnit.get(originalUnit);
  const to = metersPerUnit.get(displayUnit);
  if (!from || !to || originalUnit === displayUnit) return { value, unit: from ? originalUnit : null };
  return { value: Number((value * (from / to)).toPrecision(12)), unit: displayUnit };
}

export function spanLengthInUnit(length, displayUnit) {
  if (length.status === 'confirmed') return lengthInUnit(length.value, length.unit, displayUnit);
  const candidate = length.candidate;
  return candidate ? lengthInUnit(candidate.value, candidate.unitHint, displayUnit) : null;
}

const lengthFormat = new Intl.NumberFormat('en', {
  useGrouping: false, minimumFractionDigits: 2, maximumFractionDigits: 6,
});
export function formatLength({ value, unit }) {
  const amount = value > 0 && value < 1e-6 ? value.toExponential(3) : lengthFormat.format(value);
  return unit ? `${amount} ${unit}` : amount;
}

export function matchesSpanLength(length, value, unit) {
  const shown = spanLengthInUnit(length, unit);
  return !!shown && (shown.unit === null || shown.unit === unit) &&
    Math.abs(shown.value - value) <= Math.abs(shown.value) * 1e-11;
}

export function nodeById(project, id) {
  return project.nodes.find(node => node.id === id);
}

export function beamById(project, id) {
  return project.beams.find(beam => beam.id === id);
}

export function beamPoints(project, beam) {
  return [nodeById(project, beam.startNodeId), nodeById(project, beam.endNodeId)];
}

function nextId(project, kind, prefix) {
  return prefix + String(project.next[kind]++).padStart(3, '0');
}

function createNode(project, point, status, evidence) {
  const node = { id: nextId(project, 'node', 'N-'), x: point.x, y: point.y, status, evidence };
  project.nodes.push(node);
  return node;
}

export function addColumn(project, point, name = '', evidence = 'ผู้ใช้ระบุตำแหน่งบนภาพ') {
  const node = createNode(project, point, 'confirmed', { kind: 'column', description: evidence });
  attachColumn(project, node, name);
  return node;
}

function attachColumn(project, node, name) {
  const column = { id: nextId(project, 'column', 'C-'), name, nodeId: node.id };
  project.columns.push(column);
}

function draftedPointEvidence(point) {
  if (point.midpointOf) {
    return { kind: 'user-midpoint', beamId: point.midpointOf, description: `ผู้ใช้จับกึ่งกลาง ${point.midpointOf}` };
  }
  const snap = point.snapEvidence;
  if (snap?.kind === 'intersection') {
    return { ...snap, kind: 'user-intersection-position', description: 'ผู้ใช้เลือกพิกัดจุดตัด · ตรวจการเชื่อมแยก' };
  }
  if (snap?.kind === 'grid') {
    return { ...snap, kind: 'user-grid', description: `ผู้ใช้จับจุดตัดกริด ${point.grid}` };
  }
  if (snap?.kind === 'cad-vertex') {
    return { ...snap, kind: 'user-cad-vertex', description: `ผู้ใช้จับปลายเส้น CAD${snap.handle ? ` ${snap.handle}` : ''}` };
  }
  return null;
}

export function placeColumn(project, point, name = '') {
  const existing = point.id ? nodeById(project, point.id) : null;
  if (existing && project.columns.some(column => column.nodeId === existing.id)) {
    throw new Error('มีเสาที่ตำแหน่งนี้แล้ว');
  }
  const node = existing ?? createNode(project, point, 'confirmed',
    draftedPointEvidence(point) ?? { kind: 'column', description: 'ผู้ใช้ระบุตำแหน่งบนแปลน' });
  if (point.grid) node.grid = point.grid;
  attachColumn(project, node, name);
  return node;
}

export function beamMidpoints(project) {
  const nodes = new Map(project.nodes.map(node => [node.id, node]));
  return project.beams.map(beam => ({
    ...midpoint(nodes.get(beam.startNodeId), nodes.get(beam.endNodeId)), midpointOf: beam.id,
  }));
}

function createBeam(project, a, b, data = {}) {
  if (distance(a, b) < 0.01) throw new Error('ตำแหน่งต้นและปลายต้องต่างกัน');
  const beam = {
    id: nextId(project, 'beam', 'SP-'), name: '', nameStatus: 'pending',
    length: pending(), note: '', location: '', parentBeamId: null,
    ...data, startNodeId: a.id, endNodeId: b.id,
  };
  project.beams.push(beam);
  return beam;
}

export function studyProject() {
  const project = blankProject({ ...source, anchors: ['A1', 'A4', 'C1'].map(key => xy(studyPoints[key])) });
  const columnNodes = new Map();
  for (const [key, name] of Object.entries(columnNames)) {
    const node = addColumn(project, xy(studyPoints[key]), name, `อ่านสัญลักษณ์เสา ${name} ที่กริด ${key}`);
    node.grid = key;
    columnNodes.set(key, node);
  }
  project.guides = guides.map(([label, a, b]) => ({ label, a: xy(a), b: xy(b) }));
  project.references = dimensions.map(reference => ({ ...reference, a: xy(reference.a), b: xy(reference.b) }));
  for (const { a, b, name, reference, note, namePending } of studySpans) {
    const createEndpoint = key => columnNodes.get(key) ?? createNode(project, xy(studyPoints[key]), 'pending',
      { kind: 'raster-trace', description: `ตำแหน่งที่อ่านจากภาพ • ${key}` });
    const ref = project.references.find(dimension => dimension.id === reference);
    let match = 'projected-grid';
    if (a === 'A1' && b === 'A2' || a === 'A2' && b === 'A3' || a === 'A3' && b === 'A4' ||
        a === 'A4' && b === 'AE' || a === 'A1' && b === 'B1' || a === 'B1' && b === 'C1') {
      match = 'direct-grid';
    }
    createBeam(project, createEndpoint(a), createEndpoint(b), {
      name, nameStatus: namePending ? 'pending' : 'read', note, location: `${a}–${b}`,
      length: { ...pending(), source: { kind: match, referenceId: ref.id, description: ref.note },
        candidate: { value: ref.value, unitHint: ref.unitHint } },
    });
  }
  return project;
}

export function traceBeam(project, first, second, name = '') {
  if (distance(first, second) < 0.01) throw new Error('เลือกจุดปลายอีกตำแหน่งหนึ่ง');
  const endpoint = point => {
    if (point.id) return nodeById(project, point.id);
    const evidence = draftedPointEvidence(point);
    const node = createNode(project, point, evidence ? 'confirmed' : 'pending',
      evidence ?? { kind: 'user-trace', description: 'ผู้ใช้คลิกตำแหน่งบนแปลน' });
    if (point.grid) node.grid = point.grid;
    return node;
  };
  const beam = createBeam(project, endpoint(first), endpoint(second));
  if (name.trim()) setName(beam, name);
  return beam;
}

export function rasterProject(sourceInfo, detection) {
  const project = blankProject({
    ...sourceInfo, kind: 'raster', pixelScale: detection.pixelScale ?? 1, recognition: {
      method: 'axis-line-detection', columns: detection.columns.length,
      spans: detection.spans.length, truncated: detection.truncated,
    },
  });
  for (const column of detection.columns) {
    const description = column.shape === 'outline' ? 'ตำแหน่งที่ตรวจพบรูปขอบเสา' : 'ตำแหน่งที่ตรวจพบกลุ่มหมึกทึบ';
    const node = createNode(project, column, 'pending', { kind: 'raster-column', description });
    project.columns.push({ id: nextId(project, 'column', 'C-'), name: '', nodeId: node.id });
  }
  for (const span of detection.spans) {
    const description = span.paired ? 'อ่านจากเส้นขอบขนานบนภาพ' : 'อ่านจากแนวเส้นบนภาพ';
    const endpoint = point => createNode(project, point, 'pending', { kind: 'raster-beam', description });
    createBeam(project, endpoint(span.a), endpoint(span.b), {
      origin: 'raster',
      note: `${description} ตรวจชื่อ จุดปลาย และระยะจากต้นฉบับ`,
    });
  }
  return project;
}

export function cadProject(plan) {
  const { source, columns, spans, guides, dimensions, underlay, unmatchedLabels } = plan;
  const project = blankProject({ ...source, recognition: { columns: columns.length, spans: spans.length } });
  project.cadUnderlay = underlay;
  project.cadAnnotations = unmatchedLabels.map(label => ({ ...label, status: 'pending' }));
  project.cadOutlines = (plan.unmatchedEdges ?? []).map(edge => ({ ...edge, status: 'pending' }));
  project.guides = guides;
  project.references = dimensions.map(dimension => ({
    id: `CAD-${dimension.handle}`, a: dimension.a, b: dimension.b,
    value: dimension.value, unitHint: source.drawingUnit, handle: dimension.handle,
    note: `เส้นบอกระยะ CAD ${dimension.handle}`,
  }));
  const columnNodes = new Map();
  for (const col of columns) {
    const node = addColumn(project, col, '', `ตำแหน่งเสาจากเลเยอร์เสา · CAD ${col.handle}`);
    node.grid = col.grid;
    Object.assign(node.evidence, { kind: 'cad-column', handle: col.handle, definitionHandle: col.definitionHandle ?? null });
    Object.assign(project.columns.at(-1), { width: col.width, depth: col.height,
      unit: source.drawingUnit, cadHandle: col.handle });
    columnNodes.set(col.handle, node);
  }
  const endpoint = (end, span) => columnNodes.get(end.column) ??
    createNode(project, end.point, 'pending', { kind: 'cad-endpoint', handles: span.handles,
      description: end.abuts ? 'กึ่งกลางแนวที่มาบรรจบจาก CAD · ตรวจจุดรองรับ' : 'กึ่งกลางปลายขอบคานจาก CAD' });
  const unitEvidence = source.drawingUnit
    ? `หน่วย ${source.drawingUnit} จาก ${source.unitEvidence}` : 'รอยืนยันหน่วยจากแบบ';
  for (const span of spans) {
    const [a, b] = [endpoint(span.a, span), endpoint(span.b, span)];
    const referenceId = span.dimensionHandle ? `CAD-${span.dimensionHandle}` : null;
    const kind = span.dimensionConflict ? 'cad-conflict' : span.dimensionHandle
      ? (span.projectedDimension ? 'cad-projected' : 'cad-dimension') : 'cad-coordinates';
    const description = span.dimensionHandle
      ? `CAD ${span.dimensionHandle} · ${unitEvidence}` :
      `${span.confirmed ? 'กึ่งกลางเสาถึงกึ่งกลางเสา' : 'กึ่งกลางแนวขอบคาน'} · ${unitEvidence}${span.dimensionConflict ? ' · ระยะกำกับไม่สอดคล้องกัน' : ''}`;
    createBeam(project, a, b, { measurements: {
        axis: { value: span.geometry, unit: span.unit }, dimensions: span.dimensions ?? [],
        conflict: Boolean(span.dimensionConflict),
      }, name: span.name, nameStatus: span.nameStatus, origin: 'cad',
      location: '', cadHandles: span.handles, labelHandles: span.labelHandles, labelEvidence: span.labelEvidence, width: span.width,
      note: `แนวคาน CAD ${span.handles.join(', ')}${span.labelHandles.length ? ` · ป้าย ${span.labelHandles.join(', ')}` : ''}${span.labelEvidence?.some(label => label.placement === 'repeated-side') ? ' · จับคู่จากตำแหน่งป้ายข้างคานที่วางรูปแบบเดียวกัน' : ''}`,
      length: { ...pending(), status: span.confirmed ? 'confirmed' : 'pending',
        value: span.confirmed ? span.value : null, unit: span.confirmed ? span.unit : null,
        ...(span.confirmed ? {} : { candidate: { value: span.value, unitHint: span.unit } }),
        source: { kind, referenceId, geometryValue: span.geometry, description } },
    });
  }
  return project;
}

export function resolveCadAnnotation(project, handle, beamId) {
  const label = project.cadAnnotations?.find(item => item.handle === handle && item.status === 'pending');
  if (!label) throw new Error('ป้ายนี้ได้รับการตรวจแล้ว');
  if (beamId) {
    const beam = beamById(project, beamId);
    if (!beam) throw new Error('เลือกช่วงคานที่ต้องการกำหนดชื่อ');
    setName(beam, label.name);
    beam.labelHandles = [...new Set([...(beam.labelHandles ?? []), label.handle])];
  }
  label.status = beamId ? 'assigned' : 'dismissed';
  label.beamId = beamId || null;
}

export function dismissCadOutline(project, id) {
  const edge = project.cadOutlines?.find(item => item.id === id && item.status === 'pending');
  if (!edge) throw new Error('แนวนี้ได้รับการตรวจแล้ว');
  edge.status = 'reviewed';
}

export function confirmRasterColumn(project, id, { x, y, name }) {
  const column = project.columns.find(item => item.id === id);
  const node = nodeById(project, column?.nodeId);
  if (node?.status !== 'pending' || node.evidence.kind !== 'raster-column') throw new Error('เสานี้ได้รับการตรวจแล้ว');
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('ระบุพิกัดเสาให้ครบ');
  const { width, height } = project.source.imageSize ?? {};
  if (x < 0 || y < 0 || x >= width || y >= height) throw new Error('ตำแหน่งเสาต้องอยู่ในภาพ');
  Object.assign(node, { x, y, status: 'confirmed', evidence: { kind: 'column', description: 'ผู้ใช้ยืนยันตำแหน่งเสาจากภาพ' } });
  column.name = name.trim();
}

export function discardRasterCandidate(project, id) {
  const beam = beamById(project, id);
  const column = project.columns.find(item => item.id === id);
  const point = nodeById(project, column?.nodeId);
  if (beam) project.beams = project.beams.filter(item => item !== beam);
  else if (point) {
    project.columns = project.columns.filter(item => item !== column);
    point.status = 'pending';
    point.evidence = { kind: 'removed-column', description: 'ตำแหน่งรองรับหลังนำเสาออก รอตรวจ', previous: point.evidence };
  } else throw new Error('เลือกคานหรือเสาที่อ่านจากภาพเพื่อเอาออก');
  unusedNodes(project);
}

// A one-click span is offered only between adjacent confirmed points.
export function quickSpans(project) {
  const points = project.nodes.filter(node => node.status === 'confirmed');
  const existing = project.beams.map(beam => beamPoints(project, beam));
  const pairs = new Map();
  const tolerance = project.source.snapTolerance ?? 2 * (project.source.pixelScale ?? 1);
  const [origin, across, down] = project.source.anchors ?? [];
  const direction = (point, fallback) => {
    const length = origin && point ? distance(origin, point) : 0;
    return length > tolerance ? scale(sub(point, origin), 1 / length) : fallback;
  };
  const horizontal = direction(across, { x: 1, y: 0 });
  const vertical = direction(down, { x: 0, y: 1 });
  for (const start of points) {
    const nearest = new Map();
    for (const end of points) {
      if (start === end) continue;
      const offset = sub(end, start);
      const xAligned = Math.abs(cross(horizontal, offset)) <= Math.abs(cross(vertical, offset));
      const axis = xAligned ? horizontal : vertical;
      const along = dot(axis, offset);
      if (Math.abs(along) < tolerance || Math.abs(cross(axis, offset)) > Math.abs(along) * .105) continue;
      const key = (xAligned ? 'x' : 'y') + Math.sign(along);
      if (!nearest.has(key) || distance(start, end) < distance(start, nearest.get(key))) {
        nearest.set(key, end);
      }
    }
    for (const [directionKey, end] of nearest) {
      const [a, b] = directionKey.endsWith('-1') ? [end, start] : [start, end];
      const key = `${a.id}/${b.id}`;
      if (pairs.has(key)) pairs.get(key).adjacent = true;
      else pairs.set(key, { a, b, adjacent: false });
    }
  }
  const available = [];
  for (const { a, b, adjacent } of pairs.values()) {
    if (!adjacent) continue;
    const size = distance(a, b);
    const axis = scale(sub(b, a), 1 / size);
    const covered = existing.some(([c, d]) => {
      const cRelative = sub(c, a);
      const dRelative = sub(d, a);
      if (Math.max(Math.abs(cross(axis, cRelative)), Math.abs(cross(axis, dRelative))) > tolerance) return false;
      const lo = Math.min(dot(axis, cRelative), dot(axis, dRelative));
      const hi = Math.max(dot(axis, cRelative), dot(axis, dRelative));
      return Math.min(hi, size) - Math.max(lo, 0) > tolerance;
    });
    if (!covered) available.push([a, b]);
  }
  return available;
}

export function editStructuralPoint(project, id, { x, y, name, columnId }) {
  const node = nodeById(project, id);
  if (!node || !Number.isFinite(x) || !Number.isFinite(y)) throw new Error('ตรวจพิกัดจุดโครงสร้าง');
  const column = project.columns.find(item => item.id === columnId && item.nodeId === id);
  if (columnId && !column) throw new Error('เลือกเสาอีกครั้ง');
  const moved = node.x !== x || node.y !== y;
  const beams = project.beams.filter(beam => beam.startNodeId === id || beam.endNodeId === id);
  if (moved && beams.some(beam => distance({ x, y }, beamPoints(project, beam).find(end => end.id !== id)) < .01)) {
    throw new Error('พิกัดนี้จะทำให้คานมีความยาวเป็นศูนย์');
  }
  if (project.source.imageSize && (x < 0 || y < 0 ||
      x >= project.source.imageSize.width || y >= project.source.imageSize.height)) throw new Error('ตำแหน่งต้องอยู่ในภาพ');
  if (moved || node.status === 'pending') {
    node.evidence = { kind: column ? 'column' : 'user-junction', description: 'ผู้ใช้ตรวจและบันทึกพิกัด', previous: node.evidence };
  }
  Object.assign(node, { x, y, status: 'confirmed' });
  if (column) column.name = name.trim();
  if (moved) {
    delete node.grid;
    for (const beam of beams) invalidateBeamGeometry(project, beam);
  }
  return node;
}

function invalidateBeamGeometry(project, beam) {
  beam.previousLength = beam.length;
  beam.length = pending();
  if (beam.measurements) {
    beam.measurements = { ...beam.measurements, axis: { value: distance(...beamPoints(project, beam)),
      unit: project.source.drawingUnit ?? null }, conflict: false, referenceNeedsReview: true };
  }
  beam.location = '';
}

export function setName(beam, name) {
  const value = name.trim();
  if (!value) throw new Error('กรอกชื่อคาน');
  beam.name = value;
  beam.nameStatus = 'confirmed';
}

export function setLength(beam, value, unit, description, useReference) {
  if (!Number.isFinite(value) || value <= 0 || !units.includes(unit)) throw new Error('ระบุระยะเป็นจำนวนบวกและเลือกหน่วย');
  const { candidate, source } = beam.length;
  const original = !beam.measurements?.conflict && useReference && beam.length.status === 'pending' && matchesSpanLength(beam.length, value, unit) && source;
  if (!original && !description.trim()) throw new Error('ระบุที่มาของระยะที่กรอก');
  beam.length = {
    value, unit, status: 'confirmed', candidate,
    source: original ? source : { kind: 'user', description: description.trim(), previousSource: source },
  };
}

function unusedNodes(project) {
  const ids = new Set(project.columns.map(column => column.nodeId));
  for (const beam of project.beams) {
    ids.add(beam.startNodeId);
    ids.add(beam.endNodeId);
  }
  project.nodes = project.nodes.filter(node => ids.has(node.id));
}

export function updateEndpoint(project, beam, side, point) {
  const key = side === 'start' ? 'startNodeId' : 'endNodeId';
  const other = nodeById(project, side === 'start' ? beam.endNodeId : beam.startNodeId);
  const previous = nodeById(project, beam[key]);
  const existing = point.id ? nodeById(project, point.id) : null;
  const target = existing ?? point;
  if (!Number.isFinite(target.x) || !Number.isFinite(target.y) || distance(target, other) < 0.01) {
    throw new Error('ตรวจพิกัดอีกครั้ง จุดต้นและจุดปลายต้องต่างกัน');
  }
  if (existing) {
    beam[key] = existing.id;
    // A user explicitly chose this structural point as the endpoint.
    if (existing.status === 'pending') existing.status = 'confirmed';
  } else if (distance(target, previous) < 0.01) {
    previous.status = 'confirmed';
    if (!['column', 'cad-column'].includes(previous.evidence.kind)) previous.evidence = { kind: 'user', description: 'ผู้ใช้ยืนยันตำแหน่งปลายคาน' };
  } else {
    beam[key] = createNode(project, target, 'confirmed', { kind: 'user', description: 'ผู้ใช้แก้พิกัดปลายคาน' }).id;
  }
  if (distance(target, previous) >= 0.01) {
    invalidateBeamGeometry(project, beam);
  }
  unusedNodes(project);
}

// Find crossings and near endpoint touches in image coordinates, without merging any nodes.
function intersection(a, b, c, d, tolerance) {
  const r = sub(b, a);
  const s = sub(d, c);
  const denominator = cross(r, s);
  const rLength = distance(a, b);
  const sLength = distance(c, d);
  if (Math.abs(denominator) < rLength * sLength * 1e-7) {
    const pairs = [[a, c], [a, d], [b, c], [b, d]];
    const touch = pairs.find(([p, q]) => distance(p, q) <= tolerance);
    return touch ? midpoint(...touch) : null;
  }
  const delta = sub(c, a);
  const t = cross(delta, s) / denominator;
  const u = cross(delta, r) / denominator;
  if (t < -tolerance / rLength || t > 1 + tolerance / rLength ||
      u < -tolerance / sLength || u > 1 + tolerance / sLength) return null;
  return add(a, scale(r, t));
}

export function crossings(project) {
  const items = [];
  const tolerance = project.source.snapTolerance ?? (project.source.coordinateUnit === 'px' ? 2.8 * (project.source.pixelScale ?? 1) : 1e-6);
  const nodes = new Map(project.nodes.map(node => [node.id, node]));
  for (const [index, first] of project.beams.entries()) {
    for (let j = index + 1; j < project.beams.length; j++) {
      const second = project.beams[j];
      const ids = [first.startNodeId, first.endNodeId, second.startNodeId, second.endNodeId];
      if (new Set(ids).size < ids.length) continue;
      const points = ids.map(id => nodes.get(id));
      const position = intersection(...points, tolerance);
      if (!position) continue;
      const beamIds = [first.id, second.id];
      const id = beamIds.join('/');
      const signature = JSON.stringify(points.map(point => [point.x, point.y]));
      const decision = project.decisions.find(item => item.id === id && item.signature === signature);
      if (!decision) items.push({ id, beamIds, signature, position, tolerance });
    }
  }
  return items;
}

function geometryIssues(project) {
  const tolerance = project.source.snapTolerance ?? (project.source.coordinateUnit === 'px' ? 2.8 : .008);
  const beams = project.beams.map(beam => ({ beam, ends: beamPoints(project, beam) }));
  const issues = [];
  for (const [index, first] of beams.entries()) {
    for (const second of beams.slice(index + 1)) {
      const [a, b] = first.ends, [c, d] = second.ends;
      const same = (distance(a, c) <= tolerance && distance(b, d) <= tolerance) ||
        (distance(a, d) <= tolerance && distance(b, c) <= tolerance);
      const ids = [first.beam.id, second.beam.id];
      if (same) {
        issues.push({ kind: 'duplicate', id: `duplicate:${ids.join('/')}`, beamIds: ids, position: midpoint(a, b) });
        continue;
      }
      // A gap is reviewed only when an endpoint is close to another segment without touching it.
      const near = (item, target) => {
        const [p, q] = target.ends;
        const axis = sub(q, p);
        for (const [i, end] of item.ends.entries()) {
          const t = dot(sub(end, p), axis) / dot(axis, axis);
          const projection = add(p, scale(axis, Math.max(0, Math.min(1, t))));
          const gap = distance(end, projection);
          if (gap <= tolerance || gap > tolerance * 4) continue;
          const endpoint = i === 0 ? 'start' : 'end';
          issues.push({ kind: 'gap', id: `gap:${item.beam.id}/${target.beam.id}:${endpoint}`,
            beamIds: ids, beamId: item.beam.id, endpoint, position: end, target: projection, gap });
        }
      };
      near(first, second);
      near(second, first);
    }
  }
  return issues;
}

export function reviewItems(project) {
  const crossingsByPosition = new Map();
  for (const item of crossings(project)) {
    const { x, y } = item.position;
    const key = `${Math.round(x / item.tolerance)},${Math.round(y / item.tolerance)}`;
    if (!crossingsByPosition.has(key)) crossingsByPosition.set(key, []);
    crossingsByPosition.get(key).push(item);
  }
  const items = Array.from(crossingsByPosition.values(), pairs => ({
    id: pairs[0].id, kind: 'crossing', position: pairs[0].position, pairs,
  }));
  items.push(...geometryIssues(project));

  for (const label of project.cadAnnotations ?? []) {
    if (label.status === 'pending') items.push({ id: `${label.handle}:annotation`, kind: 'annotation',
      position: label.point, handle: label.handle, name: label.name });
  }
  for (const edge of project.cadOutlines ?? []) {
    if (edge.status === 'pending') items.push({ ...edge, kind: 'outline', position: midpoint(edge.a, edge.b) });
  }
  for (const column of project.columns) {
    const node = nodeById(project, column.nodeId);
    if (node.status === 'pending' && node.evidence.kind === 'raster-column') {
      items.push({ id: `${column.id}:column`, kind: 'column', position: node, columnId: column.id });
    }
  }
  for (const beam of project.beams) {
    const [a, b] = beamPoints(project, beam);
    if (beam.nameStatus === 'pending') items.push({ id: `${beam.id}:name`, kind: 'name', position: midpoint(a, b), beamId: beam.id });
    if (beam.length.status === 'pending') items.push({ id: `${beam.id}:length`,
      kind: beam.measurements?.conflict ? 'conflict' : 'length', position: midpoint(a, b), beamId: beam.id });
    for (const [side, node] of [['start', a], ['end', b]]) {
      if (node.status === 'pending') items.push({ id: `${beam.id}:${side}`, kind: side, position: node, beamId: beam.id });
    }
  }
  return items;
}

export function decideCrossing(project, item, connect) {
  if (!connect) {
    project.decisions.push({ ...item, result: 'separate' });
    return item.beamIds[0];
  }
  const beams = item.beamIds.map(id => beamById(project, id));
  const nearEndpoints = beams.flatMap(beam => beamPoints(project, beam))
    .filter(node => distance(node, item.position) <= item.tolerance);
  const knownColumns = project.columns.map(column => nodeById(project, column.nodeId))
    .filter(node => node.status === 'confirmed' && distance(node, item.position) <= item.tolerance);
  const supported = [...new Map([...knownColumns, ...nearEndpoints.filter(node => node.evidence.kind === 'column' ||
    node.evidence.kind === 'user-junction' || project.beams.filter(beam =>
      beam.startNodeId === node.id || beam.endNodeId === node.id).length > 1)].map(node => [node.id, node])).values()];
  if (supported.length > 1) throw new Error('ทั้งสองปลายมีจุดโครงสร้างที่ยืนยันไว้คนละจุด กรุณาตรวจตำแหน่งก่อนเชื่อม');
  const position = supported[0] ?? nearEndpoints[0] ?? item.position;
  const changes = beams.map(beam => {
    const [a, b] = beamPoints(project, beam);
    const start = distance(a, item.position);
    const end = distance(b, item.position);
    const side = Math.min(start, end) > item.tolerance ? null : start <= end ? 'start' : 'end';
    if (distance(position, side === 'start' ? b : a) < 0.01 ||
        !side && distance(position, b) < 0.01) throw new Error('จุดเชื่อมจะทำให้ช่วงคานมีความยาวเป็นศูนย์');
    return { beam, a, b, side };
  });
  const joint = supported[0] ?? createNode(project, position, 'confirmed',
    { kind: 'user-junction', description: 'ผู้ใช้ยืนยันจุดเชื่อม' });
  const replacements = [];
  for (const { beam, a, b, side } of changes) {
    if (side) {
      updateEndpoint(project, beam, side, joint);
      replacements.push(beam.id);
      continue;
    }
    project.retiredBeams.push({ ...beam, retiredEndpoints: [{ ...a }, { ...b }] });
    project.beams = project.beams.filter(entry => entry.id !== beam.id);
    for (const [first, second] of [[a, joint], [joint, b]]) {
      const replacement = createBeam(project, first, second, {
        name: beam.name, nameStatus: beam.nameStatus, length: pending(), parentBeamId: beam.id,
        ...(beam.cadHandles ? { cadHandles: beam.cadHandles, labelHandles: beam.labelHandles,
          measurements: { axis: { value: distance(first, second), unit: project.source.drawingUnit },
            dimensions: [], conflict: false, referenceNeedsReview: true } } : {}),
        note: `แยกช่วงจาก ${beam.id} หลังยืนยันจุดเชื่อม ตรวจระยะสำหรับช่วงใหม่`,
      });
      replacements.push(replacement.id);
    }
  }
  project.decisions.push({ ...item, result: 'connected', nodeId: joint.id, replacementBeamIds: replacements });
  unusedNodes(project);
  return replacements[0];
}

export function addReference(project, a, b, value, unit, note) {
  if (distance(a, b) < 1 || !Number.isFinite(value) || value <= 0 || !units.includes(unit) || !note.trim()) {
    throw new Error('เลือกพิกัดสองตำแหน่ง ระบุระยะ หน่วย และที่มาของระยะอ้างอิง');
  }
  const reference = { id: nextId(project, 'dimension', 'REF-'), a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y },
    value, unitHint: unit, note: note.trim(), calibration: true };
  project.references.push(reference);
  return reference;
}

export function setRasterScale(project, reference) {
  if (project.source.coordinateUnit !== 'px') throw new Error('เทียบสเกลใช้กับแปลนภาพ');
  const meters = lengthInUnit(reference.value, reference.unitHint, 'm').value;
  const metersPerPixel = meters / distance(reference.a, reference.b);
  if (!(metersPerPixel > 0 && Number.isFinite(metersPerPixel))) throw new Error('ตรวจสเกลและหน่วยอีกครั้ง');
  project.calibration = { referenceId: reference.id, metersPerPixel };
  for (const beam of project.beams) {
    const value = distance(...beamPoints(project, beam)) * metersPerPixel;
    const prior = [...(beam.measurements?.dimensions ?? (beam.length.candidate && beam.length.source?.referenceId &&
      beam.length.source.kind !== 'pixel-calibration'
      ? [{ handle: beam.length.source.referenceId, value: beam.length.candidate.value, unit: beam.length.candidate.unitHint }] : []))];
    const confirmed = beam.length.status === 'confirmed';
    if (confirmed && Math.abs(lengthInUnit(beam.length.value, beam.length.unit, 'm').value - value) > .025) {
      prior.push({ handle: 'ระยะยืนยันเดิม', value: beam.length.value, unit: beam.length.unit });
      beam.previousLength = beam.length;
    }
    const conflict = prior.some(item => item.unit && Math.abs(lengthInUnit(item.value, item.unit, 'm').value - value) > .025);
    beam.measurements = { axis: { value, unit: 'm' }, dimensions: prior, conflict };
    if (confirmed && !conflict) continue;
    beam.length = { ...pending(), candidate: { value, unitHint: 'm' }, source: {
      kind: conflict ? 'cad-conflict' : 'pixel-calibration', referenceId: reference.id, description: reference.note,
    } };
  }
}

export function analysisExport(project) {
  const calibration = project.calibration;
  const factor = metersPerUnit.get(project.source.drawingUnit) ??
    (project.source.coordinateUnit === 'px' ? calibration?.metersPerPixel : null);
  const issues = reviewItems(project);
  const globalIssue = issues.some(item => ['outline', 'annotation'].includes(item.kind));
  const blocked = new Map();
  for (const issue of issues) {
    const ids = issue.pairs ? issue.pairs.flatMap(pair => pair.beamIds) :
      issue.beamIds ?? (issue.beamId ? [issue.beamId] : []);
    for (const id of ids) {
      if (!blocked.has(id)) blocked.set(id, new Set());
      blocked.get(id).add(issue.kind);
    }
  }
  const nodes = new Set();
  const omitted = [];
  const beams = [];
  for (const beam of project.beams) {
    const reasons = [...(blocked.get(beam.id) ?? [])];
    if (!(factor > 0 && Number.isFinite(factor))) reasons.push('unverified-scale');
    if (!beam.name || beam.nameStatus === 'pending') reasons.push('unverified-name');
    if (beam.length.status !== 'confirmed' || !metersPerUnit.has(beam.length.unit)) reasons.push('unverified-length');
    if (beamPoints(project, beam).some(node => node.status !== 'confirmed')) reasons.push('unverified-joint');
    if (reasons.length) {
      omitted.push({ id: beam.id, reasons: [...new Set(reasons)] });
      continue;
    }
    nodes.add(beam.startNodeId);
    nodes.add(beam.endNodeId);
    beams.push({ id: beam.id, name: beam.name, startNodeId: beam.startNodeId, endNodeId: beam.endNodeId,
      length: lengthInUnit(beam.length.value, beam.length.unit, 'm').value, evidence: beam.length.source,
      cadHandles: beam.cadHandles ?? [] });
  }
  const coordinates = project.source.importOptions?.coordinates === 'world' ? 'cad-global-y-up' : 'local-x-right-y-up';
  return { schema: 'beamplan-analysis-2d/v1', units: 'm', coordinates,
    source: project.source, calibration: calibration ?? null, partial: omitted.length > 0 || globalIssue,
    nodes: project.nodes.filter(node => nodes.has(node.id)).map(node => ({
      id: node.id, x: node.x * factor, y: -node.y * factor, evidence: node.evidence,
    })),
    columns: project.columns.filter(column => nodes.has(column.nodeId)).map(({ id, nodeId, name }) => ({ id, nodeId, name })),
    beams, omitted,
    pendingSourceItems: issues.filter(item => ['outline', 'annotation', 'column'].includes(item.kind)).map(({ id, kind }) => ({ id, kind })),
  };
}

export function estimateLength(project, beam, reference) {
  const [a, b] = beamPoints(project, beam);
  const ratio = Math.min(distance(a, b) / distance(reference.a, reference.b), 1e6);
  if (!Number.isFinite(ratio) || ratio >= 1e6) throw new Error('ตรวจพิกัดของระยะอ้างอิง');
  const alignment = Math.abs(dot(sub(b, a), sub(reference.b, reference.a)) / (distance(a, b) * distance(reference.a, reference.b)));
  if (alignment < 0.98) throw new Error('แนวคานและแนวเทียบมาตราส่วนต้องขนานกันโดยประมาณ');
  beam.previousLength = beam.length;
  beam.length = {
    ...pending(), candidate: { value: Number((ratio * reference.value).toPrecision(5)), unitHint: reference.unitHint },
    source: { kind: 'pixel-calibration', referenceId: reference.id, description: reference.note,
      formula: 'ระยะพิกเซลช่วงคาน ÷ ระยะพิกเซลอ้างอิง × ระยะที่ทราบ' },
  };
}

export function alignStudy(project, targets) {
  const anchors = project.source.anchors;
  const [a, b, c] = anchors;
  const [origin, right, down] = targets;
  const u = sub(b, a);
  const v = sub(c, a);
  const newU = sub(right, origin);
  const newV = sub(down, origin);
  const determinant = cross(u, v);
  if (cross(newU, newV) < distance(origin, right) * distance(origin, down) * 0.15 ||
      distance(origin, right) < 15 || distance(origin, down) < 15) {
    throw new Error('จุดอ้างอิงไม่ถูกลำดับ ให้คลิก A1 → A4 → C1 ใหม่');
  }
  const transform = point => {
    const offset = sub(point, a);
    return add(origin, add(scale(newU, cross(offset, v) / determinant), scale(newV, cross(u, offset) / determinant)));
  };
  for (const node of project.nodes) Object.assign(node, transform(node));
  for (const beam of project.retiredBeams) {
    for (const node of beam.retiredEndpoints ?? []) Object.assign(node, transform(node));
  }
  for (const line of [...project.references, ...project.guides]) {
    line.a = transform(line.a);
    line.b = transform(line.b);
  }
  for (const decision of project.decisions) {
    decision.position = transform(decision.position);
    const points = JSON.parse(decision.signature).map(pair => transform(xy(pair)));
    decision.signature = JSON.stringify(points.map(point => [point.x, point.y]));
  }
  const pixelScale = project.source.pixelScale ?? 1;
  project.source.pixelScale = pixelScale * Math.sqrt(cross(newU, newV) / determinant);
  project.source.anchors = targets;
  project.source.registration = 'user-affine';
}

export function readProject(value) {
  const { source: origin, nodes, beams, columns, next, schemaVersion } = value ?? {};
  const isPoint = point => Number.isFinite(point?.x) && Number.isFinite(point?.y);
  const records = (list, max = 3000) => Array.isArray(list) && list.length <= max && list.every(entry => entry && typeof entry === 'object');
  const unique = list => new Set(list.map(entry => entry.id)).size === list.length;
  if (schemaVersion !== 1 || !origin || typeof origin.name !== 'string' || !next ||
      (value.lengthUnit != null && !metersPerUnit.has(value.lengthUnit)) ||
      !['node','beam','column','dimension'].every(key => Number.isSafeInteger(next[key]) && next[key] > 0) ||
      ![nodes, columns, value.references, value.guides, value.decisions, value.retiredBeams].every(list => records(list)) ||
      !records(beams, 1200) ||
      ![nodes, beams, columns].every(list => unique(list) && list.every(record => typeof record.id === 'string')) ||
      !nodes.every(node => isPoint(node) && node.evidence && typeof node.evidence.description === 'string') ||
      !beams.every(beam => typeof beam.name === 'string' && beam.length && ['pending','confirmed'].includes(beam.length.status) &&
        (beam.length.candidate == null || (Number.isFinite(beam.length.candidate.value) && beam.length.candidate.value > 0 &&
          (beam.length.candidate.unitHint == null || units.includes(beam.length.candidate.unitHint)))) &&
        (beam.length.status !== 'confirmed' || Number.isFinite(beam.length.value) && beam.length.value > 0 && units.includes(beam.length.unit)) &&
        nodeById(value, beam.startNodeId) && nodeById(value, beam.endNodeId) && distance(...beamPoints(value, beam)) > 0) ||
      !columns.every(column => nodeById(value, column.nodeId)) ||
      ![...value.references, ...value.guides].every(line => isPoint(line.a) && isPoint(line.b) &&
        ((line.lineA == null && line.lineB == null) || (isPoint(line.lineA) && isPoint(line.lineB))))) {
    throw new Error('ไฟล์โครงการไม่ตรงกับโครงสร้างข้อมูลรุ่น 1');
  }
  const validLabel = label => typeof label.name === 'string' && typeof label.handle === 'string' &&
    isPoint(label.point) && Number.isFinite(label.rotation);
  if ((value.cadUnderlay && (!records(value.cadUnderlay.segments) || !records(value.cadUnderlay.labels) ||
      !value.cadUnderlay.segments.every(edge => isPoint(edge.a) && isPoint(edge.b)) ||
      !value.cadUnderlay.labels.every(validLabel))) ||
      (value.cadAnnotations && (!records(value.cadAnnotations) || !value.cadAnnotations.every(validLabel))) ||
      (value.cadOutlines && (!records(value.cadOutlines) || !unique(value.cadOutlines) ||
        !value.cadOutlines.every(edge => typeof edge.id === 'string' && typeof edge.handle === 'string' &&
          isPoint(edge.a) && isPoint(edge.b) && ['pending', 'reviewed'].includes(edge.status))))) {
    throw new Error('ข้อมูลต้นฉบับ CAD ในไฟล์โครงการไม่สมบูรณ์');
  }
  for (const [kind, prefix, list] of [['node', 'N-', nodes], ['beam', 'SP-', [...beams, ...value.retiredBeams]],
    ['column', 'C-', columns], ['dimension', 'REF-', value.references]]) {
    for (const entry of list) {
      if (typeof entry.id === 'string' && entry.id.startsWith(prefix)) {
        next[kind] = Math.max(next[kind], Number(entry.id.slice(prefix.length)) + 1 || 1);
      }
    }
  }
  return value;
}
