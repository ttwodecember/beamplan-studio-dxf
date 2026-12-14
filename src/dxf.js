// Standalone reader for the public edition; no native or WebAssembly dependencies.
const toRad = degrees => degrees * Math.PI / 180;
const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
function asNumber(value, fallback = 0) {
  if (value === undefined) return fallback;
  if (!numeric.test(value) || !Number.isFinite(Number(value))) throw new Error('Invalid number in DXF');
  return Number(value);
}
function entity(type, tags, index) {
  const value = code => tags.find(([c]) => c === code)?.[1];
  const num = (code, def) => asNumber(value(code), def);
  const point = code => value(code) === undefined || value(code+10) === undefined ? null
    : { x:num(code), y:num(code+10), z:num(code+20) };
  const obj = {type, layer:value(8) || '0', handle:value(5) || `dxf-${index}`};
  if (type === 'LINE') {
    const a=point(10), b=point(11); return a && b ? {...obj,startPoint:a,endPoint:b} : null;
  }
  if (type === 'LWPOLYLINE') {
    const vertices=[]; const z=num(38); let v;
    for (const [c, raw] of tags) {
      if (c===10) vertices.push(v={x:asNumber(raw),y:NaN,z,bulge:0});
      if (v && c===20) v.y=asNumber(raw);
      if (v && c===42) v.bulge=asNumber(raw);
    }
    return vertices.length>=2 && vertices.every(p=>Number.isFinite(p.y)) ? {...obj,flag:num(70),vertices} : null;
  }
  if (type === 'TEXT' || type === 'MTEXT') {
    const p=point(10); if (!p) return null;
    return {...obj, text:tags.filter(([c])=>c===1 || (type==='MTEXT' && c===3)).map(t=>t[1]).join(''),
      startPoint:p, endPoint:point(11), halign:num(72), rotation:toRad(num(50)), textHeight:num(40)};
  }
  if (type === 'INSERT') {
    const p=point(10); if (!p || !value(2)) return null;
    // An array of inserts is not a single column.
    if (num(70,1)>1 || num(71,1)>1) return null;
    return {...obj,name:value(2),insertionPoint:p,xScale:num(41,1),yScale:num(42,1),rotation:toRad(num(50))};
  }
  if (type === 'DIMENSION') {
    const a=point(13), b=point(14), p=point(10);
    const mode=num(70)&7;
    if (!a || !b || !p || ![0,1].includes(mode)) return null;
    return {...obj,subclassMarker:mode ? 'AcDbAlignedDimension' : 'AcDbRotatedDimension',
      subDefinitionPoint1:a,subDefinitionPoint2:b,definitionPoint:p,rotationAngle:toRad(num(50)),measurement:num(42,NaN)};
  }
  return null;
}

export function parseAsciiDxf(text) {
  if (text.includes('\0') || /^AutoCAD Binary DXF/i.test(text)) throw new Error('รองรับเฉพาะ DXF แบบข้อความ (ASCII)');
  const lines=text.replace(/^\uFEFF/,'').split(/\r\n|\n|\r/);
  while (lines.length%2!==0 && lines.at(-1)==='') lines.pop();
  if (lines.length%2!==0 || lines.length>1500000) throw new Error('DXF มีจำนวนบรรทัดไม่ถูกต้องหรือใหญ่เกินไป');
  const pairs=[];
  for(let i=0;i<lines.length;i+=2) {
    const code=lines[i].trim();
    if (!/^\d{1,4}$/.test(code)) throw new Error('รูปแบบ group code ของ DXF ไม่ถูกต้อง');
    pairs.push([Number(code),lines[i+1].trim()]);
  }
  const db={header:{},entities:[],tables:{BLOCK_RECORD:{entries:[]}}};
  let section='', block=null, sawEntities=false, sawEof=false;
  for(let i=0;i<pairs.length;) {
    const [code,type]=pairs[i++];
    if (code===9 && type==='$INSUNITS' && section==='HEADER' && pairs[i]?.[0]===70)
      db.header.INSUNITS=asNumber(pairs[i][1]);
    if(code!==0) continue;
    if(type==='SECTION') {
      if (section || pairs[i]?.[0]!==2) throw new Error('DXF section ไม่ถูกต้อง');
      section=pairs[i++][1]; sawEntities ||= section==='ENTITIES'; continue;
    }
    if(type==='ENDSEC') {section=''; block=null; continue;}
    if(type==='EOF') {sawEof=!section; break;}
    if(section!=='ENTITIES' && section!=='BLOCKS') continue;
    const start=i;
    while(i<pairs.length && pairs[i][0]!==0) i++;
    const tags=pairs.slice(start,i);
    if(type==='BLOCK' && section==='BLOCKS') {
      const val=c=>tags.find(([k])=>k===c)?.[1];
      block={name:val(2),basePoint:{x:asNumber(val(10)),y:asNumber(val(20))},entities:[]};
      if (block.name) db.tables.BLOCK_RECORD.entries.push(block);
    } else if(type==='ENDBLK') block=null;
    else if (section==='ENTITIES' || block) {
      // Ignore paper-space / non-model layouts and non-default extrusion.
      if(tags.some(([c,v])=>(c===67 && Number(v)===1) || (c===410 && v.toLowerCase()!=='model') ||
          ((c===210 || c===220) && Number(v)!==0) || (c===230 && Number(v)!==1))) continue;
      const obj=entity(type,tags,start);
      if(obj) {
      const entities=block?.entities ?? db.entities;
      if(entities.length>=12000) throw new Error('DXF มีรายการมากเกินไป โปรดแยกแบบเป็นแผ่นย่อย');
      entities.push(obj);
    }
    }
  }
  if(!sawEntities || !sawEof) throw new Error('ไฟล์ DXF ไม่ครบหรือไม่มีส่วน ENTITIES');
  return db;
}
