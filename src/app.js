import {
  addReference, alignStudy, analysisExport, beamById, beamPoints, cadProject, decideCrossing, editStructuralPoint,
  discardRasterCandidate, dismissCadOutline, estimateLength, formatLength, lengthInUnit, matchesSpanLength, midpoint,
  nodeById, placeColumn, planLengthUnit, quickSpans, rasterProject, readProject, resolveCadAnnotation, reviewItems, setLength,
  setName, setPlanLengthUnit, setRasterScale, spanLengthInUnit, studyProject, traceBeam, units, updateEndpoint,
} from './model.js';
import { createPlot, reviewTitle } from './plot.js';
import { readRasterGeometry } from './raster.js';

const $ = selector => document.querySelector(selector);
const escape = value => String(value ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const number = value => Number(value.toFixed(2)).toString();
const coords = ({ x, y }) => `${number(x)}, ${number(y)}`;
const coordUnit = () => state.project.source.coordinateUnit ?? 'px';
const hasSource = () => Boolean(state.image || state.project.cadUnderlay);
const button = (label, attrs = '', style = 'secondary') =>
  `<button type="button" class="button ${style}" ${attrs}>${label}</button>`;
const unitOptions = selected => ['<option value="">เลือกหน่วย</option>',
  ...units.map(unit => `<option ${unit === selected ? 'selected' : ''}>${unit}</option>`)].join('');
const typeLabels = {
  'direct-grid': 'ระยะกำกับตรงกับช่วง', 'projected-grid': 'อ้างอิงกริดหรือฉายแนว',
  'cad-dimension': 'ระยะกำกับตรงช่วงจาก DXF', 'cad-projected': 'ฉายระยะกำกับจากกริด DXF',
  'cad-coordinates': 'คำนวณจากพิกัด DXF', 'cad-conflict': 'ตรวจระยะกำกับของ DXF',
  'pixel-calibration': 'คำนวณจากระยะอ้างอิงบนภาพ', user: 'ผู้ใช้ระบุ',
};
const drawingModes = { beam: 'วาดคาน', quick: 'วาดเร็ว', column: 'วางเสา' };

const state = {
  project: studyProject(), image: null, imageData: null, selected: 'SP-001', reviewId: null,
  pointSelection: null, tab: 'inspector', panelOpen: false, mode: 'select', draft: [], reviews: [], showImage: true,
  showDimensions: true, showReview: true, endpoint: null, editor: null, spanQuery: '', reviewFilter: 'all',
  showBeams: true, showColumns: true, viewSource: false, snap: true, midpointSnap: false,
  quickCandidates: [], drawBeamName: '', drawColumnName: '',
};
const past = [];
const future = [];
const planUnitControl = $('#plan-length-unit');
planUnitControl.innerHTML = unitOptions();
const selectionCard = $('#selection-card');
const plot = createPlot($('#plan'), () => state, onPick, placeSelectionCard);
const beamMenu = $('#beam-context');

function feedback(message = '', isError = false) {
  $('#feedback').textContent = message;
  $('#feedback').classList.toggle('error', isError);
  const inlineError = $('.edit-error');
  if (inlineError) inlineError.textContent = isError ? message : '';
}

function run(action) {
  try { action(); } catch (error) { feedback(error.message, true); }
}

function recordChange(action) {
  const version = structuredClone(state.project);
  const result = action();
  if (JSON.stringify(version) !== JSON.stringify(state.project)) {
    past.push(version);
    if (past.length > 40) past.shift();
    future.length = 0;
  }
  return result;
}

function moveHistory(from, to) {
  if (!from.length) return;
  const revision = from.pop();
  to.push(state.project);
  for (const key of Object.keys(revision.next)) {
    revision.next[key] = Math.max(revision.next[key], state.project.next[key]);
  }
  state.project = revision;
  if (!beamById(revision, state.selected)) state.selected = null;
  state.reviewId = state.editor = state.endpoint = null;
  mode('select');
  feedback(from === past ? 'ย้อนการแก้แล้ว' : 'ทำซ้ำแล้ว');
}

function mode(value) {
  closeContext();
  state.mode = value;
  state.draft = [];
  if (drawingModes[value]) {
    state.tab = 'inspector';
    state.panelOpen = true;
    state.reviewId = null;
    state.endpoint = null;
    state.editor = null;
    if (value === 'column') state.showColumns = $('#view-columns').checked = true;
    else state.showBeams = $('#view-beams').checked = true;
  }
  if (state.viewSource && value !== 'pan' && value !== 'select') {
    state.viewSource = false;
    plot.fit();
  }
  for (const control of document.querySelectorAll('.tool[id^="mode-"]')) {
    const on = control.id === `mode-${value}`;
    control.classList.toggle('active', on);
    control.setAttribute('aria-pressed', on);
  }
  $('#plan').classList.toggle('pan', value === 'pan');
  render();
}

function chooseBeam(id, focus = false) {
  state.pointSelection = null;
  state.selected = id;
  state.reviewId = null;
  state.endpoint = null;
  state.editor = null;
  state.tab = 'inspector';
  if (id && focus) plot.focus(midpoint(...beamPoints(state.project, beamById(state.project, id))));
  render();
}

function chooseReview(id, focus = false) {
  const review = state.reviews.find(item => item.id === id);
  if (!review) return;
  state.reviewId = id;
  state.pointSelection = null;
  state.selected = review.beamId ?? null;
  state.endpoint = ['start','end'].includes(review.kind) ? review.kind : null;
  state.editor = review.kind === 'conflict' ? 'length' : ['name','length'].includes(review.kind) ? review.kind : null;
  state.tab = 'inspector';
  state.panelOpen = true;
  if (focus) plot.focus(review.position, true);
  render();
  if (state.editor || state.endpoint) focusEditor();
}

function closeContext(restoreFocus = false) {
  if (beamMenu.hidden) return;
  beamMenu.hidden = true;
  if (restoreFocus) $('#plan').focus({ preventScroll: true });
}

function openContext({ beamId, location }) {
  closeContext();
  const beam = beamById(state.project, beamId);
  if (!beam) return;
  if (state.mode !== 'select') mode('select');
  chooseBeam(beam.id);
  $('#context-title').textContent = `${beam.name || 'คาน'} · ${beam.id}`;
  beamMenu.hidden = false;
  const viewport = $('#viewport');
  for (const [axis, size, property] of [['x', viewport.clientWidth, 'left'], ['y', viewport.clientHeight, 'top']]) {
    const menuSize = axis === 'x' ? beamMenu.offsetWidth : beamMenu.offsetHeight;
    beamMenu.style[property] = `${Math.max(8, Math.min(location[axis] + 6, size - menuSize - 8))}px`;
  }
  beamMenu.querySelector('button').focus({ preventScroll: true });
}

function onPick({ beamId, reviewId, coordinate, node, quickPair, context, missingMidpoint, first, pointSelection }) {
  run(() => {
    if (context) { openContext(context); return; }
    if (missingMidpoint) { feedback('ชี้ใกล้กึ่งกลางคานจนเห็นเครื่องหมายสามเหลี่ยม แล้วคลิกอีกครั้ง', true); return; }
    const { project } = state;
    switch (state.mode) {
      case 'select':
        if (reviewId) chooseReview(reviewId);
        else if (pointSelection) {
          chooseBeam(null);
          state.pointSelection = pointSelection;
          state.panelOpen = true;
          render();
        } else {
          state.panelOpen = false;
          chooseBeam(beamId ?? null);
        }
        break;
      case 'beam': {
        const position = node ?? coordinate;
        const start = first ?? state.draft[0];
        if (start) {
          const beam = recordChange(() => traceBeam(project, start, position, state.drawBeamName));
          state.draft = [];
          chooseBeam(beam.id);
          feedback(`เพิ่ม ${beam.id} แล้ว`);
        } else { state.draft.push(position); draw(); }
        break;
      }
      case 'quick': {
        if (!quickPair) return;
        const beam = recordChange(() => traceBeam(project, ...quickPair, state.drawBeamName));
        chooseBeam(beam.id);
        feedback(`เพิ่ม ${beam.id} แล้ว`);
        break;
      }
      case 'column':
        recordChange(() => placeColumn(project, node ?? coordinate, state.drawColumnName.trim()));
        render();
        feedback('เพิ่มเสาแล้ว');
        break;
      case 'reference':
        state.draft.push(coordinate);
        draw();
        if (state.draft.length === 2) {
          const form = $('#reference-form');
          form.reset();
          form.elements.unit.value = planLengthUnit(project) ?? '';
          $('#reference-error').textContent = '';
          $('#reference-dialog').showModal();
        }
        break;
      case 'align':
        state.draft.push(coordinate);
        if (state.draft.length === 3) {
          const targets = state.draft;
          state.draft = [];
          draw();
          recordChange(() => alignStudy(project, targets));
          mode('select');
          plot.fit();
          feedback('ปรับตำแหน่งผังให้ตรงกับภาพแล้ว');
        } else draw();
        break;
    }
  });
}

function draw() {
  const { mode: tool, draft, project, image } = state;
  const hints = {
    beam: draft.length ? 'คลิกจุดปลายคาน · กด Shift ค้างเพื่อล็อกแนว' :
      'คลิกหรือลากจากจุดต้นคาน · กด Shift ค้างเพื่อล็อกแนว',
    quick: state.quickCandidates.length ? 'ชี้ระหว่างสองจุด แล้วคลิกเส้นประสีน้ำเงิน' : 'ยังไม่มีช่วงว่างระหว่างจุดโครงสร้างที่ยืนยันแล้ว',
    column: 'คลิกกึ่งกลางเสา',
    reference: draft.length ? 'คลิกปลายเส้นบอกระยะ' : 'คลิกต้นเส้นบอกระยะที่ทราบค่า',
    align: `คลิกจุดกึ่งกลางเสา ${['A1', 'A4', 'C1'][draft.length]} ตามลำดับ A1 → A4 → C1`,
  };
  const midpointHint = state.midpointSnap && ['beam', 'column'].includes(tool) ? ' · จับเฉพาะกึ่งกลาง (G)' : '';
  const hint = state.viewSource ? '' :
    hints[tool] || (!project.beams.length && image ? 'ใช้ วางเสา หรือ วาดคาน เพื่อถอดตำแหน่งจากภาพ' : '');
  $('#canvas-message').textContent = hint + midpointHint;
  $('#canvas-message').hidden = !hint;
  $('#plan-status').textContent = tool !== 'select'
    ? drawingModes[tool] || (tool === 'pan' ? 'เลื่อนแปลน' : tool === 'align' ? 'จัดแนวภาพ' : 'เทียบระยะ')
    : state.selected ? `เลือก ${state.selected}` : state.reviewId ? 'เลือกจุดตรวจ' : 'เลือกสมาชิก';
  plot.draw();
}

function listRow(title, description, right, attribute, active = false) {
  return `<button class="list-item ${active ? 'active' : ''}" type="button" ${attribute}>
    <span><strong>${escape(title)}</strong><small>${escape(description)}</small></span><span class="code">${escape(right)}</span></button>`;
}

function displayLength(beam) {
  const unit = planLengthUnit(state.project);
  return beam.length.status === 'confirmed' ? formatLength(spanLengthInUnit(beam.length, unit)) : 'รอยืนยันระยะ';
}

function fillSelectionCard(beam) {
  if (!beam) { selectionCard.replaceChildren(); return; }
  const { length } = beam;
  const confirmed = length.status === 'confirmed';
  const shown = spanLengthInUnit(length, planLengthUnit(state.project));
  selectionCard.innerHTML = `<header><i></i><strong>คาน ${escape(beam.name || 'ยังไม่ระบุชื่อ')}</strong><code>${escape(beam.id)}</code></header>
    <p>${escape(spanLocation(beam))}</p>
    <div class="readout"><strong>${shown ? formatLength(shown) : '—'}</strong>
      <span class="chip ${confirmed ? 'ok' : ''}">${confirmed ? 'ยืนยันแล้ว' : 'รอยืนยันระยะ'}</span></div>
    <p class="card-source">${escape(length.source?.description || 'ยังไม่มีระยะอ้างอิง')}</p>
    <div class="card-actions">${button('แก้ไข','data-card="info"')}
      ${button(confirmed ? 'แก้ระยะ' : 'ตรวจระยะ','data-card="length"','primary')}</div>`;
}

function placeSelectionCard(point) {
  const viewport = $('#viewport');
  if (!point || state.panelOpen || state.mode !== 'select' || !state.showBeams ||
      point.x < 8 || point.x > viewport.clientWidth - 8 ||
      point.y < 64 || point.y > viewport.clientHeight - 82) {
    selectionCard.hidden = true;
    return;
  }
  selectionCard.hidden = false;
  const x = Math.max(8, Math.min(point.x - 70, viewport.clientWidth - selectionCard.offsetWidth - 8));
  const above = point.y - selectionCard.offsetHeight - 13;
  selectionCard.dataset.side = above < 62 ? 'below' : 'above';
  selectionCard.style.left = `${x}px`;
  selectionCard.style.top = `${above < 62 ? point.y + 13 : above}px`;
  selectionCard.style.setProperty('--anchor-x', `${point.x - x - 4}px`);
}

function crossingPanel(review) {
  return `<div class="span-title"><h2>ตรวจจุดเชื่อม</h2>${button('กลับรายการ', 'data-list="review"')}</div><p class="code">${coords(review.position)} ${escape(coordUnit())}</p>
    <p>ตรวจที่ตำแหน่งนี้จากแปลนหรือรูปตัด ยืนยันแยกทีละคู่คาน หากเชื่อมกลางช่วง ระบบจะสร้างช่วงย่อยให้ตรวจระยะใหม่</p>
    ${review.pairs.map(pair => `<section class="block">
      <h3>${pair.beamIds.map(id => {
        const beam = beamById(state.project, id);
        return `${escape(beam.name || '?')} <span class="code">${escape(id)}</span>`;
      }).join(' × ')}</h3>
      <div class="inline">${button('แยกกัน', `data-cross="${escape(pair.id)}" data-connect="no"`)}
        ${button('ยืนยันจุดเชื่อม', `data-cross="${escape(pair.id)}" data-connect="yes"`, 'primary')}</div>
    </section>`).join('')}`;
}

function pointPanel(node, columnId) {
  const column = state.project.columns.find(item => item.id === columnId);
  const { x, y } = node;
  return `<div class="span-title"><h2>${column ? 'ตำแหน่งเสา' : 'จุดโครงสร้าง'}</h2>
    <span class="code">${escape(column?.id ?? node.id)}</span></div>
    <p>${escape(node.evidence.description)}${node.grid ? ` · ${escape(node.grid)}` : ''}</p>
    <form class="fields edit-fields" id="point-edit" data-node="${escape(node.id)}" data-column="${escape(columnId ?? '')}">
      ${column ? `<label class="field">ชื่อเสา<input name="name" value="${escape(column.name)}" maxlength="70"></label>` : ''}
      <div class="row">
        <label class="field">X (${escape(coordUnit())})<input name="x" type="number" step="any" value="${x}" required></label>
        <label class="field">Y (${escape(coordUnit())})<input name="y" type="number" step="any" value="${y}" required></label>
      </div>
      <p class="edit-error" role="alert"></p>
      <div class="inline">${column ? button('ลบเสา', `data-discard="${escape(column.id)}"`) : ''}
      <button type="submit" class="button primary">บันทึกตำแหน่ง</button></div>
    </form>`;
}

function geometryIssuePanel(issue) {
  const details = issue.kind === 'gap'
    ? `<p>ปลายคานอยู่ที่ ${coords(issue.position)} · จุดใกล้สุดบนแนวอีกคาน ${coords(issue.target)} ${escape(coordUnit())}</p>
      ${button('แก้ปลายคาน', `data-fix-gap="${escape(issue.endpoint)}" data-member="${escape(issue.beamId)}"`)}`
    : '<p>คานสองช่วงมีต้นและปลายตำแหน่งเดียวกัน ตรวจหลักฐานของแต่ละช่วงก่อนลบช่วงที่ซ้ำ</p>';
  return `<div class="span-title"><h2>${reviewTitle[issue.kind]}</h2>${button('กลับรายการ', 'data-list="review"')}</div>
    ${details}${issue.beamIds.map(id => button(`ดู ${escape(id)}`, `data-beam="${escape(id)}"`)).join(' ')}`;
}

function measurementEvidence(beam, displayUnit) {
  const evidence = beam.measurements;
  if (!evidence?.axis) return '';
  const format = item => Number.isFinite(item.value) ? formatLength(lengthInUnit(item.value, item.unit, displayUnit)) : '—';
  const rows = evidence.dimensions.map(item => `<li>ระยะกำกับ ${escape(format(item))} · ${escape(item.handle)}</li>`);
  return `<ul class="measurement-evidence"><li>ระยะตามพิกัด ${escape(format(evidence.axis))}</li>${rows.join('')}</ul>
    ${evidence.referenceNeedsReview ? '<p>จุดปลายเปลี่ยน กรุณาตรวจหลักฐานระยะอีกครั้ง</p>' : ''}
    ${evidence.conflict && beam.length.status === 'pending' ? '<p class="form-error">ระยะกำกับขัดกับพิกัด ตรวจแล้วกรอกค่าที่ใช้พร้อมเหตุผล</p>' : ''}`;
}

function inspector(beam) {
  const [a, b] = beamPoints(state.project, beam);
  const { candidate, source, status } = beam.length;
  const displayUnit = planLengthUnit(state.project);
  const shown = spanLengthInUnit(beam.length, displayUnit);
  const ref = state.project.references.find(item => item.id === source?.referenceId);
  const sourceText = source ? `${typeLabels[source.kind] ?? source.kind} · ${source.description}` : 'ยังไม่มีระยะอ้างอิง';
  const selectedNode = state.endpoint === 'start' ? a : b;
  const otherNode = state.endpoint === 'start' ? b : a;
  const knownNodes = state.project.nodes.filter(node => node.id !== otherNode.id && node.status === 'confirmed');
  const references = state.project.references.filter(reference => reference.calibration);
  const lengthValue = shown ? escape(formatLength(shown)) : '—';
  const original = status === 'confirmed' ? beam.length : candidate && { value: candidate.value, unit: candidate.unitHint };
  const converted = original?.unit && shown?.unit && original.unit !== shown.unit;
  const location = spanLocation(beam);
  return `<div class="property-caption">คาน <span class="code">${escape(beam.id)}</span></div>
  <div class="span-title"><h2 class="beam-name">${escape(beam.name || 'ยังไม่ระบุชื่อ')}</h2>
    ${button('แก้ชื่อ', 'data-edit="name" aria-label="แก้ชื่อคาน"')}
  </div>
  <p class="beam-location">${escape(location)}</p>
  ${beam.nameStatus === 'pending' ? '<span class="chip">ชื่อรอตรวจ</span>' : ''}
  ${state.editor === 'name' ? `<form class="fields edit-fields" id="name-edit">
    <label class="field">ชื่อบนแปลน<input name="name" maxlength="70" value="${escape(beam.name)}" required></label>
    ${editActions('บันทึกชื่อ')}
  </form>` : ''}
  <section class="property-section" id="length-section">
    <div class="span-title"><h3>ระยะช่วง</h3><span class="chip ${status === 'confirmed' ? 'ok' : ''}">${status === 'confirmed' ? 'ยืนยันแล้ว' : 'รอยืนยันระยะ'}</span></div>
    <div class="dimension-value">${lengthValue}${status === 'pending' && candidate ? '<span>ค่าจากแบบหรือค่าประมาณ</span>' : ''}</div>
    <p>${escape(sourceText)}${ref ? ` <span class="code">[${escape(ref.id)}]</span>` : ''}
    ${converted ? `<br>ค่าที่บันทึกไว้ ${escape(formatLength(original))}` : ''}</p>
    ${measurementEvidence(beam, displayUnit)}
    ${state.editor === 'length' ? `<form class="fields edit-fields" id="length-edit">
      <div class="row">
        <label class="field">ความยาว<input name="value" type="number" min="0" step="any" required value="${escape(shown?.value ?? '')}"></label>
        <label class="field">หน่วย<select name="unit" required>${unitOptions(shown?.unit ?? displayUnit)}</select></label>
      </div>
      <label class="field">ที่มาเมื่อแก้ค่า<input name="source" value="${source?.kind === 'user' ? escape(source.description) : ''}" placeholder="เช่น รูปขยายหรือแบบฉบับแก้ไข"></label>
      ${editActions('ยืนยันระยะ')}
    </form>` : `<div class="inline property-actions">
      ${button(status === 'confirmed' ? 'แก้ระยะ' : 'ตรวจระยะ', 'data-edit="length"', status === 'confirmed' ? 'secondary' : 'primary')}
      ${references.length ? button('ใช้ระยะเทียบ', 'data-edit="estimate"') : ''}
    </div>`}
    ${state.editor === 'estimate' ? `<form id="estimate-edit" class="fields edit-fields">
      <label class="field">ระยะอ้างอิง<select name="reference">${references.map(item =>
        `<option value="${escape(item.id)}">${escape(item.note)}</option>`).join('')}</select></label>
      ${editActions('คำนวณค่ารอตรวจ')}
    </form>` : ''}
  </section>
  <section class="property-section">
    <div class="span-title"><h3>จุดต้น–ปลาย</h3><span class="help">พิกัดแปลน · ${escape(coordUnit())}</span></div>
    <div class="endpoints">${[['start', a, 'จุดต้น'], ['end', b, 'จุดปลาย']].map(([side, node, label]) =>
      `<button type="button" class="endpoint ${state.endpoint === side ? 'active' : ''}" data-endpoint="${side}"
      aria-expanded="${state.endpoint === side}" title="${escape(node.evidence.description)}">
      <span><strong>${label}${node.grid ? ` · ${escape(node.grid)}` : ''}</strong>
      <small class="code">${escape(node.id)} · ${coords(node)}</small></span>
      <span class="endpoint-edit-label">${node.status === 'pending' ? 'ตรวจ' : 'แก้'}</span></button>`).join('')}</div>
    ${state.endpoint ? `<form class="fields edit-fields" id="endpoint-edit">
      <label class="field">ใช้จุดโครงสร้างที่มีอยู่
        <select name="node"><option value="">ยืนยันหรือแก้พิกัดด้านล่าง</option>
        ${knownNodes.map(node => `<option value="${escape(node.id)}">${escape(node.grid || node.id)} (${coords(node)})</option>`).join('')}</select>
      </label>
      <div class="row"><label class="field">X<input name="x" type="number" step="any" required value="${selectedNode.x}"></label>
        <label class="field">Y<input name="y" type="number" step="any" required value="${selectedNode.y}"></label></div>
      ${editActions('บันทึกตำแหน่ง')}
    </form>` : ''}
  </section>
  ${beam.note ? `<p class="beam-note">${escape(beam.note)}</p>` : ''}
  ${button('ลบช่วงคาน', `data-discard="${escape(beam.id)}"`)}`;
}

function annotationPanel(item) {
  return `<div class="span-title"><h2>ตรวจป้ายคาน ${escape(item.name)}</h2>${button('กลับรายการ', 'data-list="review"')}</div>
    <p class="code">DXF ${escape(item.handle)} · ${coords(item.position)} ${escape(coordUnit())}</p>
    <p>เลือกช่วงที่ป้ายนี้อ้างถึงจากแปลนต้นฉบับ</p>
    <form id="annotation-edit" class="fields" data-handle="${escape(item.handle)}">
      <label class="field">ช่วงคาน<select name="beam" required><option value="">เลือกช่วงคาน</option>
      ${state.project.beams.map(beam => `<option value="${escape(beam.id)}">${escape(beam.id)} · ${escape(beam.name || '?')} · ${escape(spanLocation(beam))}</option>`).join('')}
      </select></label>
      ${editActions('กำหนดชื่อจากป้าย')}
      ${button('ข้ามป้ายนี้', `data-annotation-dismiss="${escape(item.handle)}"`)}
    </form>`;
}

function outlinePanel(item) {
  return `<div class="span-title"><h2>ตรวจแนวต้นฉบับ</h2>${button('กลับรายการ', 'data-list="review"')}</div>
    <p class="code">DXF ${escape(item.handle)} · ${coords(item.a)} → ${coords(item.b)} ${escape(coordUnit())}</p>
    <p>เส้นนี้มีหลักฐานในเลเยอร์คาน ตรวจแบบต้นฉบับเพื่อพิจารณาว่าต้องเพิ่มช่วงคานหรือไม่</p>
    <div class="inline">${button('วาดเทียบต้นฉบับ', 'data-outline-trace', 'primary')}
    ${button('ตรวจแล้ว', `data-outline-dismiss="${escape(item.id)}"`)}</div>`;
}

function editActions(label) {
  return `<p class="edit-error" role="alert"></p>
    <div class="inline">${button('ยกเลิก', 'data-edit="close"')}<button class="button primary" type="submit">${label}</button></div>`;
}

const locationNames = { AE: 'ขอบขวาแนว A', BE: 'ขอบขวาแนว B', M2: 'กลางช่องฝั่งกริด 2',
  M3: 'กลางช่องฝั่งกริด 3', S3: 'ขอบ S4 ฝั่งกริด 3', S4: 'ขอบ S4 ฝั่งกริด 4' };
function spanLocation(beam) {
  if (beam.location) return beam.location.split('–').map(key => locationNames[key] ?? key).join(' ถึง ');
  return beamPoints(state.project, beam).map(node => node.grid || node.id).join(' ถึง ');
}

function spanList() {
  const query = state.spanQuery.toLocaleLowerCase().trim();
  return state.project.beams.filter(beam =>
    [beam.id, beam.name, beam.location, spanLocation(beam)].some(value => value.toLocaleLowerCase().includes(query)),
  ).map(beam => listRow(beam.name || 'ยังไม่ระบุชื่อ', `${spanLocation(beam)} · ${displayLength(beam)}`,
    beam.id, `data-beam="${escape(beam.id)}"`, beam.id === state.selected)).join('') || '<p>ไม่พบช่วงคาน</p>';
}

const reviewFilters = [
  ['all','ทั้งหมด'], ['crossing','จุดเชื่อม'], ['column','เสา'], ['length','ระยะ'], ['issues','คานซ้ำและปลายหลุด'], ['geometry','ชื่อและปลายคาน'],
];
function matchesReview(item, filter) {
  return filter === 'all' || item.kind === filter ||
    (filter === 'length' && item.kind === 'conflict') ||
    (filter === 'issues' && ['duplicate', 'gap'].includes(item.kind)) ||
    (filter === 'geometry' && ['name', 'start', 'end', 'annotation', 'outline'].includes(item.kind));
}

function reviewList() {
  const items = state.reviews.filter(item => matchesReview(item, state.reviewFilter));
  const filters = reviewFilters.map(([value, name]) => `<button class="filter" type="button" data-filter="${value}"
    aria-pressed="${value === state.reviewFilter}">${name} <span>${state.reviews.filter(item => matchesReview(item, value)).length}</span></button>`).join('');
  const rows = items.map(item => {
    const span = beamById(state.project, item.beamId);
    const subject = item.columnId ? `${item.columnId} · เสาจากภาพ` : span ? `${span.id} · ${span.name || '?'} · ${spanLocation(span)}` :
      item.beamIds ? item.beamIds.join(' / ') : item.pairs ? item.pairs.map(pair => pair.beamIds.join(' + ')).join(' / ') :
      [item.name, `DXF ${item.handle}`].filter(Boolean).join(' · ');
    return listRow(reviewTitle[item.kind], subject, coords(item.position), `data-review="${escape(item.id)}"`);
  }).join('');
  return `<h2>ตรวจโมเดล</h2><div class="filters" role="group" aria-label="ประเภทจุดรอตรวจ">${filters}</div>
    <div class="list">${rows || '<p>ไม่มีจุดรอตรวจในกลุ่มนี้</p>'}</div>`;
}

function drawingProperties() {
  const column = state.mode === 'column';
  const key = column ? 'drawColumnName' : 'drawBeamName';
  const label = column ? 'ชื่อเสา' : 'ชื่อคาน';
  const hint = column ? 'คลิกวางเสาต่อเนื่องบนแปลน' : state.mode === 'quick'
    ? 'ใช้ช่วงระหว่างจุดโครงสร้างที่ยืนยันแล้ว โปรแกรมข้ามแนวที่มีคานอยู่'
    : 'ชี้ใกล้จุดโครงสร้างเพื่อจับจุด แล้วคลิกต้นและปลายคานตามลำดับ';
  return `<h2>${drawingModes[state.mode]}</h2><p>${hint}</p>
    <label class="field">ชื่อล่วงหน้า
      <input id="draw-name" data-name-key="${key}" value="${escape(state[key])}" maxlength="70"
        placeholder="${label}" autocomplete="off">
    </label><p class="draw-help">ใช้ชื่อนี้กับสมาชิกที่วางถัดไป</p>
    ${button('จบการวาด', 'data-finish-drawing')}`;
}

function render() {
  const { project } = state;
  state.reviews = reviewItems(project);
  state.quickCandidates = state.mode === 'quick' ? quickSpans(project) : [];
  $('#source-name').textContent = project.source.name;
  const automaticUnit = planLengthUnit({ source: project.source });
  planUnitControl.options[0].textContent = automaticUnit ? `ตามไฟล์ (${automaticUnit})` : 'เลือกหน่วย';
  planUnitControl.value = project.lengthUnit ?? '';
  $('#stats').innerHTML = [['เสา', project.columns.length], ['ช่วงคาน', project.beams.length]]
    .map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('');
  $('#review-count').textContent = state.reviews.length;
  $('#layer-review-count').textContent = state.reviews.length;
  $('#footer-review-count').textContent = state.reviews.length;
  $('#undo').disabled = !past.length;
  $('#redo').disabled = !future.length;
  $('#source-note').textContent = project.source.kind === 'cad'
    ? `${project.source.planTitle} · ${project.source.unitEvidence} · พิกัดแปลน ${coordUnit()}`
    : project.source.kind === 'raster-study' ? `ภาพอ้างอิง 1280 × 720 px · มาตราส่วนที่พิมพ์ 1:100 · ${project.source.unitEvidence}`
    : 'พิกัดภาพเก็บเป็นพิกเซล ระบุค่าจริงพร้อมหน่วยและที่มาก่อนยืนยันระยะ';
  $('#source-name').title = `${project.source.name}\n${$('#source-note').textContent}`;
  $('#overlay-layer').hidden = !hasSource();
  $('#view-image').disabled = !hasSource();
  $('#view-source').disabled = !hasSource();
  $('#view-source').setAttribute('aria-pressed', state.viewSource);
  $('#view-source').title = hasSource() ? '' : 'นำเข้าไฟล์เพื่อดูแบบต้นฉบับ';
  $('#view-model').setAttribute('aria-pressed', !state.viewSource);
  $('#mode-align').hidden = !state.image || !project.source.anchors;
  for (const tab of ['inspector', 'spans', 'review']) {
    const control = $(`#tab-${tab}`);
    const active = state.tab === tab;
    control.classList.toggle('active', active);
    control.setAttribute('aria-pressed', active);
  }
  const currentReview = state.reviews.find(item => item.id === state.reviewId);
  const beam = beamById(project, state.selected);
  fillSelectionCard(beam);
  const panelChanged = $('#details').hidden === state.panelOpen;
  $('#details').hidden = !state.panelOpen;
  let content;
  if (state.tab === 'spans') {
    content = `<h2>ช่วงคาน</h2><label class="field search">ค้นหาชื่อ รหัส หรือกริด
      <input id="span-search" type="search" placeholder="เช่น B1, SP-009, A1" value="${escape(state.spanQuery)}"></label>
      <div class="list" id="span-list">${spanList()}</div>`;
  } else if (state.tab === 'review') {
    content = reviewList();
  } else if (drawingModes[state.mode]) {
    content = drawingProperties();
  } else if (currentReview?.kind === 'crossing') {
    content = crossingPanel(currentReview);
  } else if (currentReview?.kind === 'column') {
    content = pointPanel(currentReview.position, currentReview.columnId);
  } else if (['duplicate', 'gap'].includes(currentReview?.kind)) {
    content = geometryIssuePanel(currentReview);
  } else if (state.pointSelection && nodeById(project, state.pointSelection.nodeId)) {
    content = pointPanel(nodeById(project, state.pointSelection.nodeId), state.pointSelection.columnId);
  } else if (currentReview?.kind === 'annotation') {
    content = annotationPanel(currentReview);
  } else if (currentReview?.kind === 'outline') {
    content = outlinePanel(currentReview);
  } else if (beam) {
    content = inspector(beam);
  } else {
    content = '<h2>ยังไม่ได้เลือกคาน</h2><p>คลิกแนวคานกลางแปลน หรือค้นหาชื่อและรหัสในช่วงคาน</p>' +
      button('เปิดรายการช่วงคาน', 'data-list="spans"');
  }
  $('#panel').innerHTML = content;
  if (panelChanged) plot.fitIfHome();
  draw();
}

function focusEditor() {
  const form = state.endpoint ? $('#endpoint-edit') : state.editor ? $(`#${state.editor}-edit`) : null;
  if (!form) return;
  form.querySelector('input, select')?.focus({ preventScroll: true });
  const panel = $('#panel');
  const overflow = form.getBoundingClientRect().bottom - panel.getBoundingClientRect().bottom;
  if (overflow > 0) panel.scrollTop += overflow + 12;
}

function openEditor(editor, toggle = false) {
  state.panelOpen = true;
  state.tab = 'inspector';
  if (editor === 'start' || editor === 'end') {
    state.endpoint = toggle && state.endpoint === editor ? null : editor;
    state.editor = null;
    if (state.endpoint) {
      const points = beamPoints(state.project, beamById(state.project, state.selected));
      plot.focus(points[state.endpoint === 'start' ? 0 : 1]);
    }
  } else {
    state.endpoint = null;
    state.editor = editor === 'close' ? null : editor;
  }
  render();
  focusEditor();
}

$('#panel').addEventListener('input', event => {
  if (event.target.id === 'draw-name') {
    state[event.target.dataset.nameKey] = event.target.value;
    return;
  }
  if (event.target.id !== 'span-search') return;
  state.spanQuery = event.target.value;
  $('#span-list').innerHTML = spanList();
});

$('#panel').addEventListener('click', event => {
  const control = event.target.closest('button');
  if (!control) return;
  if (control.hasAttribute('data-finish-drawing')) { mode('select'); return; }
  const { beam, review, endpoint, cross, connect, edit, filter, list } = control.dataset;
  if (control.hasAttribute('data-outline-trace')) {
    const outline = state.reviews.find(item => item.id === state.reviewId && item.kind === 'outline');
    if (!outline) return;
    state.showImage = $('#view-image').checked = true;
    plot.focus(outline.position);
    mode('beam');
    state.reviewId = outline.id;
    draw();
    return;
  }
  if (control.dataset.outlineDismiss) {
    run(() => {
      recordChange(() => dismissCadOutline(state.project, control.dataset.outlineDismiss));
      state.reviewId = null;
      state.tab = 'review';
      render();
    });
    return;
  }
  if (control.dataset.annotationDismiss) {
    run(() => {
      recordChange(() => resolveCadAnnotation(state.project, control.dataset.annotationDismiss));
      state.reviewId = null;
      state.tab = 'review';
      render();
    });
    return;
  }
  if (control.dataset.fixGap) {
    chooseBeam(control.dataset.member, true);
    openEditor(control.dataset.fixGap);
    return;
  }
  if (control.dataset.discard) {
    run(() => {
      recordChange(() => discardRasterCandidate(state.project, control.dataset.discard));
      state.selected = null;
      state.pointSelection = null;
      state.reviewId = null;
      state.tab = 'review';
      render();
      feedback('เอาแนวหรือตำแหน่งที่เลือกออกแล้ว');
    });
    return;
  }
  if (filter) { state.reviewFilter = filter; render(); }
  if (list) { state.tab = list; render(); }
  if (edit) openEditor(edit);
  if (beam) chooseBeam(beam, true);
  if (review) chooseReview(review, true);
  if (endpoint) openEditor(endpoint, true);
  if (cross) run(() => {
    const pair = state.reviews.find(item => item.id === state.reviewId).pairs.find(item => item.id === cross);
    const selected = recordChange(() => decideCrossing(state.project, pair, connect === 'yes'));
    if (connect === 'yes') chooseBeam(selected);
    else {
      state.tab = 'review';
      state.reviewId = null;
      render();
    }
    feedback(connect === 'yes' ? 'บันทึกจุดเชื่อมแล้ว' : 'บันทึกให้คานทั้งสองแยกกันแล้ว');
  });
});

$('#panel').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.target;
  const data = new FormData(form);
  const beam = beamById(state.project, state.selected);
  run(() => {
    if (form.id === 'annotation-edit') {
      const id = data.get('beam');
      recordChange(() => resolveCadAnnotation(state.project, form.dataset.handle, id));
      chooseBeam(id, true);
      feedback('กำหนดชื่อจากป้ายแล้ว');
      return;
    }
    if (form.id === 'point-edit') {
      recordChange(() => editStructuralPoint(state.project, form.dataset.node, {
        x: Number(data.get('x')), y: Number(data.get('y')), name: data.get('name') ?? '',
        columnId: form.dataset.column,
      }));
      state.pointSelection = { nodeId: form.dataset.node, columnId: form.dataset.column };
    }
    if (form.id === 'name-edit') recordChange(() => setName(beam, data.get('name')));
    if (form.id === 'length-edit') {
      const value = Number(data.get('value'));
      const unit = data.get('unit');
      const description = data.get('source').trim();
      const sameLength = matchesSpanLength(beam.length, value, unit);
      const sameNote = !description || (beam.length.source?.kind === 'user' && description === beam.length.source.description);
      if (beam.length.status !== 'confirmed' || !sameLength || !sameNote) {
        recordChange(() => setLength(beam, value, unit, description, !description && sameLength));
      }
    }
    if (form.id === 'endpoint-edit') {
      recordChange(() => updateEndpoint(state.project, beam, state.endpoint, {
        x: Number(data.get('x')), y: Number(data.get('y')), id: data.get('node'),
      }));
      state.endpoint = null;
    }
    if (form.id === 'estimate-edit') {
      recordChange(() => estimateLength(state.project, beam, state.project.references.find(ref => ref.id === data.get('reference'))));
    }
    state.reviewId = null;
    state.editor = null;
    render();
    feedback(form.id === 'estimate-edit' ? 'เพิ่มค่าประมาณสำหรับตรวจยืนยันแล้ว' : 'บันทึกและอัปเดตแปลนแล้ว');
  });
});

