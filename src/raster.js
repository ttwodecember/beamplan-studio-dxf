// Coordinates returned by the detector refer to the supplied raster, before deskew.
const overlap = (a, b) => Math.min(a.end, b.end) - Math.max(a.start, b.start);

function binarize(rgba, width, height) {
  const gray = new Uint8Array(width * height);
  const histogram = new Uint32Array(256);
  let dark = 0;
  for (let i = 0; i < gray.length; i++) {
    const offset = i * 4;
    const opacity = rgba[offset + 3] / 255;
    const value = Math.round((.299 * rgba[offset] + .587 * rgba[offset + 1] + .114 * rgba[offset + 2]) * opacity +
      255 * (1 - opacity));
    gray[i] = value;
    if (value < 115) dark++;
  }
  const inverse = dark > gray.length * .55;
  let total = 0;
  for (const value of gray) {
    const light = inverse ? 255 - value : value;
    histogram[light]++;
    total += light;
  }
  let lowSum = 0;
  let lowCount = 0;
  let best = 0;
  let cutoff = 120;
  for (let value = 0; value < 255; value++) {
    lowCount += histogram[value];
    lowSum += histogram[value] * value;
    const highCount = gray.length - lowCount;
    if (!lowCount || !highCount) continue;
    const gap = lowSum / lowCount - (total - lowSum) / highCount;
    const score = lowCount * highCount * gap ** 2;
    if (score > best) {
      best = score;
      cutoff = value;
    }
  }
  const threshold = Math.min(185, Math.max(65, cutoff + 9));
  return gray.map(value => Number((inverse ? 255 - value : value) <= threshold));
}

function deskew(mask, width, height) {
  const sample = [];
  const stride = Math.max(2, Math.ceil(Math.sqrt(mask.length / 230000)));
  for (let y = 0; y < height; y += stride) {
    for (let x = 0; x < width; x += stride) {
      if (mask[y * width + x]) sample.push([x - width / 2, y - height / 2]);
    }
  }
  const unchanged = { mask, toRaster: point => point };
  if (sample.length < 50) return unchanged;
  const bins = Math.ceil(Math.hypot(width, height)) + 4;
  const score = angle => {
    const sine = Math.sin(angle);
    const cosine = Math.cos(angle);
    const rows = new Uint32Array(bins);
    const columns = new Uint32Array(bins);
    for (const [x, y] of sample) {
      rows[Math.round(y * cosine - x * sine + bins / 2)]++;
      columns[Math.round(x * cosine + y * sine + bins / 2)]++;
    }
    // Group neighboring projection bins so sampling stride does not favor angles on its own.
    const energy = counts => {
      let sum = 0;
      for (let i = 1; i < counts.length - 1; i++) sum += (counts[i - 1] + counts[i] + counts[i + 1]) ** 2;
      return sum;
    };
    return energy(rows) + energy(columns);
  };
  let bestAngle = 0;
  let bestScore = score(0) * 1.055;
  for (let degrees = -6; degrees <= 6; degrees += .5) {
    if (degrees === 0) continue;
    const angle = degrees * Math.PI / 180;
    const energy = score(angle);
    if (energy > bestScore) {
      bestAngle = angle;
      bestScore = energy;
    }
  }
  if (!bestAngle) return unchanged;
  const sine = Math.sin(bestAngle);
  const cosine = Math.cos(bestAngle);
  const toRaster = ({ x, y }) => {
    const dx = x - width / 2;
    const dy = y - height / 2;
    return { x: width / 2 + dx * cosine - dy * sine, y: height / 2 + dx * sine + dy * cosine };
  };
  const aligned = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const point = toRaster({ x, y });
      const sx = Math.round(point.x);
      const sy = Math.round(point.y);
      if (sx >= 0 && sx < width && sy >= 0 && sy < height) aligned[y * width + x] = mask[sy * width + sx];
    }
  }
  return { mask: aligned, toRaster };
}

function traceStrokes(mask, width, height, horizontal, minimum) {
  const along = horizontal ? width : height;
  const across = horizontal ? height : width;
  const strokes = [];
  let ongoing = [];
  for (let row = 0; row < across; row++) {
    const active = ongoing.filter(stroke => row - stroke.last <= 2);
    ongoing = [...active];
    const updated = new Set();
    let start = -1;
    let last = -3;
    for (let col = 0; col <= along + 2; col++) {
      const ink = col < along && mask[horizontal ? row * width + col : col * width + row];
      if (ink) {
        if (start < 0) start = col;
        last = col;
      }
      if (start < 0 || col - last <= 2) continue;
      const run = { start, end: last };
      start = -1;
      if (run.end - run.start < minimum) continue;
      const match = active.find(stroke => !updated.has(stroke) &&
        overlap(run, stroke) >= .7 * Math.min(run.end - run.start, stroke.end - stroke.start) &&
        Math.abs(run.start - stroke.start) + Math.abs(run.end - stroke.end) < .46 * (run.end - run.start));
      if (match) {
        match.last = row;
        match.rows++;
        match.start += (run.start - match.start) / match.rows;
        match.end += (run.end - match.end) / match.rows;
        updated.add(match);
      } else {
        const stroke = { ...run, first: row, last: row, rows: 1 };
        strokes.push(stroke);
        ongoing.push(stroke);
      }
    }
  }
  return strokes.filter(stroke => stroke.first > 3 && stroke.last < across - 4)
    .map(stroke => ({ ...stroke, middle: (stroke.first + stroke.last) / 2, thickness: stroke.rows }));
}

