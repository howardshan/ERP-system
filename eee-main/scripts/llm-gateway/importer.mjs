/**
 * Import the MRP workbook / file-library spreadsheets into the ERP database
 * (migration M-176). Runs on the model host, inside the gateway, with the
 * signed-in user's own Supabase session — row level security decides what the
 * user may write (purchasing · import or edit). Nothing is ever deleted:
 *
 *   - MRP / PO / vendor sheets (found by their headers, see mrp.mjs) go to the
 *     purchasing tables mrp_item, mrp_po_line, mrp_vendor, mrp_item_vendor.
 *     mode "add" (default): only rows that are not in the database yet are added —
 *     what people already changed in the ERP stays as it is.
 *     mode "overwrite": rows already there are updated from the file (every
 *     change is kept in sc_change_log).
 *   - EVERY sheet (and every CSV file) is also stored whole as a general table
 *     (sc_dataset + sc_dataset_row), so no column of the workbook is lost.
 *     Importing the same sheet again adds a new version; the older one is kept
 *     and marked is_current = false.
 *
 * buildImport() is pure (workbook → plan), so it can be tested on fake files.
 * The plan and the result contain counts and sheet names for the person who
 * imports; the console log of the gateway gets counts only.
 */
import { readFileSync } from 'node:fs';
import { readWorkbook, typedTables, excelDate, num } from './mrp.mjs';

const MAX_ROWS_PER_SHEET = 500_000;
const BATCH = 500;

const str = (v) => (v == null ? '' : String(v).trim());
const orNull = (v) => (str(v) === '' ? null : v);
const dateOrNull = (v) => { const d = excelDate(v); return d && /^\d{4}-\d{2}-\d{2}/.test(d) ? d.slice(0, 10) : null; };