planUnitControl.addEventListener('change', () => run(() => {
  const form = $('#panel form[id]');
  const draftData = form && new FormData(form);
  const unit = planUnitControl.value || null;
  recordChange(() => setPlanLengthUnit(state.project, unit));
  render();
  if (form && draftData) {
    const updated = document.getElementById(form.id);
    if (updated) {
      if (form.id === 'length-edit') {
        const currentUnit = draftData.get('unit');
        const amount = draftData.get('value');
        const targetUnit = updated.elements.unit.value || currentUnit;
        if (amount !== '') draftData.set('value', lengthInUnit(Number(amount), currentUnit, targetUnit).value);
        draftData.set('unit', targetUnit);
      }
      for (const [name, value] of draftData) {
        if (updated.elements.namedItem(name)) updated.elements.namedItem(name).value = value;
      }
    }
  }
  const activeUnit = planLengthUnit(state.project);
  feedback(activeUnit ? `แสดงระยะทั้งแปลนเป็น ${activeUnit}` : 'แสดงระยะตามหน่วยที่บันทึกไว้');
}));

function openPanel(tab) {
  if (state.viewSource) switchView(false);
  state.panelOpen = true;
  state.tab = tab;
  if (state.mode !== 'select') mode('select');
  else render();
}

function closePanel() {
  state.panelOpen = false;
  state.editor = state.endpoint = null;
  render();
  $('#plan').focus({ preventScroll: true });
}

