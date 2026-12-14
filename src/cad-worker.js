import { extractCad, inspectCad } from './cad.js';
import { parseAsciiDxf } from './dxf.js';

let database, source;
self.onmessage = ({data: {buffer,name,options}}) => {
  try {
    if(buffer) {
      database = null;
      if(!/\.dxf$/i.test(name)) throw new Error('ฉบับนี้รองรับเฉพาะไฟล์ DXF แบบข้อความ');
      database = parseAsciiDxf(new TextDecoder().decode(buffer));
      source=name;
      self.postMessage({info:{...inspectCad(database),format:'DXF'}});
      return;
    }
    if(!database) throw new Error('เลือกไฟล์ DXF ก่อน');
    const plans=extractCad(database,source,'DXF',options);
    if(!plans.length) throw new Error('ไม่พบคานหรือเสาที่รองรับ ตรวจเลเยอร์ หน่วย และชนิดเส้นคาน');
    if(plans.some(plan=>plan.spans.length>1200 || plan.columns.length>3000))
      throw new Error('แปลนใหญ่เกินไปสำหรับฉบับ DXF กรุณาแบ่งไฟล์เป็นแผ่นย่อย');
    self.postMessage({plans});
  } catch(err) { self.postMessage({error:err.message || 'อ่านข้อมูล DXF ไม่สำเร็จ'}); }
};
