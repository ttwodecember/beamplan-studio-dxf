// Synthetic grid for exercising the editor. No user drawing data.
export const imageSize = { width: 1280, height: 720 };
export const source = {
  kind: 'raster-study', name: 'ผังคานตัวอย่างจำลอง',
  coordinateUnit: 'px', unitHint: 'm',
  unitEvidence: 'ค่าระยะสมมติสำหรับสาธิตเท่านั้น',
  imageSize,
};

export const studyPoints = {
  A1: [295, 226], A2: [455, 226], A3: [630, 226], A4: [860, 226],
  B1: [295, 412], B2: [455, 412], B3: [630, 412], B4: [860, 412],
  C1: [295, 582], C2: [455, 582],
  AE: [947, 226], BE: [947, 412], M2: [455, 312], M3: [630, 312],
  S3: [630, 470], S4: [860, 470],
};

const d = (id, value, a, b) => ({ id, value, unitHint: 'm', a, b, note: 'ระยะสมมติของผังตัวอย่าง' });
export const dimensions = [
  d('X12', 3.2, [295, 161], [455, 161]),
  d('X23', 3.5, [455, 161], [630, 161]),
  d('X34', 4.6, [630, 161], [860, 161]),
  d('X4E', 1.74, [860, 161], [947, 161]),
  d('X14', 11.3, [295, 130], [860, 130]),
  d('YAB', 3.72, [246, 226], [246, 412]),
  d('YBC', 3.4, [246, 412], [246, 582]),
  d('YAC', 7.12, [216, 226], [216, 582]),
  d('YAM', 1.72, [268, 226], [268, 312]),
  d('YMB', 2, [268, 312], [268, 412]),
  d('YBS', 1.16, [268, 412], [268, 470]),
];
export const guides = [
  ...[295, 455, 630, 860].map((x, i) => [String(i + 1), [x, 100], [x, 630]]),
  ...[226, 412, 582].map((y, i) => ['ABC'[i], [195, y], [980, y]]),
];

const drawn = (a, b, name, reference, note = '', namePending = false) =>
  ({ a, b, name, reference, note, namePending });
export const studySpans = [
  drawn('A1','A2','B1','X12'),
  drawn('A2','A3','B4','X23'),
  drawn('A3','A4','B3','X34'),
  drawn('A4','AE','B3A','X4E','ตรวจปลายด้านขวาที่ขอบยื่น'),
  drawn('B1','B2','B3','X12'),
  drawn('B2','B3','B4','X23'),
  drawn('B3','B4','B3','X34'),
  drawn('B4','BE','B3A','X4E','ระยะสมมติอ้างอิงจากแนว A'),
  drawn('C1','C2','B1','X12'),
  drawn('A1','B1','B1','YAB'),
  drawn('B1','C1','B2','YBC'),
  drawn('A2','B2','B5','YAB','ตัวอย่างป้ายชื่อที่ต้องตรวจ'),
  drawn('B2','C2','B2','YBC'),
  drawn('A3','B3','B5','YAB','ตรวจจุดรับคาน B4 ที่กลางช่วง'),
  drawn('A4','B4','B3','YAB'),
  drawn('AE','BE','B1','YAB','ตัวอย่างชื่อและระยะที่ต้องยืนยัน', true),
  drawn('M2','M3','B4','X23','ตรวจทั้งสองปลายที่ชนแนว B5'),
  drawn('B3','S3','B5A','YBS','ตัวอย่างชื่อและแนวอ้างอิงที่ต้องตรวจ', true),
  drawn('B4','S4','B3A','YBS','ตัวอย่างชื่อและแนวอ้างอิงที่ต้องตรวจ', true),
  drawn('S3','S4','B1','X34','ระยะเทียบกริด 3–4 ของขอบล่าง S4'),
];

export const columnNames = Object.fromEntries(
  Object.keys(studyPoints).slice(0, 10).map(id => [id, id.startsWith('C') ? 'C1' : 'C2']),
);
