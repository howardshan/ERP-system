// A FICTIONAL company world for fine-tune data. Nothing here is real: product
// names are generic, every code is made up (DM-, DWO-, DL-, RM-D…), numbers are
// random. The same seed always gives the same world, so the eval harness can
// rebuild exactly the world an eval question was written against.

/** Small seeded PRNG (mulberry32). */
export function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = (arr) => arr[Math.floor(next() * arr.length)];
  const shuffle = (arr) => { const a2 = [...arr]; for (let i = a2.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [a2[i], a2[j]] = [a2[j], a2[i]]; } return a2; };
  const round = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;
  return { next, int, pick, shuffle, round };
}

// Generic pet-treat products. Pairs like "Dental Chew Bone" / "… XL" exist on
// purpose: they make product searches ambiguous.
export const PRODUCT_POOL = [
  'Chicken Jerky Strip', 'Duck Wrap Stick', 'Beef Lung Bite', 'Salmon Skin Roll',
  'Dental Chew Bone', 'Dental Chew Bone XL', 'Sweet Potato Chew', 'Lamb Ear Slice',
  'Turkey Tendon', 'Cheese Soft Chew', 'Pumpkin Soft Chew', 'Rabbit Ear Crisp',
];
export const MATERIAL_POOL = [
  'Glycerin 99%', 'Rice Flour', 'Chicken Meal', 'Potato Starch', 'Gelatin', 'Pea Protein',
  'Citric Acid', 'Calcium Carbonate', 'Mixed Tocopherols', 'Oat Fiber', 'Sweet Potato Powder', 'Beef Liver Powder',
];
export const LOCATIONS = ['WH-A1', 'WH-A2', 'WH-B1', 'WH-COLD', 'MIX-ROOM'];
export const DOWNTIME = ['die change', 'extruder jam', 'waiting for mix', 'cleaning', 'cutter blade change', 'sensor fault'];
export const FAIL_REASONS = ['aw high', 'aw high after redry', 'texture too soft', 'color off'];

const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();
const ymd = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/**
 * Build one fictional world. `now` is fixed per world so tool results do not
 * depend on the minute the generator ran.
 */
