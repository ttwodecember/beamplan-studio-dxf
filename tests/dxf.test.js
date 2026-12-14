import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseAsciiDxf} from '../src/dxf.js';
import {extractCad,inspectCad} from '../src/cad.js';
import {cadProject,readProject} from '../src/model.js';

const fixture = readFileSync(new URL('../examples/synthetic-plan.dxf',import.meta.url),'utf8');
test('synthetic ASCII DXF preserves layers, source units and the nominal span',()=>{
  const db=parseAsciiDxf(fixture);
  const info=inspectCad(db);
  assert.equal(info.unit,'mm');
  assert.deepEqual(info.layers.find(({name})=>name==='COLS'),{name:'COLS',count:2});
  const [draft]=extractCad(db,'synthetic-plan.dxf','DXF',{beamMode:'centerlines'});
  assert.equal(draft.columns.length,2);
  assert.equal(draft.spans.length,1);
  const plan=cadProject(draft);
  assert.equal(plan.beams.length,1);
  assert.equal(plan.beams[0].name,'B1');
  assert.equal(draft.spans[0].geometry,4000);
});
test('accepts CRLF and rejects binary, malformed and incomplete files',()=>{
  assert.equal(parseAsciiDxf(fixture.replaceAll('\n','\r\n')).entities.length,4);
  assert.throws(()=>parseAsciiDxf('AutoCAD Binary DXF\0'), /ASCII/);
  assert.throws(()=>parseAsciiDxf(fixture.replace('0\nEOF\n','')), /ENTITIES/);
  assert.throws(()=>parseAsciiDxf(fixture.replace('4000','Infinity')), /Invalid number/);
});

test('import worker inspects and plots the fixture, and refuses DWG', async () => {
  let msg;
  globalThis.self = { postMessage(data) { msg=data; } };
  try {
    await import('../src/cad-worker.js');
    self.onmessage({data:{buffer:new TextEncoder().encode(fixture).buffer,name:'test.dxf'}});
    assert.equal(msg.info.format,'DXF');
    assert.equal(msg.info.unit,'mm');
    self.onmessage({data:{options:{beamMode:'centerlines'}}});
    assert.equal(msg.plans[0].spans.length,1);
    assert.equal(msg.plans[0].columns.length,2);
    self.onmessage({data:{buffer:new TextEncoder().encode('AC1032').buffer,name:'test.dwg'}});
    assert.match(msg.error,/DXF/);
    self.onmessage({data:{options:{beamMode:'centerlines'}}});
    assert.match(msg.error,/เลือกไฟล์/);
  } finally {delete globalThis.self;}
});

test('project import requires a numeric provisional length and a known unit',()=>{
  const db=parseAsciiDxf(fixture);
  const [draft]=extractCad(db,'test.dxf','DXF',{beamMode:'centerlines'});
  const project=cadProject(draft);
  const copy=JSON.parse(JSON.stringify(project));
  copy.beams[0].length.candidate={value:'unknown',unitHint:'mm'};
  assert.throws(()=>readProject(copy),/โครงสร้างข้อมูล/);
  copy.beams[0].length.candidate={value:4000,unitHint:'unknown'};
  assert.throws(()=>readProject(copy),/โครงสร้างข้อมูล/);
});