function switchView(original) {
  if (original && !hasSource()) return;
  state.viewSource = original;
  state.panelOpen = false;
  mode(original ? 'pan' : 'select');
  plot.fit();
}

$('#view-model').addEventListener('click', () => switchView(false));
$('#view-source').addEventListener('click', () => switchView(true));
$('#show-spans').addEventListener('click', () => openPanel('spans'));
$('#show-reviews').addEventListener('click', () => openPanel('review'));
$('#close-panel').addEventListener('click', closePanel);
selectionCard.addEventListener('click', event => {
  const action = event.target.closest('[data-card]')?.dataset.card;
  if (action === 'info') openPanel('inspector');
  if (action === 'length') openEditor('length');
});
for (const tab of ['inspector', 'spans', 'review']) {
  $(`#tab-${tab}`).addEventListener('click', () => { state.tab = tab; render(); });
}
for (const tool of ['select', 'beam', 'quick', 'column', 'reference', 'align', 'pan']) {
  $(`#mode-${tool}`).addEventListener('click', () => { feedback(); mode(tool); });
}
for (const [id, key] of [['view-image','showImage'], ['view-dims','showDimensions'], ['view-review','showReview'],
  ['view-beams','showBeams'], ['view-columns','showColumns']]) {
  $(`#${id}`).addEventListener('change', event => { state[key] = event.target.checked; draw(); });
}
const shortcuts = { v: 'select', h: 'pan', b: 'beam', q: 'quick', c: 'column', m: 'reference' };
function toggleSnap() {
  state.snap = !state.snap;
  $('#snap-toggle').setAttribute('aria-pressed', state.snap);
  $('#snap-toggle strong').textContent = state.snap ? 'เปิด' : 'ปิด';
  draw();
}
$('#snap-toggle').addEventListener('click', toggleSnap);
function toggleMidpoint() {
  state.midpointSnap = !state.midpointSnap;
  $('#snap-midpoint').setAttribute('aria-pressed', state.midpointSnap);
  feedback(state.midpointSnap ? 'เปิดจับเฉพาะกึ่งกลางคาน' : 'ปิดจับเฉพาะกึ่งกลางคาน');
  draw();
}
$('#snap-midpoint').addEventListener('click', toggleMidpoint);
$('#undo').addEventListener('click', () => moveHistory(past, future));
$('#redo').addEventListener('click', () => moveHistory(future, past));
beamMenu.addEventListener('click', event => {
  const command = event.target.closest('[data-context]')?.dataset.context;
  if (!command) return;
  closeContext(true);
  if (command === 'info') openPanel('inspector');
  else openEditor(command);
});
beamMenu.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    event.stopPropagation();
    closeContext(true);
  }
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  event.preventDefault();
  const items = [...beamMenu.querySelectorAll('button')];
  const index = items.indexOf(event.target);
  items[(index + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
});
beamMenu.addEventListener('focusout', event => {
  if (event.relatedTarget && !beamMenu.contains(event.relatedTarget)) closeContext();
});
document.addEventListener('pointerdown', event => {
  if (!beamMenu.contains(event.target)) closeContext();
});
document.addEventListener('keydown', event => {
  if (event.altKey || event.repeat ||
      event.target.closest?.('input:not([type=checkbox]):not([type=radio]), select, textarea, [contenteditable]') ||
      document.querySelector('dialog[open]')) return;
  if (event.ctrlKey || event.metaKey) {
    const key = event.key.toLowerCase();
    if (key === 'z' || key === 'y') {
      event.preventDefault();
      if (event.shiftKey || key === 'y') moveHistory(future, past);
      else moveHistory(past, future);
    }
    return;
  }
  const tool = shortcuts[event.key.toLowerCase()];
  if (tool) { event.preventDefault(); feedback(); mode(tool); }
  if (event.key.toLowerCase() === 'g') { event.preventDefault(); toggleMidpoint(); }
  if (event.key.toLowerCase() === 's') { event.preventDefault(); toggleSnap(); }
  if ((event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') && event.target === $('#plan')) {
    event.preventDefault();
    plot.openSelectedMenu();
  }
  if (event.key === 'Escape') {
    if (state.mode !== 'select') mode('select');
    else if (state.endpoint || state.editor) {
      state.endpoint = null;
      state.editor = null;
      render();
    } else if (state.panelOpen) closePanel();
    else if (state.selected || state.reviewId) {
      chooseBeam(null);
    }
  }
});

$('#zoom-in').addEventListener('click', () => plot.zoom(1.28));
$('#zoom-out').addEventListener('click', () => plot.zoom(1 / 1.28));
$('#zoom-fit').addEventListener('click', plot.fit);
$('#fullscreen').addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await $('#workspace').requestFullscreen();
  } catch {
    plot.fit();
  }
});

