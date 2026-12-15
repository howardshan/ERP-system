// Self-test: text extraction from every supported document type (FAKE documents).
import { ok, done, cleanup, scratch } from './lib.mjs';
import { extractText } from '../extract.mjs';
import { writeFakeDocs, EXPECT, UNREADABLE } from './fixtures/make-docs.mjs';
import { join } from 'node:path';

try {
  const dir = await scratch('docs');
  writeFakeDocs(dir);
  for (const [name, wants] of Object.entries(EXPECT)) {
    const r = await extractText(join(dir, name), name);
    const missing = wants.filter(w => !r.text?.includes(w));
    ok(r.supported && !missing.length, `reads ${name.split('.').pop()} (${name})`, missing.length ? `missing "${missing[0]}" in ${JSON.stringify(r).slice(0, 200)}` : '');
  }
  for (const name of UNREADABLE) {
    const r = await extractText(join(dir, name), name);
    ok(!r.supported && r.reason, `${name} → listed as unread, no crash`, JSON.stringify(r));
  }
} catch (e) {
  ok(false, 'extract test ran', e.stack || e.message);
} finally {
  await cleanup();
  done();
}
