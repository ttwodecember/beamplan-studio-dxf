export function gridSegment(guide) {
  if (guide.lineA && guide.lineB) return [guide.lineA, guide.lineB];
  if (guide.axis === 'x' || guide.axis === 'y') {
    return [{ ...guide.a, [guide.axis]: guide.b[guide.axis] }, guide.b];
  }
  return [guide.a, guide.b];
}

export function gridIntersections(guides) {
  const lines = guides.map(guide => {
    const [a, b] = gridSegment(guide);
    const x = b.x - a.x, y = b.y - a.y;
    return { guide, a, x, y, size: Math.hypot(x, y), vertical: Math.abs(y) > Math.abs(x) };
  });
  const points = [];
  for (const h of lines.filter(line => !line.vertical)) {
    for (const v of lines.filter(line => line.vertical)) {
      const determinant = h.x * v.y - h.y * v.x;
      if (Math.abs(determinant) <= h.size * v.size * .5) continue;
      const dx = v.a.x - h.a.x, dy = v.a.y - h.a.y;
      const t = (dx * v.y - dy * v.x) / determinant;
      const u = (dx * h.y - dy * h.x) / determinant;
      if (t < -1e-8 || t > 1 + 1e-8 || u < -1e-8 || u > 1 + 1e-8) continue;
      points.push({
        x: Number((h.a.x + t * h.x).toFixed(8)), y: Number((h.a.y + t * h.y).toFixed(8)),
        grid: `${h.guide.label} / ${v.guide.label}`,
        snapEvidence: { kind: 'grid', gridLabels: [h.guide.label, v.guide.label],
          handles: [h.guide.handle, v.guide.handle].filter(Boolean) },
      });
    }
  }
  return points;
}

export function cadVertices(underlay) {
  return (underlay?.segments ?? []).flatMap(edge => [edge.a, edge.b].map(point => ({
    ...point, snapEvidence: { kind: 'cad-vertex', handle: edge.handle ?? null },
  })));
}

export function constrainToAxis(point, start) {
  return Math.abs(point.x - start.x) >= Math.abs(point.y - start.y)
    ? { x: point.x, y: start.y } : { x: start.x, y: point.y };
}