export function makeWorld(seed, now = Date.now()) {
  const r = rng(seed);
  const ago = (days) => iso(now - days * DAY);

  // ── Products (QC / packaging) ─────────────────────────────────────────────
  let names = r.shuffle(PRODUCT_POOL).slice(0, r.int(3, 6));
  if (r.next() < 0.35 && !names.includes('Dental Chew Bone')) names = [...names.slice(0, -1), 'Dental Chew Bone', 'Dental Chew Bone XL'];
  const used = new Set();
  const products = names.map((name, i) => {
    let code; do { code = `DM-${r.int(100, 899)}`; } while (used.has(code)); used.add(code);
    return { id: `p${i}`, code, name };
  });

  // ── Carts and work orders ──────────────────────────────────────────────────
  const workOrders = [];
  const carts = [];
  for (const p of products) {
    for (let w = 0; w < r.int(1, 3); w++) {
      const wo = `DWO-${r.int(1000, 9899)}`;
      if (workOrders.some(x => x.no === wo)) continue;
      const status = r.pick(['open', 'in_progress', 'in_progress', 'closed']);
      workOrders.push({ no: wo, product: p, item: `FI-${r.int(100, 999)}`, machine: `M-${r.int(1, 6)}`, planned_qty: r.int(4, 40) * 50, planned_date: ymd(now + r.int(-5, 10) * DAY), status });
      for (let c = 1; c <= r.int(3, 8); c++) {
        const stage = r.pick(['production', 'dry_room', 'dry_room', 'testing', 'released', 'released', 'packaged']);
        carts.push({ code: `${wo}-${String(c).padStart(3, '0')}`, wo, product: p, stage, dryer: r.int(1, 8), in_days: r.round(r.next() * 4, 1), released_days: r.int(0, 22), packaging: r.next() < 0.5 ? `PK-${r.int(10, 99)}` : null });
      }
    }
  }
  const pending = carts.filter(c => c.stage === 'testing');
  const holds = r.shuffle(carts.filter(c => c.stage === 'dry_room')).slice(0, r.int(0, 2));
  const fails = r.shuffle(carts).slice(0, r.int(0, 4)).map((c, i) => ({
    cart: c, aw: r.round(0.66 + r.next() * 0.1, 2), days_ago: r.round(r.next() * 6, 1),
    outcome: r.pick(['open', 'open', 'retest_passed', 'disposed']), reason: r.pick(FAIL_REASONS), group: r.int(1, 4), sample: `S-${r.int(1000, 9999)}${i}`,
  }));
  const passes = r.shuffle(carts).slice(0, r.int(0, 6)).map((c, i) => ({ cart: c, aw: r.round(0.5 + r.next() * 0.12, 2), days_ago: r.round(r.next() * 6, 1), sample: `S-${r.int(1000, 9999)}${i}` }));
  const passedToday = r.int(0, 25), failedToday = Math.min(fails.filter(f => f.days_ago < 1).length + r.int(0, 2), 9);

  // ── Daily report ─────────────────────────────────────────────────────────
  const reportDate = ymd(now - r.int(0, 3) * DAY);
  const emptyShift = r.pick(['1st', '2nd', '3rd', null]);
  const daily = [];
  for (const shift of ['1st', '2nd', '3rd']) {
    if (shift === emptyShift) continue;
    for (let k = 0; k < r.int(1, 3); k++) {
      const w = r.pick(workOrders);
      const from = r.int(1, 30);
      daily.push({ shift, machine_code: w.machine, work_order_no: w.no, work_order: null, item_number: w.item, output_qty: r.int(40, 400), work_hours: r.pick([6, 7, 7.5, 8]), down_hours: r.pick([0, 0, 0.5, 1, 1.5]), downtime_reason: null, lbs_good_produced: r.int(150, 1600), cart_from: from, cart_to: from + r.int(0, 5) });
      const last = daily[daily.length - 1];
      if (last.down_hours > 0) last.downtime_reason = r.pick(DOWNTIME);
    }
  }

  // ── Warehouse ────────────────────────────────────────────────────────────
  const materials = r.shuffle(MATERIAL_POOL).slice(0, r.int(4, 8)).map((name, i) => ({
    id: `m${i}`, sku: `RM-D${r.int(100, 899)}`, name, item_type: 'raw_material', status: 'active', shelf_life_days: r.pick([180, 365, 540, 730]), standard_cost: r.round(0.2 + r.next() * 9, 2), uom: r.pick(['lb', 'kg']),
  }));
  const lots = [];
  for (const m of materials) {
    for (let l = 0; l < r.int(1, 3); l++) {
      const onHand = r.int(0, 60) * 25;
      const alloc = Math.min(onHand, r.int(0, 10) * 25);
      lots.push({ m, lot: `DL-${r.int(10000, 99999)}`, status: r.pick(['available', 'available', 'available', 'quarantine', 'on_hold']), expiry: ymd(now + r.int(-20, 300) * DAY), location: r.pick(LOCATIONS), on_hand: onHand, allocated: alloc });
    }
  }
  const receipts = r.shuffle(lots).slice(0, r.int(0, 4)).map((l, i) => ({ grn_no: `GRN-D${r.int(1000, 9999)}${i}`, received_at: ago(r.int(0, 20)), item_sku: l.m.sku, item_name: l.m.name, lot_number: l.lot, quantity: r.int(4, 40) * 25, uom: l.m.uom, supplier: `Supplier ${String.fromCharCode(65 + r.int(0, 25))}` }));

  // ── Purchasing MRP workbook (same columns as the real one; all made up) ──
  const vendorNames = r.shuffle(['Vendor Alpha', 'Vendor Birch', 'Vendor Cedar', 'Vendor Delta', 'Vendor Ember', 'Vendor Fjord', 'Vendor Grove']);
  const mrpItems = materials.map((m, i) => {
    const avg = r.round(r.int(5, 400) * (m.uom === 'lb' ? 10 : 4), 1);
    const cover = r.pick([0.2, 0.4, 0.7, 1.1, 1.6, 2.5, 3.2, 5, 8]);
    const cur = r.round(avg * cover, 1);
    const incoming = r.next() < 0.35 ? r.int(2, 20) * 100 : 0;
    return { item: m.sku, desc: m.name, last: r.round(avg * (0.6 + r.next() * 0.8), 1), avg, cur, incoming, moh: r.round(cur / avg, 1), vendor: vendorNames[i % vendorNames.length], lead: ((n) => `${n} week${n > 1 ? "s" : ""}`)(r.int(1, 8)), moq: `${r.int(1, 40) * 25} ${m.uom}` };
  });
  const mrpPOs = [];
  for (const it of mrpItems) {
    for (let k = 0; k < r.int(0, 2); k++) {
      const ord = r.int(4, 80) * 25;
      const state = r.pick(['open', 'open', 'partial', 'received']);
      const del = state === 'received' ? ord : state === 'partial' ? Math.round(ord * r.pick([0.25, 0.5, 0.6])) : 0;
      mrpPOs.push({ date: ymd(now - r.int(1, 40) * DAY), item: it.item, desc: it.desc, vendor: it.vendor, po: `00${r.int(30000, 39999)}`, ord, price: r.round(0.3 + r.next() * 9, 2), del_date: state === 'open' ? null : ymd(now - r.int(0, 10) * DAY), del, status: state === 'received' ? 'Received' : state === 'partial' ? 'Partial' : null });
    }
  }
  const mrpSavedDaysAgo = r.int(0, 3);

  // ── Documents in the file library (fictional SOP passages, random numbers) ──
  const approve = r.pick([300, 500, 750, 1000]);
  const buffer = r.pick([10, 15, 20, 30]);
  const rowsPerForm = r.pick([6, 8, 10]);
  const docs = [
    { file: 'DEMO-Purchasing-SOP.docx', topic: 'po', text: `DEMO 采购流程（虚构）：下 PO 前先在 PO Log 取号，并把号码登记到 MRP 表的 PO 页。采购申请单金额 ${approve} 美元以下由采购主管审批；${approve} 美元及以上还需要运营经理审批。审批通过后才能在系统里建 PO，并把 PO 的 PDF 发给供应商，同时抄送主管。` },
    { file: 'DEMO-Disposal-Procedure.pdf', topic: 'disposal', text: `DEMO 报废流程（虚构）：过期原料先联系供应商申请延长保质期，供应商通常要求寄小样检测；不能延期的才报废。报废单每页 ${rowsPerForm} 行，最后一页写合计金额；打印后先由 QC 签字，再交各部门批准。` },
    { file: 'DEMO-Formula-Costing.xlsx', topic: 'costing', text: `DEMO 配方报价（虚构）：复制最新的成本表，粘贴物料号、描述和每批用量；描述要和系统里的名称一致，否则取不到价格。核对用量合计等于批量、成本占比合计 100%。报价在总成本上加 ${buffer}% 缓冲。` },
    { file: 'DEMO-Weekly-Planning.docx', topic: 'weekly', text: 'DEMO 每周用料计算（虚构）：每周从生产计划表复制物料号和实际数量，去重后用 SUMIF 汇总，粘贴到周用料表。以仓库数量为准，不要用混料间的数量；仓库库存接近本周用量时要提前下 PO，一般按 2 到 3 个月的用量订货。' },
  ];

  // Some worlds are big, to train "only 40 of N shown".
  if (r.next() < 0.12) {
    const p = products[0];
    const wo = `DWO-${r.int(9900, 9999)}`;
    for (let c = 1; c <= r.int(45, 70); c++) carts.push({ code: `${wo}-${String(c).padStart(3, '0')}`, wo, product: p, stage: 'released', dryer: r.int(1, 8), in_days: 1, released_days: r.int(0, 22), packaging: null });
    workOrders.push({ no: wo, product: p, item: `FI-${r.int(100, 999)}`, machine: 'M-1', planned_qty: 3000, planned_date: ymd(now), status: 'in_progress' });
  }

  const firstCount = r.int(10, 120);
  const passRate = r.round(0.7 + r.next() * 0.28, 2);
  const firstPass = Math.round(firstCount * passRate);
  return {
    seed, now, products, workOrders, carts, pending, holds, fails, passes, passedToday, failedToday,
    now, reportDate, daily, materials, lots, receipts, mrpItems, mrpPOs, mrpSavedDaysAgo, docs, docFacts: { approve, buffer, rowsPerForm },
    longestWait: r.int(10, 240),
    exitDays: Array.from({ length: 14 }, (_, i) => ({ date: ymd(now + i * DAY), carts: r.int(0, 14) })),
    overdue: r.int(0, 4),
    metrics: { total_sub_lots: firstCount + r.int(0, 60), pass_rate: passRate, first_inspection_count: firstCount, first_pass_count: firstPass, first_fail_count: firstCount - firstPass, retest_count: r.int(0, 10), redry_count: r.int(0, 8), scrap_count: r.int(0, 3), avg_drying_minutes: r.int(600, 1800) },
    fail: null, // name of an API function that should throw (tool-error scenarios)
    ago, ymd: (days) => ymd(now + days * DAY),
  };
}
