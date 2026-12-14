const beamLayer = /^(?:s[-_])?(?:beam|beams|คาน)$/i;
const columnLayer = /^(?:s[-_])?(?:co|col|cols|column|columns|เสา)$/i;
const gridLayer = /^(?:s[-_])?(?:gl|grid|grids|axis)$/i;
const beamName = /^(?:[A-Z]{0,3}B[- ]?\d+[A-Z]?)$/i;
const unitCodes = { 1: ['in', .0254], 2: ['ft', .3048], 4: ['mm', .001], 5: ['cm', .01], 6: ['m', 1] };
const finite = p => Number.isFinite(p?.x) && Number.isFinite(p?.y);
const layer = e => e.layer?.trim() ?? '';
const clean = value => String(value ?? '').replace(/\\[A-Za-z][^;{}]*;|[{}]/g, '').trim();
const textPoint = e => e.insertionPoint ?? (e.halign && finite(e.endPoint) ? e.endPoint : e.startPoint);
const round = n => Number(n.toFixed(8));
const length = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const center = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const overlap = (a, b) => Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo);

function bounds(points) {
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const { x, y } of points) {
    box.minX = Math.min(box.minX, x);
    box.maxX = Math.max(box.maxX, x);
    box.minY = Math.min(box.minY, y);
    box.maxY = Math.max(box.maxY, y);
  }
  return box;
}

function inside(point, box, pad = 0) {
  return finite(point) && point.x >= box.minX - pad && point.x <= box.maxX + pad &&
    point.y >= box.minY - pad && point.y <= box.maxY + pad;
}

function segments(entity) {
  const vertices = entity.type === 'LINE' ? [entity.startPoint, entity.endPoint] :
    entity.type === 'LWPOLYLINE' ? entity.vertices : [];
  if (!vertices?.length || !vertices.every(finite)) return [];
  const edges = [];
  const closed = entity.type === 'LWPOLYLINE' && (entity.flag & 513);
  for (let i = 0; i < vertices.length - (closed ? 0 : 1); i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % vertices.length];
    if (!a.bulge && length(a, b) > 1e-8) edges.push({ a, b, handle: entity.handle });
  }
  return edges;
}

function axisSegment({ a, b, handle }, tolerance) {
  const horizontal = Math.abs(a.y - b.y) <= tolerance;
  if (!horizontal && Math.abs(a.x - b.x) > tolerance) return null;
  const [along, across] = horizontal ? ['x', 'y'] : ['y', 'x'];
  return { along, across, lo: Math.min(a[along], b[along]), hi: Math.max(a[along], b[along]),
    offset: (a[across] + b[across]) / 2, handles: [handle] };
}

function regions(edges, limit) {
  const groups = [];
  for (const edge of edges) {
    const box = bounds([edge.a, edge.b]);
    const adjacent = groups.filter(group => {
      const other = group.box;
      return box.minX <= other.maxX + limit && box.maxX >= other.minX - limit &&
        box.minY <= other.maxY + limit && box.maxY >= other.minY - limit;
    });
    const all = [edge, ...adjacent.flatMap(group => group.edges)];
    for (const group of adjacent) groups.splice(groups.indexOf(group), 1);
    groups.push({ edges: all, box: bounds(all.flatMap(item => [item.a, item.b])) });
  }
  return groups;
}

function rectangles(entities, isColumn, explicit) {
  return entities.flatMap(e => {
    if (!isColumn(e) || e.type !== 'LWPOLYLINE' || !(e.flag & 513) ||
        e.vertices?.length !== 4 || e.vertices.some(p => !finite(p) || p.bulge)) return [];
    const [a, b, c, d] = e.vertices;
    const width = length(a, b), height = length(b, c);
    if (!(width > 0 && height > 0) || (!explicit && !(width / height > .4 && width / height < 2.5)) ||
        Math.abs(length(c, d) - width) > width * .001 || Math.abs(length(d, a) - height) > height * .001 ||
        Math.abs((b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y)) > width * height * .001) return [];
    return [{ ...center(a, c), width, height, corners: e.vertices, handle: e.handle }];
  });
}

