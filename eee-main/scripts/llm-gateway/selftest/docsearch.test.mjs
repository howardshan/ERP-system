// Self-test: purchasing MRP check + document search index, end to end on FAKE data.
//   - mrp-check on a FAKE workbook prints structure only (no cell values)
//   - the search index is built with this computer's embedding model (bge-m3)
//     from a FAKE file library into a FAKE agent folder, then searched.
import { ok, info, done, cleanup, scratch, GATEWAY_DIR, OLLAMA } from './lib.mjs';
import { writeFakeLibrary, addLibraryFile } from './fixtures/make-docs.mjs';
import { makeFakeMrp } from './fixtures/fake-mrp.mjs';
import { indexLibrary, DocIndex, chunkText, EMBED_MODEL } from '../docindex.mjs';
import { spawnSync } from 'node:child_process';
import { writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

try {
  // ── MRP check prints structure only ──
  const mrpDir = await scratch('mrp');
  const mrpFile = join(mrpDir, 'FAKE-MRP.xlsx');
  writeFileSync(mrpFile, makeFakeMrp());
  const chk = spawnSync(process.execPath, [join(GATEWAY_DIR, 'mrp-check.mjs')], { env: { ...process.env, MRP_FILE: mrpFile }, encoding: 'utf8' });
  ok(chk.status === 0 && /OK +MRP sheet/.test(chk.stdout) && /OK +PO sheet/.test(chk.stdout) && /OK +Vendor sheet/.test(chk.stdout), 'mrp-check recognises the MRP, PO and vendor sheets', chk.stdout + chk.stderr);
  ok(/items 5, purchase orders 3, vendor rows 3/.test(chk.stdout), 'mrp-check counts rows');
  ok(!/FAKE|FK-|@|\d{3,}\.\d|0036/.test(chk.stdout.replace(/last saved: \S+/, '')), 'mrp-check prints no cell values (names, codes, numbers, e-mails)', chk.stdout);
  const miss = spawnSync(process.execPath, [join(GATEWAY_DIR, 'mrp-check.mjs')], { env: { ...process.env, MRP_FILE: join(mrpDir, 'missing.xlsx') }, encoding: 'utf8' });
  ok(miss.status === 1 && /not found/.test(miss.stdout), 'mrp-check reports a missing workbook');

  // ── Chunking ──
  const long = Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 段：` + '测试内容。'.repeat(20)).join('\n\n');
  const ch = chunkText(long);
  ok(ch.length > 3 && ch.every(c => c.length <= 900), 'long text is split into chunks of at most 900 characters', ch.map(c => c.length).join(','));
  ok(ch.join('').includes('第 30 段'), 'no text is lost at the end');

  // ── Index + search with the local embedding model ──
  let embedOk = false;
  try { embedOk = (await (await fetch(`${OLLAMA}/api/tags`)).json()).models.some(m => m.name.startsWith(EMBED_MODEL)); } catch { /* no Ollama */ }
  if (!ok(embedOk, `local embedding model ${EMBED_MODEL} is installed`, `run: ollama pull ${EMBED_MODEL}`)) throw null;
  const lib = await scratch('ds-library');
  const agent = await scratch('ds-agent');
  writeFakeLibrary(lib);
  addLibraryFile(lib, 'FAKE-采购SOP.txt', Buffer.from('FAKE 采购流程（虚构）\n采购申请单金额 500 美元以下由 FAKE 主管 A 审批，500 美元以上还需 FAKE 经理 B 审批。\n审批后在系统里建 PO，并把 PDF 发给供应商。\n'), 'document');
  const logs = [];
  const c1 = await indexLibrary({ uploadDir: lib, agentDir: agent, ollama: OLLAMA, onProgress: (m) => logs.push(m) });
  info(`first run: files ${c1.files}, indexed ${c1.indexed}, unreadable ${c1.unreadable}, chunks ${c1.chunks}`);
  ok(c1.indexed >= 7 && c1.unreadable >= 2, 'readable fake documents are indexed, unreadable ones skipped');
  ok(!logs.some(m => /FAKE|\.docx|\.pdf|\.xlsx/.test(m)), 'progress messages carry no file names');
  ok(readdirSync(join(agent, 'doc-index')).length === c1.indexed, 'one index file per document, in the agent folder');
  const c2 = await indexLibrary({ uploadDir: lib, agentDir: agent, ollama: OLLAMA });
  ok(c2.indexed === 0 && c2.cached === c1.indexed, 'second run re-embeds nothing (same sha256)');

  const idx = new DocIndex(agent, OLLAMA);
  const top = async (q) => (await idx.search(q, 3)).results?.[0]?.file;
  ok(await top('采购申请单多少钱以上要经理审批？') === 'FAKE-采购SOP.txt', 'Chinese question finds the purchasing SOP');
  ok(await top('鸡肉粉的供应商交期几天？') === 'FAKE-供应商清单.xlsx', 'question finds the supplier sheet');
  ok(await top('What is the maximum moisture in the supplier spec?') === 'FAKE-供应商规格.pdf', 'English question finds the PDF spec');
  const r = await idx.search('水活性上限是多少', 2);
  ok(r.results.some(x => x.file === 'FAKE-质量手册.docx' && x.text.includes('0.65')), 'results carry the passage text with the numbers', JSON.stringify(r).slice(0, 200));
  ok(r.results.every((x, i, a) => i === 0 || a[i - 1].score >= x.score), 'results are sorted by score');
  ok(typeof (await idx.search('')).error === 'string', 'empty question is rejected');
  const empty = await new DocIndex(await scratch('ds-empty'), OLLAMA).search('anything');
  ok(empty.total === 0 && /empty/.test(empty.note), 'empty index says so instead of failing');
} catch (e) {
  if (e) ok(false, 'document search test ran', e.stack || e.message);
} finally {
  await cleanup();
  done();
}