$('#cancel-reference').addEventListener('click', () => $('#reference-dialog').close());
$('#reference-dialog').addEventListener('close', () => mode('select'));
$('#reference-form').addEventListener('submit', event => {
  event.preventDefault();
  const data = new FormData(event.target);
  try {
    recordChange(() => {
      const ref = addReference(state.project, ...state.draft, Number(data.get('value')), data.get('unit'), data.get('source'));
      if (state.project.source.coordinateUnit === 'px') setRasterScale(state.project, ref);
    });
    $('#reference-dialog').close();
    mode('select');
    feedback('บันทึกระยะอ้างอิงและอัปเดตค่ารอตรวจแล้ว');
  } catch (error) { $('#reference-error').textContent = error.message; }
});

function decodeImage(uri) {
  return new Promise((resolve, reject) => {
    if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(uri)) {
      reject(new Error('ข้อมูลภาพในไฟล์ไม่ใช่ PNG, JPEG หรือ WebP'));
      return;
    }
    const image = new Image();
    image.onload = () => {
      if (image.naturalWidth * image.naturalHeight > 35e6) reject(new Error('ภาพมีขนาดเกิน 35 ล้านพิกเซล'));
      else resolve(image);
    };
    image.onerror = () => reject(new Error('เปิดข้อมูลภาพไม่ได้'));
    image.src = uri;
  });
}