function beamBands(strokes, horizontal, minimum, maxGap) {
  const options = [];
  for (const [index, a] of strokes.entries()) {
    for (let j = index + 1; j < strokes.length; j++) {
      const b = strokes[j];
      const gap = b.first - a.last - 1;
      if (gap > maxGap) break;
      if (gap < 1) continue;
      const shared = overlap(a, b);
      if (shared < minimum || shared < .72 * Math.max(a.end - a.start, b.end - b.start)) continue;
      options.push({ a, b, gap, rank: shared / (1 + .09 * gap) });
    }
  }
  options.sort((a, b) => b.rank - a.rank);
  const used = new Set();
  const pairs = [];
  for (const { a, b, gap } of options) {
    if (used.has(a) || used.has(b)) continue;
    used.add(a);
    used.add(b);
    pairs.push({ start: Math.max(a.start, b.start), end: Math.min(a.end, b.end),
      middle: (a.middle + b.middle) / 2, width: b.last - a.first + 1, horizontal, pair: true, gap });
  }
  return pairs.concat(strokes.filter(stroke => !used.has(stroke) && stroke.thickness >= 1).map(stroke => ({
    start: stroke.start, end: stroke.end, middle: stroke.middle, width: stroke.thickness, horizontal, pair: false,
  })));
}

function detectFilledColumns(mask, width, height, shortSide) {
  const columns = [];
  const maxSize = Math.min(39, Math.max(11, shortSide * .056));
  const core = new Uint8Array(mask.length);
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      if (!mask[y * width + x]) continue;
      let filled = true;
      for (let dy = -2; dy <= 2 && filled; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          if (!mask[(y + dy) * width + x + dx]) { filled = false; break; }
        }
      }
      if (filled) core[y * width + x] = 1;
    }
  }
  for (let i = 0; i < core.length; i++) {
    if (!core[i]) continue;
    const queue = [i];
    core[i] = 0;
    let xMin = width;
    let yMin = height;
    let xMax = 0;
    let yMax = 0;
    for (let j = 0; j < queue.length; j++) {
      const index = queue[j];
      const x = index % width;
      const y = Math.floor(index / width);
      xMin = Math.min(xMin, x);
      yMin = Math.min(yMin, y);
      xMax = Math.max(xMax, x);
      yMax = Math.max(yMax, y);
      for (const next of [index - 1, index + 1, index - width, index + width]) {
        if (!core[next]) continue;
        core[next] = 0;
        queue.push(next);
      }
    }
    const w = xMax - xMin + 5;
    const h = yMax - yMin + 5;
    if (Math.min(w, h) < 8 || Math.max(w, h) > maxSize || Math.min(w / h, h / w) < .52 ||
        queue.length < .64 * (w - 4) * (h - 4)) continue;
    columns.push({ x: (xMin + xMax) / 2, y: (yMin + yMax) / 2, size: Math.max(w, h), shape: 'filled' });
  }
  return columns;
}

function within(band, along, tolerance) {
  return along >= band.start - tolerance && along <= band.end + tolerance;
}

function columnAlong(band, column) {
  return band.horizontal ? column.x : column.y;
}

function columnNear(band, column) {
  const transverse = band.horizontal ? column.y : column.x;
  return Math.abs(transverse - band.middle) <= Math.max(5, column.size / 2) &&
    within(band, columnAlong(band, column), column.size / 2 + 5);
}

function boxAt(mask, width, height, x, y, minRadius, maxRadius) {
  x = Math.round(x);
  y = Math.round(y);
  for (let radius = minRadius; radius <= maxRadius; radius++) {
    if (x < radius + 1 || y < radius + 1 || x + radius + 1 >= width || y + radius + 1 >= height) break;
    const counts = [0, 0, 0, 0];
    for (let i = -radius; i <= radius; i++) {
      const x0 = x - radius;
      const x1 = x + radius;
      const y0 = (y - radius) * width + x + i;
      const y1 = (y + radius) * width + x + i;
      counts[0] += Number(mask[y0] || mask[y0 + width] || mask[y0 - width]);
      counts[1] += Number(mask[y1] || mask[y1 + width] || mask[y1 - width]);
      const row = (y + i) * width;
      counts[2] += Number(mask[row + x0] || mask[row + x0 - 1] || mask[row + x0 + 1]);
      counts[3] += Number(mask[row + x1] || mask[row + x1 - 1] || mask[row + x1 + 1]);
    }
    if (Math.min(...counts) >= .73 * (radius * 2 + 1)) return radius;
  }
  return 0;
}

