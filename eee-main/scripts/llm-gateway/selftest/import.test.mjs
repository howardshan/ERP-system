// Self-test: importing spreadsheets into the ERP database (importer.mjs, M-176) —
// FAKE workbook, and a FAKE database client that only records the calls
// (the real database is never touched; the SQL side is tested separately).
import { ok, done, cleanup, scratch } from './lib.mjs';
import { makeFakeMrp, makeXlsx } from './fixtures/fake-mrp.mjs';
import { readSheets, buildImport, writeImport, parseCsv, generalTable } from '../importer.mjs';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

function fakeDb({ existing = [] } = {}) {
  const calls = [];
  let nextId = 100;
  return {
    calls,
    async call(method, path, body, prefer) {
      calls.push({ method, path, body, prefer });
      if (method === 'GET') return existing;
      if (method === 'PATCH') return null;
      if (/return=representation/.test(prefer ?? '')) return body.map(() => ({ id: nextId++ }));
      return null;
    },
  };
}

try {
  const dir = await scratch('import');
  const file = join(dir, 'FAKE-MRP.xlsx');
  writeFileSync(file, makeFakeMrp());
  const sheets = readSheets(file, 'FAKE-MRP.xlsx');
  const plan = buildImport(sheets, 'FAKE-MRP.xlsx');

  ok(plan.found.mrp === 'MRP' && plan.found.po === 'PO' && plan.found.vendor === 'Vendor Information', 'MRP, PO and vendor sheets found by their headers');
  ok(plan.items.length === 5 && plan.items.every(i => i.source === 'import'), 'every MRP item becomes an mrp_item row', `${plan.items.length}`);
  const oil = plan.items.find(i => i.item_code === 'FK-A005');
  ok(oil.avg_3_month_usage === 1000 && oil.current_inv === 250 && oil.incoming_po_recorded === 0 && oil.moh_recorded === 0.3, 'numbers are copied as they are (no rounding)');
  ok(plan.poLines.length === 3 && plan.poLines.every(l => l.line_no === 1), 'PO lines with line numbers');
  const po = plan.poLines.find(l => l.po_no === '0036010');
  ok(po.order_date === '2026-12-05' && po.delivery_date === '2026-12-09', 'date-formatted cells become dates');
  ok(plan.poLines.find(l => l.po_no === '0036001').order_date === '2026-12-01', 'plain date serials still become dates');
  ok(plan.vendors.length === 3 && plan.vendors.find(v => v.name === 'FAKE Grain Co').contact_email === 'sales@fake-grain.example', 'vendors with their contact details go to mrp_vendor');
  ok(plan.itemVendors.length === 3 && !JSON.stringify(plan.itemVendors).includes('@'), 'vendor links (lead time, MOQ) carry no contact details');
  ok(plan.datasets.length === 4 && plan.datasets.map(d => d.source_sheet).join() === 'MRP,PO,Inv,Vendor Information', 'every sheet is also kept whole as a general table');
  const mrpDs = plan.datasets[0];
  ok(mrpDs.header_row === 3 && mrpDs.columns.length === 10 && mrpDs.rows.length === 5, 'general table finds the header row under the date rows', JSON.stringify(mrpDs.columns.map(c => c.label)));
  ok(mrpDs.columns.filter(c => c.label.startsWith('Incoming PO')).map(c => c.label).join() === 'Incoming PO,Incoming PO (2)', 'repeated column names are told apart');
  ok(mrpDs.rows[0].row_no === 4 && mrpDs.rows[0].data.c2 === 'FK-P118', 'rows keep their Excel row number and cell keys follow the column');

  // Repeated PO + item → line 2
  const dup = buildImport([{ name: 'PO', rows: [['Date', 'Item', 'Vendor Name', 'PO#', 'Ord Qty'], [46000, 'X1', 'V', '001', 5], [46000, 'X1', 'V', '001', 7]] }], 'dup.xlsx');
  ok(dup.poLines.map(l => l.line_no).join() === '1,2', 'same item twice on one PO → line 1 and 2');

  // Writing: add mode ignores rows already in the database; overwrite merges
  const db = fakeDb();
  const res = await writeImport(db, plan, 'add');
  const posts = db.calls.filter(c => c.method === 'POST' && /^mrp_/.test(c.path));
  ok(posts.map(c => c.path.split('?')[0]).join() === 'mrp_vendor,mrp_item,mrp_item_vendor,mrp_po_line', 'tables written in order (vendors and items before links)');
  ok(posts.every(c => /resolution=ignore-duplicates/.test(c.prefer)), 'add mode never overwrites what is already in the ERP');
  ok(/on_conflict=po_no,item_code,line_no/.test(posts[3].path) && /on_conflict=item_code,ingredient,vendor_name/.test(posts[2].path), 'upserts use the table keys');
  ok(res.tables.mrp_item.in_file === 5 && res.datasets.length === 4, 'result reports counts per table and per sheet');
  ok(!db.calls.some(c => c.method === 'DELETE'), 'nothing is ever deleted');
  const db2 = fakeDb({ existing: [{ id: 7 }] });
  const res2 = await writeImport(db2, plan, 'overwrite');
  ok(db2.calls.filter(c => c.method === 'POST' && /^mrp_/.test(c.path)).every(c => /resolution=merge-duplicates/.test(c.prefer)), 'overwrite mode updates rows from the file');
  const patches = db2.calls.filter(c => c.method === 'PATCH');
  ok(patches.length === 4 && patches.every(p => /id=in\.\(7\)/.test(p.path) && p.body.is_current === false), 're-importing a sheet keeps the old version and marks it not current');
  ok(res2.datasets[0].replaces_versions === 1, 'result says an older version was kept');

  // Big sheet → batches of 500
  const big = Array.from({ length: 1201 }, (_, i) => [`R${i}`, i]);
  const bigPlan = buildImport([{ name: 'Big', rows: [['Code', 'Qty'], ...big] }], 'big.xlsx');
  const db3 = fakeDb();
  await writeImport(db3, bigPlan);
  ok(db3.calls.filter(c => c.path === 'sc_dataset_row').map(c => c.body.length).join() === '500,500,201', 'large sheets are written in batches of 500');

  // CSV
  const csv = parseCsv('﻿Name,Note,Qty\r\n"Smith, A","say ""hi""",3\n\nB,,4.5\n');
  ok(csv[1][0] === 'Smith, A' && csv[1][1] === 'say "hi"' && csv[1][2] === 3 && csv[3][2] === 4.5, 'CSV: quotes, commas, numbers, BOM');
  const g = generalTable({ name: 'x', rows: csv });
  ok(g.rows.length === 2 && g.columns.length === 3, 'CSV becomes a general table (empty rows skipped)');
  const unsupported = (() => { try { readSheets(file, 'a.pdf'); return false; } catch (e) { return e.status === 400; } })();
  ok(unsupported, 'only .xlsx / .xlsm / .csv can be imported');
  ok(makeXlsx && true, 'fixture ok');
} catch (e) {
  ok(false, 'import test ran', e.stack || e.message);
} finally {
  await cleanup();
  done();
}