function blockPoint(insert, block, point) {
  const x = (point.x - (block.basePoint?.x ?? 0)) * (insert.xScale ?? 1);
  const y = (point.y - (block.basePoint?.y ?? 0)) * (insert.yScale ?? 1);
  const c = Math.cos(insert.rotation ?? 0);
  const s = Math.sin(insert.rotation ?? 0);
  return { x: insert.insertionPoint.x + c * x - s * y, y: insert.insertionPoint.y + s * x + c * y };
}

function columnCandidates(entities, blocks, box, meter, isColumn, overridden, unit) {
  const items = rectangles(entities, isColumn, overridden);
  for (const e of entities) {
    if (e.type !== 'INSERT' || !inside(e.insertionPoint, box, 1 / meter)) continue;
    const block = blocks.get(e.name);
    if (!block) continue;
    for (const shape of rectangles(block.entities ?? [], overridden && isColumn(e) ? child => isColumn(child) || layer(child) === '0' : isColumn, overridden)) {
      const p = blockPoint(e, block, shape);
      items.push({ ...shape, ...p, handle: e.handle, definitionHandle: shape.handle,
        corners: shape.corners.map(point => blockPoint(e, block, point)),
        width: shape.width * Math.abs(e.xScale ?? 1), height: shape.height * Math.abs(e.yScale ?? 1) });
    }
  }
  const padding = unit ? .4 / meter : Math.max(.4, Math.max(box.maxX - box.minX, box.maxY - box.minY) * .025);
  return items.filter((col, i) => inside(col, box, padding) &&
    (overridden || (Math.min(col.width, col.height) * meter >= .08 && Math.max(col.width, col.height) * meter <= 1.4)) &&
    !items.slice(0, i).some(other => inside(other, box, padding) && length(col, other) * meter < .015));
}

function mergeRuns(runs, tolerance) {
  const merged = [];
  for (const run of runs.sort((a, b) => a.lo - b.lo)) {
    const match = merged.find(other => other.along === run.along && Math.abs(other.offset - run.offset) <= tolerance &&
      overlap(other, run) >= -tolerance);
    if (!match) merged.push({ ...run, handles: [...run.handles] });
    else {
      match.lo = Math.min(match.lo, run.lo);
      match.hi = Math.max(match.hi, run.hi);
      match.handles = [...new Set([...match.handles, ...run.handles])];
    }
  }
  return merged;
}

function unmatchedBeamEdges(edges, pairs, meter) {
  return edges.flatMap((edge, index) => {
    if (length(edge.a, edge.b) * meter < .5) return [];
    const rail = axisSegment(edge, .003 / meter);
    if (!rail) return [{ ...edge, id: `${edge.handle}:${index}:0` }];
    const coverage = pairs.filter(p => p.along === rail.along &&
      [p.a, p.b].some(side => Math.abs(side.offset - rail.offset) * meter <= .004 && overlap(side, rail) > 0))
      .map(p => [Math.max(rail.lo, p.lo), Math.min(rail.hi, p.hi)])
      .filter(([lo, hi]) => hi > lo).sort((a, b) => a[0] - b[0]);
    const gaps = [];
    let from = rail.lo;
    for (const [lo, hi] of [...coverage, [rail.hi, rail.hi]]) {
      if ((lo - from) * meter >= .5) gaps.push([from, lo]);
      from = Math.max(from, hi);
    }
    const point = value => ({ [rail.along]: value, [rail.across]: rail.offset });
    return gaps.map(([lo, hi], gap) => ({
      id: `${edge.handle}:${index}:${gap}`, handle: edge.handle, a: point(lo), b: point(hi),
    }));
  });
}