function addOutlineColumns(mask, width, height, bands, columns) {
  const horizontal = bands.filter(band => band.horizontal);
  const vertical = bands.filter(band => !band.horizontal);
  const maxRadius = Math.min(15, Math.max(6, Math.round(Math.min(width, height) * .024)));
  for (const a of horizontal) {
    for (const b of vertical) {
      const point = { x: b.middle, y: a.middle };
      if (!within(a, point.x, maxRadius) || !within(b, point.y, maxRadius) ||
          columns.some(c => Math.hypot(c.x - point.x, c.y - point.y) <= c.size / 2 + 3)) continue;
      const radius = boxAt(mask, width, height, point.x, point.y,
        Math.max(4, Math.ceil(Math.max(a.width, b.width) / 2) + 2), maxRadius);
      if (radius) columns.push({ ...point, size: radius * 2 + 1, shape: 'outline' });
    }
  }
}

function splitAtColumns(band, columns, minimum) {
  const near = columns.filter(column => columnNear(band, column)).map(column => columnAlong(band, column));
  let start = band.start;
  let end = band.end;
  for (const point of near) {
    if (Math.abs(point - start) < 14) start = point;
    else if (Math.abs(point - end) < 14) end = point;
  }
  const cuts = [start, ...near.filter(point => point > start + minimum / 2 && point < end - minimum / 2), end]
    .sort((a, b) => a - b);
  const spans = [];
  for (let i = 1; i < cuts.length; i++) {
    if (cuts[i] - cuts[i - 1] < minimum / 2) continue;
    spans.push([cuts[i - 1], cuts[i]].map(point => band.horizontal
      ? { x: point, y: band.middle } : { x: band.middle, y: point }));
  }
  return spans;
}

export function detectRasterPlan(rgba, width, height) {
  const aligned = deskew(binarize(rgba, width, height), width, height);
  const mask = aligned.mask;
  const shortSide = Math.min(width, height);
  const minimum = Math.max(22, Math.round(shortSide * .046));
  const maxGap = Math.min(17, Math.max(5, Math.round(shortSide * .021)));
  const columns = detectFilledColumns(mask, width, height, shortSide);
  const traced = [true, false].flatMap(horizontal =>
    beamBands(traceStrokes(mask, width, height, horizontal, minimum), horizontal, minimum, maxGap));
  const found = traced.length > 1100
    ? traced.sort((a, b) => Number(b.pair) - Number(a.pair) || (b.end - b.start) - (a.end - a.start)).slice(0, 1100)
    : traced;
  const structural = found.filter(band => band.pair || band.width >= 2);
  const touchesStructure = band => structural.some(other => other.horizontal !== band.horizontal &&
    within(band, other.middle, 8) && within(other, band.middle, 8) &&
    (Math.min(Math.abs(other.middle - band.start), Math.abs(other.middle - band.end)) < 13 ||
      Math.min(Math.abs(band.middle - other.start), Math.abs(band.middle - other.end)) < 13));
  const bands = found.filter(band => {
    const supported = columns.filter(column => columnNear(band, column)).length;
    if (band.pair) return supported > 0 || touchesStructure(band) || band.gap <= 7;
    if (band.width >= 2) return supported > 0 || touchesStructure(band) ||
      (band.width >= 3 && band.end - band.start < (band.horizontal ? width : height) * .65);
    return supported >= 2;
  }).sort((a, b) => a.middle - b.middle || a.start - b.start);
  addOutlineColumns(mask, width, height, bands, columns);
  const spans = bands.flatMap(band => splitAtColumns(band, columns, minimum).map(points => ({
    a: aligned.toRaster(points[0]), b: aligned.toRaster(points[1]), paired: band.pair,
  })));
  const detectedColumns = columns.filter(column => bands.some(band => columnNear(band, column)) || column.size >= 12)
    .map(column => ({ ...aligned.toRaster(column), shape: column.shape }));
  return {
    spans: spans.slice(0, 220),
    columns: detectedColumns.slice(0, 150),
    truncated: found.length < traced.length || spans.length > 220 || detectedColumns.length > 150,
  };
}

export function readRasterGeometry(image) {
  const longest = Math.max(image.naturalWidth, image.naturalHeight);
  const ratio = Math.min(1200 / longest, 1);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const result = detectRasterPlan(data, canvas.width, canvas.height);
  const original = ({ x, y }) => ({ x: x * image.naturalWidth / canvas.width, y: y * image.naturalHeight / canvas.height });
  return {
    spans: result.spans.map(span => ({ ...span, a: original(span.a), b: original(span.b) })),
    columns: result.columns.map(column => ({ ...original(column), shape: column.shape })),
    truncated: result.truncated,
    pixelScale: 1 / ratio,
  };
}
