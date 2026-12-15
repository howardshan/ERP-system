/**
 * Read-only access to the purchasing MRP workbook for the Supply Chain agent.
 *
 * Purchasing lives in an Excel MRP workbook (not in the ERP database). The model
 * host reads it — never writes it — from MRP_FILE (env or eee-main/.env.local),
 * and the gateway exposes four read-only queries (GET /mrp/...). The workbook is
 * re-read only when the file changes. Excel keeps the last calculated value of
 * every formula, so the numbers are what the workbook showed when last saved;
 * every answer carries `as_of` (the file's last-modified time) for that reason.
 *
 * Sheets are found by their header row, not by position, so moved columns still
 * work:
 *   MRP sheet     Item# · Desc · MOH · Last Month Usage · Last 3 Month Usage Ave · Current Inv · Incoming PO
 *   PO sheet      Date · Item · Desc · Vendor Name · PO# · Ord Qty · Unit Price · Total $ · Dates · Del Qty · Status · Remaining
 *   Vendor sheet  (name contains "vendor") item / ingredient · vendor · lead time · MOQ
 * Contact e-mails and phone numbers are never returned (agent RULES: no personal data).
 *
 * `npm run agent:mrp-check` prints which sheets and columns were recognised —
 * counts and column names only, no cell values.
 */
import { readFileSync, statSync, existsSync } from 'node:fs';
import { readZip, decode } from './extract.mjs';

export const MAX_ROWS = 40;

// ── Workbook → rows with real column positions ───────────────────────────────
const colIndex = (ref) => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };

export function readWorkbook(path) {
  if (/\.xlsb$/i.test(path)) throw new Error('binary .xlsb workbooks are not supported — save the MRP as .xlsx or .xlsm');
  const z = readZip(readFileSync(path));
  const shared = [];
  const ss = z.read('xl/sharedStrings.xml');
  if (ss) for (const si of ss.match(/<si>[\s\S]*?<\/si>/g) ?? []) shared.push(decode((si.match(/<t[^>]*>([\s\S]*?)<\/t>/g) ?? []).map(t => t.replace(/<[^>]+>/g, '')).join('')));
  const rels = new Map();
  for (const m of (z.read('xl/_rels/workbook.xml.rels') ?? '').matchAll(/<Relationship[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)) rels.set(m[1], m[2]);
  const dateStyles = dateStyleSet(z.read('xl/styles.xml') ?? '');
  return [...(z.read('xl/workbook.xml') ?? '').matchAll(/<sheet [^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)].map(m => {
    const xml = z.read('xl/' + (rels.get(m[2]) ?? '').replace(/^\/?xl\//, '')) ?? '';
    const rows = [];
    for (const row of xml.match(/<row[^>]*>[\s\S]*?<\/row>/g) ?? []) {
      const cells = [];
      for (const c of row.match(/<c [^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) ?? []) {
        const ref = c.match(/ r="([A-Z]+\d+)"/)?.[1];
        const t = c.match(/ t="([^"]+)"/)?.[1];
        const v = c.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        let val = '';
        if (t === 's' && v != null) val = shared[Number(v)] ?? '';
        else if (t === 'inlineStr') val = decode(c.match(/<t[^>]*>([\s\S]*?)<\/t>/)?.[1] ?? '');
        else if (t === 'str' || t === 'e') val = v != null ? decode(v) : '';
        else if (v != null && v !== '') {
          val = Number(v);
          const st = c.match(/ s="(\d+)"/)?.[1];
          if (st && dateStyles.has(Number(st)) && val > 0 && val < 2958466) val = serialToIso(val);
        }
        cells[ref ? colIndex(ref) : cells.length] = val;
      }
      rows.push(cells);
    }
    return { name: decode(m[1]), rows };
  });
}

// Cells formatted as dates hold Excel serial numbers; turn them into ISO dates.
const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
function dateStyleSet(styles) {
  const custom = new Map();
  for (const m of styles.matchAll(/<numFmt [^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)) custom.set(Number(m[1]), decode(m[2]));
  const isDate = (id) => BUILTIN_DATE_FORMATS.has(id)
    || (custom.has(id) && /[dmy]/i.test(custom.get(id).replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')) && !/^[#0.,%\s]*$/.test(custom.get(id)));
  const out = new Set();
  const xfs = styles.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] ?? '';
  [...xfs.matchAll(/<xf [^>]*?(?:\/>|>)/g)].forEach((m, i) => { const id = Number(m[0].match(/numFmtId="(\d+)"/)?.[1] ?? 0); if (isDate(id)) out.add(i); });
  return out;
}
export function serialToIso(n) {
  const ms = Math.round((n - 25569) * 86_400_000);
  const iso = new Date(ms).toISOString();
  return Math.abs(n - Math.round(n)) < 1e-9 ? iso.slice(0, 10) : iso.slice(0, 19).replace('T', ' ');
}

// ── Header detection ────────────────────────────────────────────────────────
const norm = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
export const SPECS = {
  mrp: {
    must: ['item', 'current_inv'],
    anyOf: ['last_month_usage', 'avg_3_month_usage'],
    cols: {
      item: /^item ?#?$|^item ?(no|number|code)$/, desc: /^desc/, moh: /^moh$|months? on hand/,
      last_month_usage: /last month usage/, avg_3_month_usage: /(3|three) month/, current_inv: /current inv/, incoming_po: /incoming po/,
    },
  },
  po: {
    must: ['po', 'vendor'],
    cols: {
      date: /^date$/, item: /^item ?#?$|^item code$/, desc: /^desc/, vendor: /vendor|supplier/, po: /^po ?#?$|^po (no|number)$/,
      ord_qty: /ord(er)? ?qty|order quantity/, unit_price: /unit price/, total: /^total/, delivery_date: /^dates?$|deliver(y|ed) date|received date/,
      del_qty: /del(ivered)? ?qty|received qty/, status: /^status$/, remaining: /^remain/,
    },
  },
  vendor: {
    must: ['vendor'],
    anyOf: ['lead_time', 'moq'],
    cols: {
      item: /^item ?#?$|^item code$|^rm ?#?$|^code$/, ingredient: /ingredient|material|desc/, vendor: /^(vendor|supplier)( name)?$|^vendor\b(?!.*(mail|phone|contact))/, lead_time: /lead ?time/, moq: /moq|min(imum)? order/,
      email: /e-?mail/, phone: /phone|^tel/,
    },
  },
};

export function findTable(sheet, spec) {
  for (let r = 0; r < Math.min(sheet.rows.length, 40); r++) {
    const cells = sheet.rows[r] ?? [];
    const map = {};
    cells.forEach((v, i) => {
      const h = norm(v);
      if (!h || typeof v === 'number') return;
      for (const [k, re] of Object.entries(spec.cols)) if (map[k] == null && re.test(h)) { map[k] = i; break; }
    });
    if (spec.must.every(k => map[k] != null) && (!spec.anyOf || spec.anyOf.some(k => map[k] != null))) return { headerRow: r, map };
  }
  return null;
}

export const excelDate = (v) => (typeof v === 'number' && v > 20000 && v < 80000 ? new Date(Math.round((v - 25569) * 86_400_000)).toISOString().slice(0, 10) : (v === '' || v == null ? null : String(v)));
export const num = (v) => (typeof v === 'number' ? v : (v === '' || v == null || isNaN(Number(String(v).replace(/[$,]/g, ''))) ? null : Number(String(v).replace(/[$,]/g, ''))));
const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
const r2 = (x) => (x == null ? null : Math.round(x * 100) / 100);
const matches = (q, ...vals) => !q || vals.some(v => norm(v).includes(norm(q)));
const cap = (rows, max = MAX_ROWS) => ({ total: rows.length, returned: Math.min(rows.length, max), rows: rows.slice(0, max) });

/** The MRP / PO / vendor tables of a workbook (found by header), and a row reader. */
export function typedTables(sheets) {
  const pick = (kind, nameRe) => {
    const order = [...sheets.filter(s => nameRe.test(s.name)), ...sheets.filter(s => !nameRe.test(s.name))];
    for (const s of order) { const t = findTable(s, SPECS[kind]); if (t) return { sheet: s, ...t }; }
    return null;
  };
  const mrpT = pick('mrp', /^mrp$/i), poT = pick('po', /^po$|purchase/i), venT = pick('vendor', /vendor|supplier/i);
  const rowsOf = (t) => (t ? t.sheet.rows.slice(t.headerRow + 1).map(cells => Object.fromEntries(Object.entries(t.map).map(([k, i]) => [k, cells?.[i] ?? '']))) : []);
  return { mrpT, poT, venT, rowsOf };
}

function parseSheets(sheets, mtimeMs) {
  const { mrpT, poT, venT, rowsOf } = typedTables(sheets);
  const items = rowsOf(mrpT).filter(x => String(x.item).trim()).map(x => {
    const avg = num(x.avg_3_month_usage), cur = num(x.current_inv), inc = num(x.incoming_po) ?? 0;
    return {
      item: String(x.item).trim(), description: String(x.desc ?? '').trim(), moh: r1(num(x.moh)),
      last_month_usage: r2(num(x.last_month_usage)), avg_3_month_usage: r2(avg), current_inv: r2(cur), incoming_po: r2(inc),
      months_of_stock: avg && cur != null ? r1(cur / avg) : null,
      months_with_incoming: avg && cur != null ? r1((cur + inc) / avg) : null,
    };
  });
  const pos = rowsOf(poT).filter(x => String(x.po).trim() && String(x.item).trim()).map(x => ({
    order_date: excelDate(x.date), item: String(x.item).trim(), description: String(x.desc ?? '').trim(), vendor: String(x.vendor ?? '').trim(),
    po: String(x.po).trim(), ord_qty: r2(num(x.ord_qty)), unit_price: num(x.unit_price), delivery_date: excelDate(x.delivery_date),
    del_qty: r2(num(x.del_qty)), status: String(x.status ?? '').trim() || null,
    remaining: num(x.remaining) ?? (num(x.ord_qty) != null && num(x.del_qty) != null ? r2(num(x.ord_qty) - num(x.del_qty)) : null),
  }));
  const vendors = rowsOf(venT).filter(x => String(x.vendor).trim()).map(x => ({
    item: x.item != null ? String(x.item).trim() || null : null, ingredient: String(x.ingredient ?? '').trim() || null,
    vendor: String(x.vendor).trim(), lead_time: x.lead_time === '' ? null : x.lead_time, moq: x.moq === '' ? null : x.moq,
  }));
  return {
    mtimeMs, as_of: new Date(mtimeMs).toISOString(), items, pos, vendors,
    found: Object.fromEntries([['mrp', mrpT], ['po', poT], ['vendor', venT]].map(([k, t]) => [k, t ? { sheet: t.sheet.name, columns: Object.keys(t.map) } : null])),
  };
}

export class MrpBook {
  constructor(file) { this.file = file; this.cache = null; }

  /** Parsed tables, re-read when the file changes. */
  load() {
    if (!this.file) throw Object.assign(new Error('MRP workbook is not set up on the model host (MRP_FILE)'), { status: 503 });
    if (!existsSync(this.file)) throw Object.assign(new Error('MRP workbook not found at MRP_FILE'), { status: 503 });
    const { mtimeMs } = statSync(this.file);
    if (this.cache?.mtimeMs === mtimeMs) return this.cache;
    this.cache = parseSheets(readWorkbook(this.file), mtimeMs);
    return this.cache;
  }

  /** A book over sheets already in memory (fine-tune worlds; no file). */
  static fromSheets(sheets, savedAt = Date.now()) {
    const b = new MrpBook(null);
    const cache = parseSheets(sheets, savedAt);
    b.load = () => cache;
    return b;
  }

  /** Which sheets / columns were recognised (no values). */
  status() {
    const c = this.load();
    return { as_of: c.as_of, found: c.found, counts: { items: c.items.length, purchase_orders: c.pos.length, vendor_rows: c.vendors.length } };
  }

  itemStatus(q) {
    const c = this.load();
    if (!c.found.mrp) return { as_of: c.as_of, error: 'MRP sheet not recognised in the workbook' };
    const rows = c.items.filter(x => matches(q, x.item, x.description));
    const out = rows.map(x => ({ ...x, vendors: this.#vendorsFor(c, x) }));
    return { as_of: c.as_of, source: 'MRP workbook', ...cap(out) };
  }

  /** Items whose stock (with incoming POs) covers fewer than `months` of average use. */
  lowStock(months = 2, limit = MAX_ROWS) {
    const c = this.load();
    if (!c.found.mrp) return { as_of: c.as_of, error: 'MRP sheet not recognised in the workbook' };
    const m = Number.isFinite(Number(months)) && Number(months) > 0 ? Math.min(Number(months), 12) : 2;
    const rows = c.items.filter(x => x.avg_3_month_usage > 0 && x.months_with_incoming != null && x.months_with_incoming < m)
      .sort((a, b) => a.months_with_incoming - b.months_with_incoming)
      .map(x => ({ ...x, vendors: this.#vendorsFor(c, x) }));
    const max = Math.min(Math.max(Number(limit) || MAX_ROWS, 1), 1000);
    return { as_of: c.as_of, source: 'MRP workbook', threshold_months: m, ...cap(rows, max) };
  }

  /** PO lines not fully received yet. */
  openPOs(q) {
    const c = this.load();
    if (!c.found.po) return { as_of: c.as_of, error: 'PO sheet not recognised in the workbook' };
    const open = c.pos.filter(p => !/^(received|closed|cancel)/i.test(p.status ?? '') && (p.remaining == null || p.remaining > 0))
      .filter(p => matches(q, p.item, p.description, p.vendor, p.po))
      .sort((a, b) => String(b.order_date).localeCompare(String(a.order_date)));
    return { as_of: c.as_of, source: 'MRP workbook (PO sheet)', ...cap(open) };
  }

  vendorInfo(q) {
    const c = this.load();
    if (!c.found.vendor) return { as_of: c.as_of, error: 'Vendor information sheet not recognised in the workbook' };
    return { as_of: c.as_of, source: 'MRP workbook (vendor sheet)', ...cap(c.vendors.filter(v => matches(q, v.item, v.ingredient, v.vendor))) };
  }

  #vendorsFor(c, x) {
    return c.vendors.filter(v => (v.item && norm(v.item) === norm(x.item)) || (v.ingredient && x.description && norm(v.ingredient) === norm(x.description)))
      .slice(0, 5).map(v => ({ vendor: v.vendor, lead_time: v.lead_time, moq: v.moq }));
  }
}