function findRuns(edges, columns, meter) {
  const rails = mergeRuns(edges.map(edge => axisSegment(edge, .003 / meter)).filter(Boolean)
    .filter(rail => (rail.hi - rail.lo) * meter >= .22), .004 / meter);
  const pairs = [];
  for (let i = 0; i < rails.length; i++) {
    const a = rails[i];
    for (const b of rails.slice(i + 1)) {
      const width = Math.abs(a.offset - b.offset);
      const common = overlap(a, b);
      if (a.along !== b.along || width * meter < .095 || width * meter > .65 ||
          common * meter < .23 || common < width * 1.16) continue;
      pairs.push({ lo: Math.max(a.lo, b.lo), hi: Math.min(a.hi, b.hi), width,
        offset: (a.offset + b.offset) / 2, along: a.along, across: a.across,
        handles: [...new Set([...a.handles, ...b.handles])], a, b });
    }
  }
  const widths = new Map();
  for (const pair of pairs) {
    const key = Math.round(pair.width * meter * 100);
    widths.set(key, (widths.get(key) ?? 0) + (pair.hi - pair.lo) * meter);
  }
  const typical = [...widths].sort((a, b) => b[1] - a[1])[0]?.[0];
  const prioritized = pairs.sort((a, b) => {
    const score = p => p.hi - p.lo - Math.abs(p.width * meter * 100 - typical) * .03 / meter;
    return score(b) - score(a);
  });
  const accepted = [];
  for (const p of prioritized) {
    if (accepted.some(q => (p.a === q.a || p.a === q.b || p.b === q.a || p.b === q.b) &&
        overlap(p, q) >= Math.min(p.hi - p.lo, q.hi - q.lo) * .72)) continue;
    accepted.push(p);
  }
  const runs = mergeRuns(accepted, .008 / meter);
  for (const run of [...runs]) {
    if (!runs.includes(run)) continue;
    for (const next of [...runs]) {
      const gap = next.lo - run.hi;
      if (next === run || next.along !== run.along || gap <= 0 || gap * meter > .66 ||
          Math.abs(run.offset - next.offset) * meter > .008 || Math.abs(run.width - next.width) * meter > .02) continue;
      const bridge = accepted.find(other => other.along !== run.along &&
        Math.abs(other.offset - (next.lo + run.hi) / 2) * meter <= .025 &&
        Math.abs(other.width - gap) * meter <= .025 && run.offset >= other.lo - .13 / meter &&
        run.offset <= other.hi + .13 / meter);
      if (!bridge) continue;
      run.hi = next.hi;
      run.handles = [...new Set([...run.handles, ...next.handles])];
      runs.splice(runs.indexOf(next), 1);
    }
  }
  const sourceRails = edges.map(edge => axisSegment(edge, .003 / meter)).filter(Boolean);
  const spans = runs.flatMap(run => {
    const onAxis = columns.filter(p => Math.abs(p[run.across] - run.offset) * meter <= .035);
    const near = (value, low) => onAxis.filter(p => Math.abs(p[run.along] - value) <=
      Math.max(p.width, p.height) / 2 + .035 / meter && (low ? p[run.along] < run.hi : p[run.along] > run.lo))
      .sort((a, b) => Math.abs(value - a[run.along]) - Math.abs(value - b[run.along]))[0];
    const first = near(run.lo, true);
    const last = near(run.hi, false);
    const p0 = first?.[run.along] ?? run.lo;
    const p1 = last?.[run.along] ?? run.hi;
    const cuts = [p0, ...onAxis.map(col => col[run.along]).filter(v => v > p0 + .02 / meter && v < p1 - .02 / meter).sort((a, b) => a - b), p1];
    return cuts.slice(1).map((hi, i) => {
      const span = { ...run, lo: cuts[i], hi };
      const handles = sourceRails.filter(rail => rail.along === span.along &&
        Math.abs(Math.abs(rail.offset - span.offset) - span.width / 2) * meter <= .012 &&
        overlap(rail, span) * meter > .025).flatMap(rail => rail.handles);
      return handles.length ? { ...span, handles: [...new Set(handles)] } : span;
    });
  });
  return { spans, unmatched: unmatchedBeamEdges(edges, accepted, meter) };
}