async function readRaster(file) {
  if (file.size > 20 * 1024 * 1024) throw new Error('ภาพต้องมีขนาดไม่เกิน 20 MB');
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const starts = (...signature) => signature.every((byte, index) => byte === bytes[index]);
  let format;
  if (starts(137, 80, 78, 71, 13, 10, 26, 10)) format = 'png';
  if (starts(255, 216, 255)) format = 'jpeg';
  if (starts(82, 73, 70, 70) && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') format = 'webp';
  if (!format) throw new Error('ไฟล์ภาพต้องเป็น PNG, JPEG หรือ WebP');
  const imageData = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('อ่านไฟล์ภาพไม่ได้'));
    reader.readAsDataURL(new Blob([file], { type: `image/${format}` }));
  });
  return { imageData, image: await decodeImage(imageData), format };
}

let importAttempt = 0;
let cadSession = null;
let cadPlans = null;
const cadChoice = $('#cad-choice');
const cadSelect = $('#cad-plan');
const cadSettings = $('#cad-settings');
const importDialog = $('#import-dialog');
const fileInput = $('#file');
const importForm = $('#import-form');
const importSubmit = $('#import-form button[type=submit]');

function clearCadImport() {
  cadSession?.close();
  cadSession = null;
  cadPlans = null;
  cadChoice.hidden = true;
  cadSettings.hidden = true;
  importSubmit.textContent = 'เปิดไฟล์';
}

