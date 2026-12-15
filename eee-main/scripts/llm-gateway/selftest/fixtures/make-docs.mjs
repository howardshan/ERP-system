// Builds FAKE documents and a FAKE file library (same layout as files.mjs) for
// the self-tests. Every word in them is made up.
import { writeFileSync, mkdirSync } from 'node:fs';
import { crc32, deflateRawSync } from 'node:zlib';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';

/** Minimal zip writer (deflate) — enough for docx / xlsx / pptx. */
export function zip(files) {
  const locals = [], central = [];
  let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text), data = deflateRawSync(raw), n = Buffer.from(name), crc = crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, n, data); central.push(ch, n);
    off += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** Minimal PDF writer with a correct xref table. */
function pdf(objs) {
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
const stream = (s) => `<< /Length ${Buffer.byteLength(s, 'latin1')} >>\nstream\n${s}\nendstream`;

export const FAKE_DOCS = {
  'FAKE-质量手册.docx': () => zip({ 'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>FAKE 公司质量手册（虚构）</w:t></w:r></w:p><w:p><w:r><w:t>FAKE-001 测试咬胶：水活性上限 0.65，标准烘干 24 小时。</w:t></w:r></w:p><w:p><w:r><w:t>每 3 车取 1 个样。失败批次先复测一次，再失败则返烘 6 小时。</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>岗位</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>职责</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>QC 主管</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>放行签字 &amp; 处置决定</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>' }),
  'FAKE-供应商清单.xlsx': () => zip({
    'xl/workbook.xml': '<workbook><sheets><sheet name="供应商" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><t>供应商</t></si><si><t>原料</t></si><si><t>交期(天)</t></si><si><t>FAKE 鸡肉供应商</t></si><si><t>鸡肉粉</t></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row><row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2" t="s"><v>4</v></c><c r="C2"><v>14</v></c></row></sheetData></worksheet>',
  }),
  'FAKE-包装SOP.pptx': () => zip({ 'ppt/slides/slide1.xml': '<p:sld><a:p><a:r><a:t>FAKE 包装 SOP（虚构）</a:t></a:r></a:p><a:p><a:r><a:t>放行后 FIFO 包装；超过 15 天必须上报经理。</a:t></a:r></a:p></p:sld>' }),
  'FAKE-会议记录.txt': () => Buffer.from('FAKE 会议记录（虚构）\n决定：夜班检测失败由早班 QC 主管 8 点前处置。\n客户 FAKE-客户A 要求每周二发货。\n'),
  'FAKE-产量.csv': () => Buffer.from('日期,产线,产量\n2026-12-01,FAKE-L1,1200\n'),
  'FAKE-供应商规格.pdf': () => pdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 7 0 R >> >> >>',
    stream('BT /F1 12 Tf 72 720 Td (FAKE Supplier Spec - page one) Tj 0 -20 Td (Moisture max 12 percent) Tj ET'),
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 6 0 R /Resources << /Font << /F1 7 0 R >> >> >>',
    stream('BT /F1 12 Tf 72 720 Td (Lead time 21 days - page two) Tj ET'),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]),
  'FAKE-中文规格.pdf': () => {
    const hex = [...'假资料：鸡肉干水活性上限0.60'].map(c => c.codePointAt(0).toString(16).padStart(4, '0')).join('').toUpperCase();
    return pdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
      stream(`BT /F1 14 Tf 72 720 Td <${hex}> Tj ET`),
      '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [6 0 R] >>',
      '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /FontDescriptor 7 0 R >>',
      '<< /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>',
    ]);
  },
  'FAKE-扫描件.pdf': () => pdf([
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>', stream('0 0 1 rg 72 72 200 200 re f'),
  ]),
  'FAKE-坏文件.docx': () => Buffer.from('not a zip'),
  'FAKE-照片.jpg': () => Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
};

/** What extract.mjs should return for each fake doc. */
export const EXPECT = {
  'FAKE-质量手册.docx': ['水活性上限 0.65', 'QC 主管\t放行签字 & 处置决定'],
  'FAKE-供应商清单.xlsx': ['Sheet: 供应商', 'FAKE 鸡肉供应商\t鸡肉粉\t14'],
  'FAKE-包装SOP.pptx': ['Slide 1', '超过 15 天必须上报经理'],
  'FAKE-会议记录.txt': ['FAKE-客户A 要求每周二发货'],
  'FAKE-产量.csv': ['FAKE-L1,1200'],
  'FAKE-供应商规格.pdf': ['Moisture max 12 percent', 'Lead time 21 days'],
  'FAKE-中文规格.pdf': ['假资料：鸡肉干水活性上限0.60'],
};
export const UNREADABLE = ['FAKE-扫描件.pdf', 'FAKE-坏文件.docx', 'FAKE-照片.jpg'];

/** Write the fake docs into `dir` as plain files. */
export function writeFakeDocs(dir) {
  mkdirSync(dir, { recursive: true });
  for (const [name, make] of Object.entries(FAKE_DOCS)) writeFileSync(join(dir, name), make());
}

/** Add one file to a fake library (files.mjs layout). */
export function addLibraryFile(dir, name, buf, kind) {
  const month = '2026-12', id = randomUUID(), stored = `${id}__${name}`;
  mkdirSync(join(dir, month), { recursive: true });
  writeFileSync(join(dir, month, stored), buf);
  writeFileSync(join(dir, month, `${id}.meta.json`), JSON.stringify({
    id, name, kind, mime: 'application/octet-stream', size: buf.length,
    sha256: createHash('sha256').update(buf).digest('hex'), uploaded_by: 'FAKE', uploaded_at: new Date().toISOString(), path: `${month}/${stored}`,
  }));
}

/** Write the fake docs as a file library (files.mjs layout) into `dir`. */
export function writeFakeLibrary(dir) {
  const month = '2026-12';
  mkdirSync(join(dir, month), { recursive: true });
  for (const [name, make] of Object.entries(FAKE_DOCS)) {
    const buf = make(), id = randomUUID(), stored = `${id}__${name}`;
    writeFileSync(join(dir, month, stored), buf);
    writeFileSync(join(dir, month, `${id}.meta.json`), JSON.stringify({
      id, name, kind: name.endsWith('.jpg') ? 'image' : 'document', mime: 'application/octet-stream', size: buf.length,
      sha256: createHash('sha256').update(buf).digest('hex'), uploaded_by: 'FAKE', uploaded_at: new Date().toISOString(), path: `${month}/${stored}`,
    }));
  }
}