function gridFor(entities, blocks, box, meter, isGrid, unit) {
  const padding = unit ? 4 / meter : Math.max(4, Math.max(box.maxX - box.minX, box.maxY - box.minY) * .2);
  const layerEntities = entities.filter(isGrid);
  const lines = layerEntities.flatMap(segments)
    .filter(edge => inside(edge.a, box, padding) && inside(edge.b, box, padding));
  const circles = layerEntities.filter(e => e.type === 'CIRCLE' && inside(e.center, box, padding));
  const text = circles.length ? entities.filter(e => ['TEXT', 'MTEXT'].includes(e.type) &&
    /^[A-Z0-9][A-Z0-9.-]*$/i.test(clean(e.text)) && inside(textPoint(e), box, padding)) : [];
  const usedCircles = new Set();
  lines.sort((a, b) => length(b.a, b.b) - length(a.a, a.b));
  return lines.flatMap(edge => {
    const axis = axisSegment(edge, .003 / meter);
    if (!axis) return [];
    const bubbles = entities.filter(e => e.type === 'INSERT' && inside(e.insertionPoint, box, 4 / meter) &&
      Math.abs(e.insertionPoint[axis.across] - axis.offset) * meter <= .035 &&
      Math.min(length(e.insertionPoint, edge.a), length(e.insertionPoint, edge.b)) * meter <= 2.5 &&
      blocks.get(e.name)?.entities?.some(item => item.type === 'CIRCLE'));
    const insert = bubbles.find(e => e.attribs?.some(a => /^[A-Z0-9]+[.'-]?[A-Z0-9]*$/i.test(clean(a.text?.text))));
    if (!insert) {
      const circle = circles.find(item => !usedCircles.has(item.handle) &&
        Math.abs(item.center[axis.across] - axis.offset) <= item.radius * .1 &&
        Math.min(length(item.center, edge.a), length(item.center, edge.b)) <= item.radius * 7);
      const label = circle && text.find(item => length(textPoint(item), circle.center) < circle.radius * .8);
      if (!label) return [];
      usedCircles.add(circle.handle);
      const b = length(circle.center, edge.a) > length(circle.center, edge.b) ? edge.a : edge.b;
      return [{ label: clean(label.text), a: circle.center, b, lineA: edge.a, lineB: edge.b,
        handle: edge.handle, axis: axis.across, value: axis.offset }];
    }
    const attr = insert.attribs.find(a => clean(a.text?.text));
    const mark = finite(attr.alignmentPoint) ? attr.alignmentPoint : insert.insertionPoint;
    const b = length(mark, edge.a) > length(mark, edge.b) ? edge.a : edge.b;
    return [{ label: clean(attr.text.text), a: mark, b, lineA: edge.a, lineB: edge.b,
      handle: edge.handle, axis: axis.across, value: axis.offset }];
  });
}

function labelRuns(runs, labels, meter) {
  const bindings = new Map();
  const noParallelMatch = [];
  const attach = (run, label, placement) => {
    if (!bindings.has(run)) bindings.set(run, []);
    bindings.get(run).push({ label, placement });
  };
  for (const label of labels) {
    const candidates = runs.flatMap(run => {
      if (label.along !== run.along) return [];
      const offset = Math.abs(label.point[run.across] - run.offset) * meter;
      const excess = Math.max(run.lo - label.point[run.along], label.point[run.along] - run.hi, 0) * meter;
      if (offset > .54 || excess > .14) return [];
      return [{ run, score: offset + excess * 4 }];
    }).sort((a, b) => a.score - b.score);
    if (!candidates.length) noParallelMatch.push(label);
    else if (!candidates[1] || candidates[1].score - candidates[0].score > .045) {
      attach(candidates[0].run, label, 'parallel');
    }
  }

  // Some drafters keep short beam labels horizontal even on vertical runs.
  // Assign this pattern only when independent labels repeat the same placement.
  const sideMatches = noParallelMatch.flatMap(label => {
    if (label.height * meter < .04 || label.height * meter > .36) return [];
    const options = runs.flatMap(run => {
      if (run.along === label.along) return [];
      const signedGap = (label.point[run.across] - run.offset) * meter;
      const span = run.hi - run.lo;
      const position = (label.point[run.along] - run.lo) / span;
      const gap = Math.abs(signedGap);
      if (position < .24 || position > .76 || gap > Math.min(.52, label.height * meter * 2.8)) return [];
      return [{ run, signedGap, position, span, score: gap + Math.abs(position - .5) * .1 }];
    }).sort((a, b) => a.score - b.score);
    const [best, alternate] = options;
    if (!best || bindings.has(best.run) || (alternate && alternate.score - best.score < .09)) return [];
    return [{ ...best, label }];
  });
  for (const candidate of sideMatches) {
    if (sideMatches.filter(other => other.run === candidate.run).length !== 1) continue;
    const mirrored = sideMatches.some(other => other.run !== candidate.run &&
      Math.abs(other.span - candidate.span) * meter < .15 &&
      other.run.along === candidate.run.along && candidate.label.layer === other.label.layer &&
      Math.abs(other.label.height - candidate.label.height) * meter < .02 &&
      Math.abs(other.signedGap - candidate.signedGap) < .045 &&
      Math.abs(other.position - candidate.position) < .08 &&
      Math.abs(other.run.lo - candidate.run.lo) * meter < .15);
    if (mirrored) attach(candidate.run, candidate.label, 'repeated-side');
  }
  return bindings;
}

function dimensionsFor(entities, styles, box, meter) {
  return entities.flatMap(e => {
    const a = e.subDefinitionPoint1, b = e.subDefinitionPoint2, p = e.definitionPoint;
    if (e.type !== 'DIMENSION' || !/^(AcDbAlignedDimension|AcDbRotatedDimension)$/.test(e.subclassMarker) ||
        !inside(a, box, 5 / meter) || !inside(b, box, 5 / meter) || !inside(p, box, 5 / meter)) return [];
    const rotation = e.rotationAngle;
    const direction = [Math.abs(Math.cos(rotation)), Math.abs(Math.sin(rotation))];
    const along = direction[0] > .9999 ? 'x' : direction[1] > .9999 ? 'y' : null;
    const across = along === 'x' ? 'y' : 'x';
    const axis = e.subclassMarker === 'AcDbRotatedDimension' && along
      ? { along, across, lo: Math.min(a[along], b[along]), hi: Math.max(a[along], b[along]),
        offset: (a[across] + b[across]) / 2 } : axisSegment({ a, b, handle: e.handle }, .012 / meter);
    if (!axis) return [];
    const measured = e.measurement;
    if (!(measured > 0 && Number.isFinite(measured))) return [];
    const hint = clean(e.text);
    const override = /^(?:\d+\.?\d*|\.\d+)$/.test(hint) ? Number(hint) : null;
    const style = styles.get(e.styleName);
    const factor = style?.DIMLFAC ?? style?.dimlfac ?? 1;
    const aLine = { ...a, [axis.across]: p[axis.across] };
    const bLine = { ...b, [axis.across]: p[axis.across] };
    const value = override ?? measured * (factor > 0 ? factor : 1);
    return [{ ...axis, a: aLine, b: bLine, value: round(value), handle: e.handle,
      caution: factor !== 1 || Boolean(hint && hint !== '<>'), text: hint }];
  });
}

function cadEntities(db) {
  const model = db.tables?.BLOCK_RECORD?.entries?.find(block => block.name === '*Model_Space')?.handle;
  return (db.entities ?? []).filter(e => e.isVisible !== false && (!model || e.ownerBlockRecordSoftId === model));
}

const entityElevation = e => e.startPoint?.z ?? e.insertionPoint?.z ?? e.elevation ?? 0;

export function inspectCad(db) {
  const layers = new Map();
  const elevations = new Set();
  for (const e of cadEntities(db)) {
    const key = layer(e);
    if (key) layers.set(key, (layers.get(key) ?? 0) + 1);
    if (['LINE', 'LWPOLYLINE', 'INSERT'].includes(e.type)) elevations.add(round(entityElevation(e)));
  }
  return { unit: unitCodes[db.header?.INSUNITS]?.[0] ?? null,
    layers: [...layers].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name)),
    elevations: [...elevations].sort((a, b) => a - b).slice(0, 100) };
}

function centerlineSpan(edge, columns, meter, local) {
  const endpoint = point => {
    const matches = columns.filter(c => length(c, point) * meter <= .012);
    return matches.length === 1 ? { point: local(matches[0]), column: matches[0].handle } : { point: local(point) };
  };
  const a = endpoint(edge.a), b = endpoint(edge.b);
  return { a, b, handles: [edge.handle], labelHandles: [], labelEvidence: [], name: '', nameStatus: 'pending',
    geometry: round(length(a.point, b.point)), confirmed: false };
}

export function extractCad(db, name, format = 'DXF', options = {}) {
  const blocks = new Map((db.tables?.BLOCK_RECORD?.entries ?? []).map(block => [block.name, block]));
  const entities = cadEntities(db);
  const byRole = (role, fallback) => e => options[role] ? layer(e) === options[role] : fallback.test(layer(e));
  const isColumn = byRole('columnLayer', columnLayer);
  const isGrid = byRole('gridLayer', gridLayer);
  const centerlines = options.beamMode === 'centerlines';
  const styles = new Map((db.tables?.DIMSTYLE?.entries ?? []).map(style => [style.name, style]));
  const rawUnits = db.header?.INSUNITS;
  const unitChoice = Object.values(unitCodes).find(([value]) => value === options.unit);
  const [unit, meter] = unitChoice ?? unitCodes[rawUnits] ?? [null, 1];
  const selectedZ = options.elevation == null || options.elevation === '' ? null : Number(options.elevation);
  const onFloor = e => selectedZ === null ||
    (Math.abs(entityElevation(e) - selectedZ) * meter <= .008 &&
      Math.abs((e.endPoint?.z ?? entityElevation(e)) - selectedZ) * meter <= .008);
  const beamEdges = entities.filter(byRole('beamLayer', beamLayer)).filter(onFloor).flatMap(segments);
  if (beamEdges.length > 18000) throw new Error('เลเยอร์คานมีเส้นจำนวนมาก โปรดแยกแผ่นโครงสร้างเป็นไฟล์ก่อนนำเข้า');
  const labels = entities.flatMap(e => {
    if (!['TEXT', 'MTEXT'].includes(e.type)) return [];
    const name = clean(e.text);
    const p = textPoint(e);
    if (!beamName.test(name) || !finite(p)) return [];
    const rotation = e.rotation ?? 0;
    const along = Math.abs(Math.cos(rotation)) >= Math.abs(Math.sin(rotation)) ? 'x' : 'y';
    const shift = e.type === 'TEXT' && !e.halign ? (e.textHeight ?? 0) * name.length * .27 : 0;
    const point = { x: p.x + shift * Math.cos(rotation), y: p.y + shift * Math.sin(rotation) };
    return [{ name, point, along, rotation, handle: e.handle, height: e.textHeight ?? 0, layer: layer(e) }];
  });
  const mappedColumns = centerlines ? entities.filter(isColumn).filter(onFloor) : [];
  const mappedColumnPoints = mappedColumns.flatMap(e => e.type === 'INSERT' && finite(e.insertionPoint)
    ? [e.insertionPoint] : segments(e).flatMap(edge => [edge.a, edge.b]));
  const groups = centerlines && beamEdges.length
    ? [{ edges: beamEdges, box: bounds([...beamEdges.flatMap(edge => [edge.a, edge.b]), ...mappedColumnPoints]) }]
    : regions(beamEdges, .85 / meter).filter(region => region.edges.length >= 2);
  const candidates = groups.map(region => {
    const nearby = labels.filter(label => inside(label.point, region.box, .55 / meter));
    const title = entities.filter(e => ['TEXT', 'MTEXT'].includes(e.type) && /(?:ผัง|แปลน)\s*โครงสร้าง|framing plan|structural plan/i.test(clean(e.text)) &&
      inside(textPoint(e), region.box, 5 / meter)).sort((a, b) =>
      length(textPoint(a), center(region.edges[0].a, region.edges[0].b)) -
      length(textPoint(b), center(region.edges[0].a, region.edges[0].b)))[0];
    return { ...region, labels: nearby, title, rank: nearby.length * 10 + (title ? 42 : 0) + Math.min(region.edges.length, 40) };
  }).sort((a, b) => b.rank - a.rank);

  if (!candidates.length) throw new Error('ไม่พบแนวในเลเยอร์คานของ Model Space รองรับแบบที่แยกคานไว้ในเลเยอร์ BEAM');
  const preferred = candidates.filter(item => item.title || item.labels.length >= 3);
  const regionsToRead = preferred.length ? preferred.slice(0, 12) : candidates.slice(0, 1);
  return regionsToRead.map(region => {
    const { box, edges } = region;
    const world = options.coordinates === 'world';
    const origin = world ? { x: 0, y: 0 } : { x: box.minX, y: box.maxY };
    const local = p => ({ x: round(p.x - origin.x), y: round(origin.y - p.y) });
    const columns = columnCandidates(entities.filter(onFloor), blocks, box, meter, isColumn, Boolean(options.columnLayer), unit);
    const grids = gridFor(entities, blocks, box, meter, isGrid, unit);
    const { spans: raw, unmatched } = centerlines ? { spans: [], unmatched: [] } : findRuns(edges, columns, meter);
    const bindings = labelRuns(raw, region.labels, meter);
    const matchedLabels = new Set([...bindings.values()].flat().map(binding => binding.label));
    const dimensions = dimensionsFor(entities, styles, box, meter);
    const spans = raw.map(run => {
      const sourceLabels = bindings.get(run) ?? [];
      const names = [...new Set(sourceLabels.map(({ label }) => label.name))];
      const pickEnd = (value, sign) => {
        const point = { [run.along]: value, [run.across]: run.offset };
        const column = columns.find(col => length(col, point) * meter <= .035);
        if (column) return { point: local(column), column: column.handle };
        const abutments = raw.filter(other => other.along !== run.along && run.offset >= other.lo - Math.min(.14 / meter, run.width / 2 + .03 / meter) &&
          run.offset <= other.hi + Math.min(.14 / meter, run.width / 2 + .03 / meter) && (other.offset - value) * sign >= -.025 / meter &&
          (other.offset - value) * sign <= .22 / meter)
          .sort((a, b) => Math.abs(a.offset - value) - Math.abs(b.offset - value));
        if (abutments.length) point[run.along] = abutments[0].offset;
        return { point: local(point), abuts: !!abutments.length };
      };
      const a = pickEnd(run.lo, -1);
      const b = pickEnd(run.hi, 1);
      const worldA = run.along === 'x' ? a.point.x + origin.x : origin.y - a.point.y;
      const worldB = run.along === 'x' ? b.point.x + origin.x : origin.y - b.point.y;
      const lo = Math.min(worldA, worldB);
      const hi = Math.max(worldA, worldB);
      const eligible = dimensions.filter(dim => dim.along === run.along &&
        Math.abs(dim.lo - lo) * meter <= .025 && Math.abs(dim.hi - hi) * meter <= .025);
      const direct = eligible.filter(dim => Math.abs(dim.offset - run.offset) * meter <= .1);
      const refs = direct.length ? direct : eligible;
      const consistent = refs.length && refs.every(dim => Math.abs(dim.value - refs[0].value) * meter < .002);
      const reference = consistent ? refs[0] : null;
      const geometry = round(length(a.point, b.point));
      const fromDrawing = !!reference && !!direct.length && !reference.caution &&
        Math.abs(reference.value - geometry) * meter <= .025;
      const agrees = !refs.length || Boolean(reference && !reference.caution &&
        Math.abs(reference.value - geometry) * meter <= .025);
      const confirmed = !!unit && (fromDrawing || (agrees && !!a.column && !!b.column));
      return { a, b, name: names.join(' / '), nameStatus: names.length === 1 ? 'read' : 'pending',
        labelHandles: sourceLabels.map(({ label }) => label.handle),
        labelEvidence: sourceLabels.map(({ label, placement }) => ({ handle: label.handle, placement })),
        handles: run.handles, width: round(run.width),
        value: reference?.value ?? geometry, unit, confirmed, dimensionHandle: reference?.handle,
        geometry, dimensions: refs.map(dim => ({ handle: dim.handle, value: dim.value, unit })),
        dimensionConflict: refs.length > 0 && (!consistent || refs.some(dim => dim.caution) ||
          Math.abs(refs[0].value - geometry) * meter > .025), projectedDimension: !!reference && !direct.length };
    }).filter(span => length(span.a.point, span.b.point) > .1 / meter);
    if (centerlines) {
      const axisRuns = edges.map(edge => axisSegment(edge, .003 / meter));
      const named = labelRuns(axisRuns.filter(Boolean), region.labels, meter);
      for (const [index, edge] of edges.entries()) {
        if (length(edge.a, edge.b) * meter <= .01) continue;
        const span = centerlineSpan(edge, columns, meter, local);
        const axis = axisRuns[index];
        const found = named.get(axis) ?? [];
        const names = [...new Set(found.map(({ label }) => label.name))];
        for (const { label } of found) matchedLabels.add(label);
        const refs = axis ? dimensions.filter(dim => dim.along === axis.along &&
          Math.abs(dim.lo - axis.lo) * meter <= .025 && Math.abs(dim.hi - axis.hi) * meter <= .025) : [];
        const evidence = refs.map(dim => ({ handle: dim.handle, value: dim.value, unit }));
        const conflict = refs.some(dim => dim.caution || Math.abs(dim.value - span.geometry) * meter > .025);
        const reference = refs[0];
        spans.push({ ...span, unit, value: reference?.value ?? span.geometry,
          confirmed: Boolean(unit && span.a.column && span.b.column && !conflict),
          dimensionHandle: reference?.handle, dimensions: evidence, dimensionConflict: conflict,
          projectedDimension: Boolean(reference && Math.abs(reference.offset - axis.offset) * meter > .1),
          name: names.join(' / '), nameStatus: names.length === 1 ? 'read' : 'pending',
          labelHandles: found.map(({ label }) => label.handle),
          labelEvidence: found.map(({ label, placement }) => ({ handle: label.handle, placement })),
        });
      }
    }
    const coordinates = column => {
      const nearest = axis => grids.find(grid => grid.axis === axis && Math.abs(grid.value - column[axis]) * meter <= .035);
      const vertical = nearest('x'), horizontal = nearest('y');
      if (!vertical || !horizontal) return '';
      const isShorter = grid => grids.some(other => other.label === grid.label && other.axis === grid.axis &&
        length(other.a, other.b) - length(grid.a, grid.b) > .5 / meter);
      return `${horizontal.label}${vertical.label}${isShorter(vertical) || isShorter(horizontal) ? ' (กริดย่อย)' : ''}`;
    };
    const underlay = [
      ...edges.map(edge => ({ a: local(edge.a), b: local(edge.b), handle: edge.handle })),
      ...columns.flatMap(col => {
        const xy = col.corners.map(local);
        return xy.map((a, i) => ({ a, b: xy[(i + 1) % xy.length], handle: col.handle }));
      }),
    ];
    const title = clean(region.title?.text) || 'แปลนโครงสร้าง';
    return {
      source: { name, kind: 'cad', format, planTitle: title, titleHandle: region.title?.handle ?? null,
        coordinateUnit: unit ?? 'CAD', drawingUnit: unit,
        unitEvidence: unitChoice ? `ผู้ใช้ระบุหน่วย · INSUNITS = ${rawUnits ?? '—'}` : `INSUNITS = ${rawUnits ?? '—'}`,
        worldOrigin: origin, snapTolerance: .008 / meter, story: options.story?.trim() || title, elevation: selectedZ,
        importOptions: { ...options },
        decodedEntityCount: entities.length, omittedRegionCount: candidates.length - regionsToRead.length },
      columns: columns.map(col => ({ ...local(col), grid: coordinates(col), handle: col.handle,
        definitionHandle: col.definitionHandle, width: col.width, height: col.height })),
      guides: grids.map(line => ({ ...line, a: local(line.a), b: local(line.b),
        lineA: local(line.lineA), lineB: local(line.lineB) })),
      dimensions: dimensions.map(ref => ({ ...ref, a: local(ref.a), b: local(ref.b) })),
      spans,
      underlay: { segments: underlay, labels: region.labels.map(label => ({ ...label, point: local(label.point) })) },
      unmatchedEdges: unmatched.map(edge => ({ ...edge, a: local(edge.a), b: local(edge.b) })),
      unmatchedLabels: region.labels.filter(label => !matchedLabels.has(label)).map(label => ({ ...label, point: local(label.point) })),
    };
  }).filter(plan => plan.spans.length || plan.columns.length);
}