// ── CSV ─────────────────────────────────────────────────────────────────────
export function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  const t = text.replace(/^﻿/, '');
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) {
      if (ch === '"' && t[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && t[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.map(r => r.map(c => (c !== '' && /^-?\d+(\.\d+)?$/.test(c.trim()) ? Number(c) : c)));
}

/** Sheets of a spreadsheet file: [{ name, rows: cell[][] }]. */
export function readSheets(path, fileName = path) {
  if (/\.csv$/i.test(fileName)) return [{ name: fileName.replace(/\.csv$/i, ''), rows: parseCsv(readFileSync(path, 'utf8')) }];
  if (/\.(xlsx|xlsm)$/i.test(fileName)) {
    // A password-protected workbook is an encrypted OLE container, not a zip: say so plainly.
    const head = readFileSync(path).subarray(0, 4);
    if (head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0) {
      throw Object.assign(new Error('this workbook is password-protected (encrypted), so it cannot be read. Save a copy without the password to import it.'), { status: 400 });
    }
    return readWorkbook(path);
  }
  throw Object.assign(new Error('only .xlsx, .xlsm and .csv files can be imported'), { status: 400 });
}

// ── General table: header row = the row (in the first 30) with most text cells ──
export function generalTable(sheet) {
  const rows = sheet.rows;
  let headerRow = -1, best = 1;
  for (let r = 0; r < Math.min(rows.length, 30); r++) {
    const n = (rows[r] ?? []).filter(v => typeof v === 'string' && v.trim() !== '').length;
    if (n > best) { best = n; headerRow = r; }
  }
  const body = rows.slice(headerRow + 1);
  let width = 0;
  for (const r of [rows[headerRow] ?? [], ...body]) width = Math.max(width, r?.length ?? 0);
  const header = rows[headerRow] ?? [];
  const used = [];
  for (let c = 0; c < width; c++) {
    if (str(header[c]) !== '' || body.some(r => str(r?.[c]) !== '')) used.push(c);
  }
  const seen = new Map();
  const columns = used.map(c => {
    let label = str(header[c]) || `Column ${colName(c)}`;
    const k = label.toLowerCase();
    if (seen.has(k)) { seen.set(k, seen.get(k) + 1); label = `${label} (${seen.get(k)})`; } else seen.set(k, 1);
    return { key: `c${c + 1}`, label };
  });
  const out = [];
  body.forEach((r, i) => {
    if (!r || !used.some(c => str(r[c]) !== '')) return;
    const data = {};
    for (const c of used) if (str(r[c]) !== '') data[`c${c + 1}`] = r[c];
    out.push({ row_no: headerRow + 2 + i, data });
  });
  return { columns, header_row: headerRow + 1, rows: out.slice(0, MAX_ROWS_PER_SHEET), truncated: out.length > MAX_ROWS_PER_SHEET };
}
function colName(i) { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }

/** Workbook → what will be written. */
export function buildImport(sheets, fileName) {
  const { mrpT, poT, venT, rowsOf } = typedTables(sheets);

  const items = [];
  const seenItem = new Set();
  for (const x of rowsOf(mrpT)) {
    const code = str(x.item);
    if (!code || seenItem.has(code.toLowerCase())) continue;
    seenItem.add(code.toLowerCase());
    items.push({
      item_code: code, description: orNull(str(x.desc)), last_month_usage: num(x.last_month_usage), avg_3_month_usage: num(x.avg_3_month_usage),
      current_inv: num(x.current_inv), incoming_po_recorded: num(x.incoming_po), moh_recorded: num(x.moh), source: 'import',
    });
  }

  const poLines = [];
  const lineNo = new Map();
  for (const x of rowsOf(poT)) {
    const po = str(x.po), item = str(x.item);
    if (!po || !item) continue;
    const k = `${po}\u0000${item}`.toLowerCase();
    lineNo.set(k, (lineNo.get(k) ?? 0) + 1);
    poLines.push({
      po_no: po, item_code: item, line_no: lineNo.get(k), order_date: dateOrNull(x.date), description: orNull(str(x.desc)),
      vendor_name: orNull(str(x.vendor)), ord_qty: num(x.ord_qty), unit_price: num(x.unit_price), total: num(x.total),
      delivery_date: dateOrNull(x.delivery_date), del_qty: num(x.del_qty), status: orNull(str(x.status)), source: 'import',
    });
  }

  const vendors = new Map();
  const itemVendors = [];
  const seenLink = new Set();
  for (const x of rowsOf(venT)) {
    const name = str(x.vendor);
    if (!name) continue;
    const v = vendors.get(name.toLowerCase()) ?? { name, contact_email: null, contact_phone: null, source: 'import' };
    v.contact_email ??= orNull(str(x.email));
    v.contact_phone ??= orNull(str(x.phone));
    vendors.set(name.toLowerCase(), v);
    const item = orNull(str(x.item)), ingredient = orNull(str(x.ingredient));
    if (!item && !ingredient) continue;
    const k = [item, ingredient, name].map(s => (s ?? '').toLowerCase()).join('\u0000');
    if (seenLink.has(k)) continue;
    seenLink.add(k);
    itemVendors.push({ item_code: item, ingredient, vendor_name: name, lead_time: orNull(str(x.lead_time)), moq: orNull(str(x.moq)), source: 'import' });
  }
  for (const l of poLines) {
    if (l.vendor_name && !vendors.has(l.vendor_name.toLowerCase())) vendors.set(l.vendor_name.toLowerCase(), { name: l.vendor_name, contact_email: null, contact_phone: null, source: 'import' });
  }

  const datasets = [];
  for (const sh of sheets) {
    const t = generalTable(sh);
    if (!t.rows.length) continue;
    datasets.push({ title: sheets.length > 1 ? `${fileName} · ${sh.name}` : fileName, source_file: fileName, source_sheet: sh.name, columns: t.columns, header_row: t.header_row, rows: t.rows, truncated: t.truncated });
  }

  return {
    file: fileName,
    found: { mrp: mrpT?.sheet.name ?? null, po: poT?.sheet.name ?? null, vendor: venT?.sheet.name ?? null },
    items, poLines, vendors: [...vendors.values()], itemVendors, datasets,
  };
}

// ── Writing through PostgREST with the user's session ───────────────────────
export function restClient({ url, key, token, fetchImpl = fetch }) {
  const call = async (method, path, body, prefer) => {
    const r = await fetchImpl(`${url}/rest/v1/${path}`, {
      method,
      headers: { apikey: key, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });
    const text = await r.text();
    if (!r.ok) {
      let msg = text;
      try { const j = JSON.parse(text); msg = j.message || j.error || text; } catch { /* keep text */ }
      throw Object.assign(new Error(`${path.split('?')[0]}: ${msg}`), { status: r.status === 401 || r.status === 403 ? 403 : 502 });
    }
    return text ? JSON.parse(text) : null;
  };
  return { call };
}

async function upsertAll(db, table, rows, onConflict, mode) {
  let written = 0;
  for (let i = 0; i < rows.length; i += BATCH) {
    const res = await db.call('POST', `${table}?on_conflict=${onConflict}&select=id`, rows.slice(i, i + BATCH),
      `resolution=${mode === 'overwrite' ? 'merge' : 'ignore'}-duplicates,return=representation`);
    written += Array.isArray(res) ? res.length : 0;
  }
  return { in_file: rows.length, written };
}

/** Write a plan. Returns counts per table (written = added, or added + updated when overwriting). */
export async function writeImport(db, plan, mode = 'add') {
  const m = mode === 'overwrite' ? 'overwrite' : 'add';
  const result = { file: plan.file, mode: m, found: plan.found, tables: {}, datasets: [] };
  result.tables.mrp_vendor = await upsertAll(db, 'mrp_vendor', plan.vendors, 'name', m);
  result.tables.mrp_item = await upsertAll(db, 'mrp_item', plan.items, 'item_code', m);
  result.tables.mrp_item_vendor = await upsertAll(db, 'mrp_item_vendor', plan.itemVendors, 'item_code,ingredient,vendor_name', m);
  result.tables.mrp_po_line = await upsertAll(db, 'mrp_po_line', plan.poLines, 'po_no,item_code,line_no', m);
  for (const d of plan.datasets) {
    const older = await db.call('GET', `sc_dataset?select=id&is_current=eq.true&source_file=eq.${encodeURIComponent(d.source_file)}&source_sheet=eq.${encodeURIComponent(d.source_sheet)}`);
    const [created] = await db.call('POST', 'sc_dataset?select=id', [{
      title: d.title, source_file: d.source_file, source_sheet: d.source_sheet, columns: d.columns, header_row: d.header_row, imported_row_count: d.rows.length,
    }], 'return=representation');
    let n = 0;
    for (let i = 0; i < d.rows.length; i += BATCH) {
      await db.call('POST', 'sc_dataset_row', d.rows.slice(i, i + BATCH).map(r => ({ dataset_id: created.id, row_no: r.row_no, data: r.data })), 'return=minimal');
      n += Math.min(BATCH, d.rows.length - i);
    }
    if (older?.length) await db.call('PATCH', `sc_dataset?id=in.(${older.map(o => o.id).join(',')})`, { is_current: false }, 'return=minimal');
    result.datasets.push({ id: created.id, sheet: d.source_sheet, rows: n, columns: d.columns.length, replaces_versions: older?.length ?? 0, truncated: d.truncated });
  }
  return result;
}