function startCadSession() {
  const worker = new Worker(new URL('./cad-worker.js', import.meta.url), { type: 'module' });
  let cancel;
  return {
    request(message, transfer = []) {
      return new Promise((resolve, reject) => {
        const finish = (action, value) => {
          clearTimeout(timeout);
          worker.onmessage = worker.onerror = null;
          cancel = null;
          action(value);
        };
        const timeout = setTimeout(() => {
          worker.terminate();
          finish(reject, new Error('อ่าน CAD ใช้เวลานานเกินไป เลือกไฟล์อีกครั้ง'));
        }, 45000);
        cancel = () => finish(reject, new Error('ยกเลิกการนำเข้า'));
        worker.onmessage = ({ data }) => data.error ? finish(reject, new Error(data.error)) : finish(resolve, data);
        worker.onerror = () => finish(reject, new Error('โหลดตัวอ่าน CAD ไม่สำเร็จ'));
        worker.postMessage(message, transfer);
      });
    },
    close() { cancel?.(); worker.terminate(); },
  };
}

function showCadSettings(info) {
  const layers = info.layers;
  const format = info.format;
  const suggested = {
    beamLayer: ['BEAM', 'BEAMS'], columnLayer: ['CO', 'COLS', 'COLUMN'], gridLayer: ['GL', 'GRID'],
  };
  for (const select of cadSettings.querySelectorAll('[data-cad-role]')) {
    select.replaceChildren(new Option('ตรวจอัตโนมัติ', ''),
      ...layers.map(layer => new Option(`${layer.name} (${layer.count})`, layer.name)));
    if (format === 'DXF') {
      for (const name of suggested[select.name]) {
        const match = layers.find(layer => layer.name.toUpperCase() === name);
        if (match) { select.value = match.name; break; }
      }
    }
  }
  $('#cad-unit').innerHTML = unitOptions();
  $('#cad-unit').options[0].textContent = info.unit ? `ตามไฟล์ (${info.unit})` : 'ตามไฟล์ · ยังไม่ยืนยัน';
  $('#cad-elevation').replaceChildren(new Option('ตามแผ่น / ทุกระดับ', ''), ...(info.elevations ?? []).map(z => new Option(z, z)));
  cadSettings.querySelector('[name=beamMode]').value = format === 'DXF' ? 'centerlines' : 'outlines';
  $('#cad-summary').textContent = `${format} · ${layers.length} เลเยอร์ · ${info.unit ? `หน่วยไฟล์ ${info.unit}` : 'ไฟล์ยังไม่ระบุหน่วย'}`;
  cadSettings.hidden = false;
  importSubmit.textContent = 'สร้างโมเดล';
}

