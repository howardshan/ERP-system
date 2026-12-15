// A FAKE purchasing MRP workbook (all made up) with the same layout as the
// real one: a date row and a month row above the MRP header, extra monthly
// columns to the right, a PO log fed by receiving, and a vendor sheet.
import { zip } from './make-docs.mjs';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const col = (i) => { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };

/** sheets: [{ name, rows: (string|number|{date:number}|null)[][] }] → .xlsx Buffer (inline strings, numbers, date-formatted serials). */
export function makeXlsx(sheets) {
  const files = {
    'xl/workbook.xml': `<workbook xmlns:r="r"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/styles.xml': '<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="m/d/yyyy"/></numFmts><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs></styleSheet>',
    'xl/_rels/workbook.xml.rels': `<Relationships>${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="x" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`,
  };
  sheets.forEach((s, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = `<worksheet><sheetData>${s.rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => {
      if (v == null || v === '') return '';
      const ref = `${col(ci)}${ri + 1}`;
      if (typeof v === 'object') return `<c r="${ref}" s="1"><v>${v.date}</v></c>`;
      return typeof v === 'number' ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`;
    }).join('')}</row>`).join('')}</sheetData></worksheet>`;
  });
  return zip(files);
}

const serial = (ymd) => Math.round(Date.parse(ymd + 'T00:00:00Z') / 86_400_000 + 25569);

/** The fake MRP workbook and what a correct reader must find in it. */
export function makeFakeMrp() {
  const mrp = [
    [null, null, '2026-12-11'],
    [null, null, null, null, null, null, null, null, 12, null, 1],
    [null, 'Item#', 'Desc', 'MOH', 'Last Month Usage', 'Last 3 Month Usage Ave', 'Current Inv', 'Incoming PO', 'Beginning Inv', 'Incoming PO', 'Beginning Inv'],
    [null, 'FK-P118', 'FAKE Pepper Extract', 7.8, 2, 3.67, 28.6, 0, 24.9, 0, 21.3],
    [null, 'FK-S053', 'FAKE Glycine', 8.1, 13.6, 9.07, 73.3, 0, 64.2, 0, 55.1],
    [null, 'FK-P023', 'FAKE Rice Flour', 0.6, 52000, 50000, 30000, 42000, 0, 0, 0],
    [null, 'FK-A005', 'FAKE Fish Oil', 0.3, 900, 1000, 250, 0, 0, 0, 0],
    [null, 'FK-V011', 'FAKE Tocopherols', null, 0, 0, 12, 0, 12, 0, 12],
  ];
  const po = [
    ['Date', 'Item', 'Desc', 'Vendor Name', 'PO#', 'Ord Qty', 'Unit Price', 'Total $', 'Dates', 'Del Qty', 'Status', null, null, 'Remaining'],
    [serial('2026-12-01'), 'FK-P023', 'FAKE Rice Flour', 'FAKE Grain Co', '0036001', 42000, 0.44, 18480, null, 0, null, null, null, 42000],
    [serial('2026-11-20'), 'FK-S053', 'FAKE Glycine', 'FAKE Amino Ltd', '0035990', 500, 3.58, 1790, serial('2026-11-28'), 500, 'Received', null, null, 0],
    [{ date: serial('2026-12-05') }, 'FK-A005', 'FAKE Fish Oil', 'FAKE Marine Oils', '0036010', 2000, 9.55, 19100, { date: serial('2026-12-09') }, 800, 'Partial', null, null, 1200],
  ];
  const vendor = [
    ['Item', 'Ingredient', 'Vendor', 'Contact Email', 'Lead Time', 'MOQ'],
    ['FK-P023', 'FAKE Rice Flour', 'FAKE Grain Co', 'sales@fake-grain.example', '3 weeks', '42000 lb'],
    ['FK-A005', 'FAKE Fish Oil', 'FAKE Marine Oils', 'orders@fake-marine.example', '6 weeks', '1 drum'],
    ['FK-S053', 'FAKE Glycine', 'FAKE Amino Ltd', 'amino@fake-amino.example', '2 weeks', '25 kg'],
  ];
  return makeXlsx([{ name: 'MRP', rows: mrp }, { name: 'PO', rows: po }, { name: 'Inv', rows: [['x']] }, { name: 'Vendor Information', rows: vendor }]);
}
