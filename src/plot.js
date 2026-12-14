import { beamMidpoints, distance, formatLength, lengthInUnit, midpoint, nodeById, planLengthUnit, spanLengthInUnit } from './model.js';
import { cadVertices, constrainToAxis, gridIntersections, gridSegment } from './drafting.js';

const planInk = '#000000';
export const reviewTitle = {
  annotation: 'ป้ายคานรอตรวจ', outline: 'แนวต้นฉบับรอตรวจ', crossing: 'จุดเชื่อม',
  duplicate: 'คานซ้ำ', gap: 'ปลายคานอาจหลุด', conflict: 'ระยะกำกับขัดกับพิกัด',
  column: 'ตำแหน่งเสา', name: 'ชื่อคาน', start: 'จุดต้น', end: 'จุดปลาย', length: 'รอยืนยันระยะ',
};

function segmentDistance(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
  return distance(p, { x: a.x + t * dx, y: a.y + t * dy });
}

export function createPlot(canvas, getState, onPick, onSelectionLayout) {
  const context = canvas.getContext('2d');
  let view = { x: 0, y: 0, z: 1 };
  let bounds;
  let markerHits = [];
  let beamHits = [];
  let pointHits = [];
  let cursor = null;
  let cursorShift = false;
  const pointers = new Map();
  let gestureMoved = false;
  const cadTargets = new WeakMap();

  const screen = point => ({ x: point.x * view.z + view.x, y: point.y * view.z + view.y });
  const world = point => ({ x: (point.x - view.x) / view.z, y: (point.y - view.y) / view.z });
  const eventPoint = event => {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  function drawingPosition(point, start, lockAxis, midpointOnly = getState().midpointSnap) {
    const { project, snap, showBeams, showImage, showColumns } = getState();
    const raw = world(point);
    const constrained = lockAxis && start;
    const coordinate = constrained ? constrainToAxis(raw, start) : raw;
    const allowed = candidate => !constrained || (coordinate.y === start.y
      ? candidate.y === start.y : candidate.x === start.x);
    const consider = (candidates, best, radius) => {
      const target = screen(coordinate);
      let nearest = best;
      let difference = best ? Math.min(radius, distance(screen(best), target)) : radius;
      for (const candidate of candidates) {
        if (!allowed(candidate)) continue;
        const gap = distance(screen(candidate), target);
        if (gap >= difference - 1e-6) continue;
        nearest = candidate;
        difference = gap;
      }
      return nearest;
    };
    if (midpointOnly) {
      const node = showBeams ? consider(beamMidpoints(project), null, 18) : null;
      return { coordinate, node, missingMidpoint: !node };
    }
    if (!snap) return { coordinate, node: null };
    const columns = new Set(project.columns.map(column => column.nodeId));
    const nodes = project.nodes.filter(node => node.status === 'confirmed' &&
      (columns.has(node.id) ? showColumns : showBeams));
    let node = consider(nodes, null, 12);
    node = consider(gridIntersections(project.guides), node, 12);
    if (showBeams) {
      const intersections = getState().reviews.filter(item => item.kind === 'crossing').map(item => ({
        ...item.position, snapEvidence: { kind: 'intersection', beamIds: item.pairs.flatMap(pair => pair.beamIds) },
      }));
      node = consider(intersections, node, 12);
    }
    if (showImage && project.cadUnderlay) {
      if (!cadTargets.has(project.cadUnderlay)) cadTargets.set(project.cadUnderlay, cadVertices(project.cadUnderlay));
      node = consider(cadTargets.get(project.cadUnderlay), node, 9);
    }
    return { coordinate, node };
  }

  function nearestSpan(point, options, limit) {
    let best;
    for (const option of options) {
      const gap = segmentDistance(point, option.a, option.b);
      if (gap <= limit) {
        best = option;
        limit = gap;
      }
    }
    return best;
  }

  function quickSpan(point) {
    const options = getState().quickCandidates.map(pair => ({ pair, a: screen(pair[0]), b: screen(pair[1]) }));
    return nearestSpan(point, options, 13);
  }

  function fit(fullImage = false) {
    const { project, image, viewSource, mode, panelOpen } = getState();
    const imageFit = image && (fullImage === true || viewSource || mode === 'align' || !project.nodes.length);
    let points = [...project.nodes, ...project.references.flatMap(line => [line.a, line.b]),
      ...project.guides.flatMap(line => project.source.kind === 'cad' ? [line.a, line.b] : [line.a])];
    if (viewSource && project.cadUnderlay) {
      points = points.concat(project.cadUnderlay.segments.flatMap(edge => [edge.a, edge.b]));
    }
    if (imageFit) points = [{ x: 0, y: 0 }, { x: image.naturalWidth, y: image.naturalHeight }];
    if (!points.length) points = [{ x: 0, y: 0 }, { x: 800, y: 500 }];
    const xs = points.map(point => point.x);
    const ys = points.map(point => point.y);
    bounds = { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
    const minimumSpan = project.source.kind === 'cad' ? .5 : 32;
    const width = Math.max(minimumSpan, bounds.right - bounds.left);
    const height = Math.max(minimumSpan, bounds.bottom - bounds.top);
    const padY = Math.min(125, canvas.clientHeight * .15);
    const padX = Math.min(54, canvas.clientWidth * .085);
    const right = canvas.clientWidth - (panelOpen && canvas.clientWidth >= 960 ? 375 : 0);
    const leftInset = !imageFit && project.source.recognition && canvas.clientWidth > 760 ? 154 : padX;
    const z = Math.max(.01, Math.min((right - leftInset - padX) / width, (canvas.clientHeight - 2 * padY) / height));
    const middle = (bounds.left + bounds.right) / 2;
    const nodes = project.nodes.map(node => node.x);
    const visualCenter = !imageFit && nodes.length && canvas.clientWidth > 850
      ? (middle + (Math.min(...nodes) + Math.max(...nodes)) / 2) / 2 : middle;
    const offset = right / 2 - visualCenter * z;
    const x = Math.max(leftInset - bounds.left * z, Math.min(offset, right - padX - bounds.right * z));
    view = { z, home: z, x, y: (canvas.clientHeight - (bounds.top + bounds.bottom) * z) / 2 - 15 };
    draw();
  }

  function zoom(factor, anchor = { x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 }, from = anchor) {
    const p = world(from);
    view.z = Math.max(view.home * .15, Math.min(view.home * 20, factor * view.z));
    view.x = anchor.x - p.x * view.z;
    view.y = anchor.y - p.y * view.z;
    draw();
  }

  function focus(point, center = false) {
    const right = canvas.clientWidth - (getState().panelOpen && canvas.clientWidth >= 960 ? 375 : 0);
    const p = screen(point);
    if (!center && p.x > 30 && p.y > 30 && p.x < right - 30 && p.y < canvas.clientHeight - 35) return;
    view.x = right / 2 - point.x * view.z;
    view.y = canvas.clientHeight / 2 - point.y * view.z;
  }

  function line(a, b, color, width = 1, dashed = []) {
    context.strokeStyle = color;
    context.lineWidth = width;
    context.setLineDash(dashed);
    context.beginPath();
    context.moveTo(a.x, a.y);
    context.lineTo(b.x, b.y);
    context.stroke();
    context.setLineDash([]);
  }

  function text(value, p, size = 12, weight = 600) {
    context.fillStyle = planInk;
    context.font = `${weight} ${size}px system-ui, sans-serif`;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(value, p.x, p.y);
  }

  function drawPlacement(mode, draft) {
    if (!cursor || !['beam', 'quick', 'column', 'reference'].includes(mode)) return;
    const ink = '#0064F6';
    if (mode === 'quick') {
      const candidate = quickSpan(cursor);
      if (!candidate) return;
      line(candidate.a, candidate.b, '#FFFFFF', 10);
      line(candidate.a, candidate.b, ink, 3, [6, 3]);
      for (const point of [candidate.a, candidate.b]) {
        context.strokeStyle = ink;
        context.lineWidth = 2;
        context.strokeRect(point.x - 5, point.y - 5, 10, 10);
      }
      return;
    }
    const gesture = gestureMoved ? [...pointers.values()][0] : null;
    if (gesture?.beamDrag && !gesture.beamStart) return;
    const start = draft[0] ?? gesture?.beamStart;
    const placement = mode === 'reference' ? { coordinate: world(cursor) } :
      drawingPosition(cursor, start, mode === 'beam' && cursorShift, gesture?.midpointOnly);
    const { node, coordinate } = placement;
    if (placement.missingMidpoint) return;
    const p = screen(node ?? coordinate);
    if (start) line(screen(start), p, ink, 2, [5, 4]);
    if (!node && mode !== 'column') return;
    context.strokeStyle = ink;
    context.lineWidth = 2;
    if (node?.midpointOf) {
      context.beginPath();
      context.moveTo(p.x, p.y - 8);
      context.lineTo(p.x + 7, p.y + 5);
      context.lineTo(p.x - 7, p.y + 5);
      context.closePath();
      context.fillStyle = '#FFFFFF';
      context.fill();
      context.stroke();
      text(`กึ่งกลาง ${node.midpointOf}`, { x: p.x, y: p.y + 19 }, 12, 700);
    } else {
      context.strokeRect(p.x - 7, p.y - 7, 14, 14);
      const label = node?.grid || node?.id || (node?.snapEvidence?.kind === 'cad-vertex' ? 'ปลายเส้น CAD' : node?.snapEvidence?.kind === 'intersection' ? 'จุดตัดคาน' : '');
      if (label) text(label, { x: p.x, y: p.y + 19 }, 12, 700);
    }
  }

  function draw() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (canvas.width !== Math.round(width * dpr)) canvas.width = Math.round(width * dpr);
    if (canvas.height !== Math.round(height * dpr)) canvas.height = Math.round(height * dpr);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    document.querySelector('#zoom-percent').textContent = `${Math.round((view.z / (view.home ?? view.z)) * 100)}%`;
    context.fillStyle = '#FFFFFF';
    context.fillRect(0, 0, width, height);
    const { project, image, viewSource, showImage, showBeams, showColumns, showDimensions,
      showReview, selected, reviewId, reviews, draft, mode, endpoint } = getState();
    const displayUnit = viewSource ? null : planLengthUnit(project);
    const overlay = image && (showImage || mode === 'align' || viewSource);
    if (overlay) {
      context.globalAlpha = mode === 'align' || viewSource ? .96 : .32;
      context.drawImage(image, view.x, view.y, image.naturalWidth * view.z, image.naturalHeight * view.z);
      context.globalAlpha = 1;
    }
    markerHits = [];
    beamHits = [];
    pointHits = [];
    if (project.cadUnderlay && (viewSource || showImage)) {
      context.globalAlpha = viewSource ? 1 : .28;
      for (const edge of project.cadUnderlay.segments) line(screen(edge.a), screen(edge.b), planInk);
      for (const label of project.cadUnderlay.labels) {
        const p = screen(label.point);
        context.save();
        context.translate(p.x, p.y);
        context.rotate(-label.rotation);
        text(label.name, { x: 0, y: 0 }, 12);
        context.restore();
      }
      context.globalAlpha = 1;
    }
    if (viewSource && !project.cadUnderlay) { onSelectionLayout(null); return; }
    let selectedAnchor = null;
    if (mode !== 'align') {
      for (const guide of project.guides) {
        const a = screen(guide.a);
        const [start, end] = gridSegment(guide).map(screen);
        line(start, end, planInk, .65, [4, 7]);
        context.beginPath();
        context.arc(a.x, a.y, 12, 0, 2 * Math.PI);
        context.fillStyle = '#FFFFFF';
        context.fill();
        context.strokeStyle = planInk;
        context.stroke();
        text(guide.label, a, 11);
      }
      if (showDimensions) {
        for (const ref of project.references) {
          const a = screen(ref.a);
          const b = screen(ref.b);
          const vertical = Math.abs(b.y - a.y) > Math.abs(b.x - a.x);
          line(a, b, '#0064F6', 1);
          for (const p of [a, b]) line({ x: p.x - 4, y: p.y + 4 }, { x: p.x + 4, y: p.y - 4 }, '#0064F6');
          const p = midpoint(a, b);
          context.save();
          context.translate(p.x + (vertical ? -8 : 0), p.y - (vertical ? 0 : 8));
          if (vertical) context.rotate(-Math.PI / 2);
          const converted = lengthInUnit(ref.value, ref.unitHint, displayUnit);
          if (!displayUnit && !ref.calibration) converted.unit = null;
          const label = formatLength(converted);
          text(label, { x: 0, y: 0 }, 11);
          context.restore();
        }
      }
      if (viewSource) { onSelectionLayout(null); return; }
      const nodes = new Map(project.nodes.map(node => [node.id, node]));
      const getPixels = beam => [screen(nodes.get(beam.startNodeId)), screen(nodes.get(beam.endNodeId))];
      const sorted = showBeams
        ? [...project.beams].sort((a, b) => Number(a.id === selected) - Number(b.id === selected)) : [];
      const byBeam = new Map(sorted.map(beam => [beam.id, beam]));
      const crossingReviews = reviews.filter(review => review.kind === 'crossing').map(review => review.position);
      for (const beam of sorted) {
        const [a, b] = getPixels(beam);
        const active = beam.id === selected;
        const p = midpoint(a, b);
        if (active) selectedAnchor = { x: p.x, y: p.y };
        if (active) line(a, b, '#FFFFFF', 8);
        line(a, b, '#0064F6', active ? 5.1 : 2);
        beamHits.push({ id: beam.id, a, b });
        const label = beam.name || (beam.origin === 'raster' ? beam.id : '?');
        const confirmed = beam.length.status === 'confirmed';
        const shown = spanLengthInUnit(beam.length, displayUnit);
        const length = shown ? formatLength(shown) + (confirmed ? '' : ' ?') : '?';
        const isVertical = Math.abs(b.y - a.y) > Math.abs(b.x - a.x);
        const labelPoint = { x: p.x + (isVertical ? -13 : 0), y: p.y + (isVertical ? 0 : -11) };
        const lengthPoint = { x: p.x + (isVertical ? 13 : 0), y: p.y + (isVertical ? 0 : 11) };
        context.save();
        context.translate(labelPoint.x, labelPoint.y);
        if (isVertical) context.rotate(-Math.PI / 2);
        text(label, { x: 0, y: 0 }, 13, active ? 800 : 650);
        context.restore();
        if (showDimensions && (active || distance(a, b) > 32)) {
          context.save();
          context.translate(lengthPoint.x, lengthPoint.y);
          if (isVertical) context.rotate(-Math.PI / 2);
          text(length, { x: 0, y: 0 }, 11);
          context.restore();
        }
        if (showReview && !confirmed) {
          const marker = { x: lengthPoint.x + (isVertical ? 6 : 20), y: lengthPoint.y + (isVertical ? 0 : 2) };
          context.fillStyle = '#E5587A';
          context.beginPath();
          context.arc(marker.x, marker.y, 2.5, 0, Math.PI * 2);
          context.fill();
          markerHits.push({ id: `${beam.id}:length`, ...marker, kind: 'length' });
        }
      }
      for (const node of nodes.values()) {
        if (node.evidence.kind !== 'user-junction' || !showBeams) continue;
        const p = screen(node);
        pointHits.push({ ...p, nodeId: node.id });
        context.beginPath();
        context.arc(p.x, p.y, 4, 0, 2 * Math.PI);
        context.fillStyle = '#0064F6';
        context.fill();
      }
      for (const column of showColumns ? project.columns : []) {
        const node = nodeById(project, column.nodeId);
        const p = screen(node);
        pointHits.push({ ...p, nodeId: node.id, columnId: column.id });
        context.fillStyle = node.status === 'pending' && showReview ? '#E5587A' : '#0064F6';
        context.fillRect(p.x - 5, p.y - 5, 10, 10);
        context.fillStyle = '#FFFFFF';
        context.fillRect(p.x - 3, p.y - 3, 6, 6);
      }
      if (showReview) {
        for (const review of reviews) {
          if (review.kind === 'column' ? !showColumns : !showBeams && review.kind !== 'crossing') continue;
          if (['length', 'conflict'].includes(review.kind)) continue;
          const p = screen(review.position);
          const current = review.id === reviewId;
          let radius = 5;
          if (review.kind === 'column') {
            markerHits.push({ id: review.id, ...p, kind: review.kind });
            p.x += 10;
            p.y -= 9;
            radius = 3.5;
          } else if (review.kind === 'name') {
            const [a, b] = getPixels(byBeam.get(review.beamId));
            const vertical = Math.abs(b.y - a.y) > Math.abs(b.x - a.x);
            p.x += vertical ? -15 : 24;
            p.y += vertical ? 20 : -11;
            radius = 3;
          } else if (review.kind === 'outline') {
            if (current) line(screen(review.a), screen(review.b), '#E5587A', 3, [5, 4]);
          } else if (!['crossing', 'annotation', 'duplicate', 'gap'].includes(review.kind)) {
            const beam = byBeam.get(review.beamId);
            if (!current && beam.id !== selected && crossingReviews.some(crossing => distance(crossing, review.position) * view.z < 13)) continue;
            const [a, b] = getPixels(beam);
            const other = review.kind === 'start' ? b : a;
            const length = distance(other, p);
            p.x += 13 * (other.x - p.x) / length;
            p.y += 13 * (other.y - p.y) / length;
            radius = 3;
          }
          markerHits.push({ id: review.id, ...p, kind: review.kind });
          context.save();
          context.translate(p.x, p.y);
          context.rotate(Math.PI / 4);
          context.fillStyle = current ? '#FFFFFF' : '#E5587A';
          context.fillRect(-radius, -radius, radius * 2, radius * 2);
          context.strokeStyle = '#E5587A';
          context.lineWidth = 1;
          context.strokeRect(-radius, -radius, radius * 2, radius * 2);
          context.restore();
        }
      }
      if (endpoint && byBeam.has(selected)) {
        const p = getPixels(byBeam.get(selected))[endpoint === 'start' ? 0 : 1];
        context.beginPath();
        context.arc(p.x, p.y, 10, 0, 2 * Math.PI);
        context.strokeStyle = '#0064F6';
        context.lineWidth = 2;
        context.stroke();
      }
    }
    onSelectionLayout(selectedAnchor);
    drawPlacement(mode, draft);
    for (const [index, point] of draft.entries()) {
      const p = screen(point);
      context.beginPath();
      context.arc(p.x, p.y, 7, 0, 2 * Math.PI);
      context.fillStyle = '#FFFFFF';
      context.fill();
      context.strokeStyle = '#0064F6';
      context.lineWidth = 1.5;
      context.stroke();
      text(String(index + 1), p, 10);
    }
  }

  function pick(point, touch = false, lockAxis = false) {
    const state = getState();
    if (state.viewSource) return;
    if (state.mode !== 'select') {
      const placement = ['beam', 'column'].includes(state.mode) ?
        drawingPosition(point, state.draft[0], state.mode === 'beam' && lockAxis) : { coordinate: world(point) };
      onPick({ ...placement,
        quickPair: state.mode === 'quick' ? quickSpan(point)?.pair : null });
      return;
    }
    const validMarkers = markerHits.filter(hit => distance(hit, point) < (hit.kind === 'length' ? 6 : touch ? 9 : 7));
    validMarkers.sort((a, b) => distance(a, point) - distance(b, point) ||
      Number(b.kind === 'crossing') - Number(a.kind === 'crossing'));
    if (validMarkers.length) {
      onPick({ reviewId: validMarkers[0].id });
      return;
    }
    const target = pointHits.filter(hit => distance(hit, point) <= (touch ? 11 : 7))
      .sort((a, b) => distance(a, point) - distance(b, point))[0];
    if (target) { onPick({ pointSelection: target }); return; }
    onPick({ beamId: nearestSpan(point, beamHits, touch ? 14 : 10)?.id });
  }

  canvas.addEventListener('contextmenu', event => {
    event.preventDefault();
    const location = eventPoint(event);
    const beam = nearestSpan(location, beamHits, 11);
    onPick({ context: { beamId: beam?.id, location } });
  });
  function openSelectedMenu() {
    const selection = beamHits.find(hit => hit.id === getState().selected);
    if (!selection) return;
    onPick({ context: { beamId: selection.id, location: midpoint(selection.a, selection.b) } });
  }

  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    zoom(event.deltaY < 0 ? 1.15 : 1 / 1.15, eventPoint(event));
  }, { passive: false });
  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0 && event.button !== 1) return;
    const point = eventPoint(event);
    if (!pointers.size) gestureMoved = false;
    if (pointers.size) gestureMoved = true;
    const state = getState();
    const beamDrag = event.button === 0 && event.pointerType === 'mouse' && state.mode === 'beam' && !state.draft.length;
    const placement = beamDrag ? drawingPosition(point) : null;
    const beamStart = placement && !placement.missingMidpoint ? placement.node ?? placement.coordinate : null;
    pointers.set(event.pointerId, { point, origin: point, pan: event.button === 1 || state.mode === 'pan',
      beamDrag, beamStart, midpointOnly: state.midpointSnap });
    canvas.setPointerCapture(event.pointerId);
    if (event.button === 1) event.preventDefault();
  });
  canvas.addEventListener('pointermove', event => {
    const point = eventPoint(event);
    cursor = point;
    cursorShift = event.shiftKey;
    const state = getState();
    const pointer = pointers.get(event.pointerId);
    const start = state.draft[0] ?? (pointer?.beamDrag ? pointer.beamStart : null);
    const placement = ['beam', 'column'].includes(state.mode)
      ? drawingPosition(point, start, state.mode === 'beam' && cursorShift, pointer?.midpointOnly) : null;
    const position = placement?.node ?? placement?.coordinate ?? world(point);
    const unit = state.project.source.coordinateUnit ?? 'px';
    const decimals = unit === 'px' ? 1 : 2;
    document.querySelector('#coords').textContent = `X ${position.x.toFixed(decimals)} · Y ${position.y.toFixed(decimals)} ${unit}`;
    if (!pointer) {
      if (['beam', 'quick', 'column', 'reference'].includes(state.mode)) draw();
      return;
    }
    const previous = pointer.point;
    const partner = [...pointers.entries()].find(([id]) => id !== event.pointerId)?.[1];
    pointer.point = point;
    if (distance(point, pointer.origin) > 7) gestureMoved = true;
    if (partner) {
      const lastDistance = distance(previous, partner.point);
      if (lastDistance > 1) zoom(distance(point, partner.point) / lastDistance, midpoint(point, partner.point),
        midpoint(previous, partner.point));
    } else if (pointer.pan || gestureMoved && event.pointerType === 'touch') {
      view.x += point.x - previous.x;
      view.y += point.y - previous.y;
      canvas.classList.add('panning');
      draw();
    } else if (pointer.beamDrag) draw();
  });
  function finishPointer(event, tapped) {
    const pointer = pointers.get(event.pointerId);
    if (!pointer) return;
    pointers.delete(event.pointerId);
    const point = eventPoint(event);
    const state = getState();
    if (tapped && !pointer.pan && !pointers.size) {
      if (!gestureMoved) pick(point, event.pointerType === 'touch', event.shiftKey);
      else if (pointer.beamDrag && state.mode === 'beam' && !state.draft.length) {
        const placement = drawingPosition(point, pointer.beamStart, event.shiftKey, pointer.midpointOnly);
        if (!pointer.beamStart || placement.missingMidpoint) onPick({ missingMidpoint: true });
        else onPick({ first: pointer.beamStart, ...placement });
      }
    }
    if (!pointers.size) {
      canvas.classList.remove('panning');
      if (pointer.beamDrag && gestureMoved) draw();
    }
  }
  canvas.addEventListener('pointerup', event => finishPointer(event, true));
  for (const event of ['pointercancel', 'lostpointercapture']) {
    canvas.addEventListener(event, pointer => finishPointer(pointer, false));
  }
  canvas.addEventListener('pointerleave', () => {
    cursor = null;
    if (['beam', 'quick', 'column', 'reference'].includes(getState().mode)) draw();
  });
  new ResizeObserver(fit).observe(canvas);
  return { draw, fit, zoom, focus, openSelectedMenu, fitImage: () => fit(true),
    fitIfHome: () => { if (view.home === view.z) fit(); } };
}
