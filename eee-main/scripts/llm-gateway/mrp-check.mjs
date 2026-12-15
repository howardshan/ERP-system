/**
 * Check that the MRP workbook (MRP_FILE) can be read by the agent tools.
 *
 *   npm run agent:mrp-check
 *
 * Prints which sheets and columns were recognised and how many rows — never
 * any cell value. Read-only: the workbook is never written.
 */
import './netlock.mjs';
import { MrpBook } from './mrp.mjs';
import { MRP_FILE } from './config.mjs';

try {
  const s = new MrpBook(MRP_FILE).status();
  console.log(`MRP workbook last saved: ${s.as_of}`);
  for (const [k, label] of [['mrp', 'MRP sheet'], ['po', 'PO sheet'], ['vendor', 'Vendor sheet']]) {
    const f = s.found[k];
    console.log(f ? `OK   ${label}: "${f.sheet}" — columns found: ${f.columns.join(', ')}` : `MISS ${label}: not recognised (header row not found)`);
  }
  console.log(`rows: items ${s.counts.items}, purchase orders ${s.counts.purchase_orders}, vendor rows ${s.counts.vendor_rows}`);
} catch (e) {
  console.log(`cannot read the MRP workbook: ${e.message}`);
  process.exitCode = 1;
}