$('#open-import').addEventListener('click', () => {
  importAttempt++;
  clearCadImport();
  importForm.reset();
  importSubmit.disabled = false;
  $('#sample-option').hidden = true;
  $('#import-error').textContent = '';
  $('#import-progress').textContent = '';
  importDialog.showModal();
});
$('#cancel-import').addEventListener('click', () => importDialog.close());
importDialog.addEventListener('close', () => { importAttempt++; clearCadImport(); });
cadSettings.addEventListener('change', () => { cadPlans = null; cadChoice.hidden = true; });
fileInput.addEventListener('change', () => {
  importAttempt++;
  clearCadImport();
  importSubmit.disabled = false;
  $('#import-error').textContent = '';
  $('#sample-option').hidden = !/\.(png|jpe?g|webp)$/i.test(fileInput.files[0]?.name ?? '');
});
$('#import-form').addEventListener('submit', async event => {
  event.preventDefault();
  const submit = event.submitter;
  const file = fileInput.files[0];
  if (!file) return;
  submit.disabled = true;
  const attempt = importAttempt;
  const useStudy = $('#use-study').checked;
  $('#import-error').textContent = '';
  try {
    if (file.size > 28 * 1024 * 1024) throw new Error('ไฟล์มีขนาดเกิน 28 MB');
    let project;
    let image = null;
    let imageData = null;
    let align = false;
    let recognition = null;
    if (/\.json$/i.test(file.name)) {
      if (file.size > 20 * 1024 * 1024) throw new Error('โครงการ JSON ต้องมีขนาดไม่เกิน 20 MB');
      const parsed = JSON.parse(await file.text());
      project = readProject(parsed);
      if (parsed.imageData) {
        imageData = parsed.imageData;
        image = await decodeImage(imageData);
      }
    } else if (/\.dxf$/i.test(file.name)) {
      if (!cadSession) {
        if (location.protocol === 'file:') throw new Error('เปิด BeamPlan ผ่าน localhost เพื่อใช้ตัวอ่าน CAD');
        $('#import-progress').textContent = 'กำลังสำรวจแบบ CAD…';
        const buffer = await file.arrayBuffer();
        if (!importDialog.open || attempt !== importAttempt) return;
        cadSession = startCadSession();
        try {
          const { info } = await cadSession.request({ buffer, name: file.name }, [buffer]);
          if (importDialog.open && attempt === importAttempt) showCadSettings(info);
        } catch (error) {
          if (attempt === importAttempt) clearCadImport();
          throw error;
        }
        return;
      }
      if (!cadPlans) {
        const settings = new FormData(importForm);
        const options = Object.fromEntries(['unit', 'coordinates', 'story', 'elevation', 'beamMode',
          'beamLayer', 'columnLayer', 'gridLayer'].map(key => [key, settings.get(key)]));
        $('#import-progress').textContent = 'กำลังสร้างโมเดลคานและเสา…';
        const { plans } = await cadSession.request({ options });
        if (!importDialog.open || attempt !== importAttempt) return;
        cadPlans = plans;
        if (plans.length > 1) {
          cadSelect.replaceChildren(...plans.map((plan, index) =>
            new Option(`${plan.source.planTitle} · คาน ${plan.spans.length} · เสา ${plan.columns.length}`, index)));
          cadChoice.hidden = false;
          cadSelect.focus();
          return;
        }
      }
      project = cadProject(cadPlans[cadChoice.hidden ? 0 : Number(cadSelect.value)]);
      recognition = project.source.recognition;
    } else if (!/\.(png|jpe?g|webp)$/i.test(file.name)) {
      throw new Error('ฉบับนี้รองรับ DXF แบบข้อความ ภาพ PNG/JPEG/WebP และโครงการ JSON เท่านั้น');
    } else {
      const raster = await readRaster(file);
      ({ image, imageData } = raster);
      if (file.size > 20 * 1024 * 1024) throw new Error('ภาพที่บันทึกพร้อมโครงการต้องมีขนาดไม่เกิน 20 MB');
      const imageSize = { width: image.naturalWidth, height: image.naturalHeight };
      const imageSource = { name: file.name, format: raster.format, coordinateUnit: 'px', imageSize };
      if (!useStudy) {
        $('#import-progress').textContent = 'กำลังอ่านแนวคานและตำแหน่งเสาจากภาพ…';
        await new Promise(resolve => setTimeout(resolve, 0));
        if (!importDialog.open || attempt !== importAttempt) return;
        project = rasterProject(imageSource, readRasterGeometry(image));
        recognition = project.source.recognition;
      } else project = studyProject();
      if (useStudy) {
        Object.assign(project.source, imageSource);
        const { width, height } = imageSize;
        if (Math.abs(width / height - 1280 / 720) <= .01) {
          const targets = project.source.anchors.map(point => ({ x: point.x * width / 1280, y: point.y * height / 720 }));
          alignStudy(project, targets);
          project.source.registration = 'same-frame-assumed';
        } else align = true;
      }
    }
    if (!importDialog.open || attempt !== importAttempt) return;
    past.length = future.length = 0;
    const selected = project.source.kind === 'cad' ? null : project.beams[0]?.id ?? null;
    Object.assign(state, { project, image, imageData, selected, reviews: [], reviewId: null,
      endpoint: null, editor: null, pointSelection: null, spanQuery: '', reviewFilter: 'all', tab: 'inspector',
      drawBeamName: '', drawColumnName: '', viewSource: false, panelOpen: false,
      showBeams: true, showColumns: true, showDimensions: true, showReview: true });
    $('#coords').textContent = `X, Y · ${coordUnit()}`;
    for (const layer of ['beams', 'columns', 'dims', 'review']) $(`#view-${layer}`).checked = true;
    const hasDetectedPlan = recognition && (recognition.spans || recognition.columns);
    $('#view-image').checked = state.showImage = !hasDetectedPlan;
    importDialog.close();
    mode(align ? 'align' : 'select');
    if (align) plot.fitImage();
    else plot.fit();
    if (recognition) {
      const summary = hasDetectedPlan
        ? `พล็อตจากไฟล์นี้แล้ว · คาน ${recognition.spans} ช่วง · เสา ${recognition.columns} จุด · เปิดรอตรวจเพื่อยืนยัน`
        : 'ยังไม่พบแนวคานหรือเสาที่อ่านได้ เปิดภาพต้นฉบับไว้เพื่อให้วาดหรือแก้เอง';
      feedback(summary + (recognition.truncated ? ' · มีผลเกินจำนวนที่พล็อตได้ในรอบนี้' : ''));
    } else feedback(align ? 'จัดแนวภาพด้วยตำแหน่งเสาอ้างอิง 3 จุด' : 'เปิดไฟล์แล้ว');
  } catch (error) {
    if (attempt === importAttempt) $('#import-error').textContent = error instanceof SyntaxError ? 'ไฟล์ JSON ไม่ถูกต้อง' : error.message;
  } finally {
    if (attempt === importAttempt) {
      submit.disabled = false;
      $('#import-progress').textContent = '';
    }
  }
});

$('#mode-align').addEventListener('click', plot.fitImage);
function downloadJson(output, name) {
  const blob = new Blob([JSON.stringify(output, null, 2)], { type: 'application/json' });
  const path = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = path;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(path), 30000);
}

$('#export').addEventListener('click', () => {
  downloadJson({ ...state.project, imageData: state.imageData }, 'beam-plan.json');
  feedback('บันทึกโครงการแล้ว');
});
$('#export-verified').addEventListener('click', () => run(() => {
  const output = analysisExport(state.project);
  if (!output.beams.length) throw new Error('ยังไม่มีช่วงที่ผ่านครบ ตรวจหน่วย ชื่อ ระยะ และจุดเชื่อม');
  downloadJson(output, 'beam-plan-verified.json');
  feedback(`ส่งช่วงพร้อมใช้ ${output.beams.length} · กันไว้ ${output.omitted.length} ช่วง รายละเอียดอยู่ในไฟล์`);
}));
render();
plot.fit();
