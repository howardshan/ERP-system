// Self-test: the safety rails — network lock, cloud-model refusal, agent profile
// injection, file library rules (no delete, type checks). FAKE data only.
import { ok, done, cleanup, scratch, GATEWAY_DIR } from './lib.mjs';
import { AgentProfile, isCloudModel, withProfile } from '../agent.mjs';
import { FileStore } from '../files.mjs';
import { Readable } from 'node:stream';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';

const blocked = async (fn) => {
  try {
    const r = fn();
    if (r && typeof r.then === 'function') await r;
    if (r && typeof r.destroy === 'function') r.on?.('error', () => {}), r.destroy();
    return false;
  } catch (e) { return /network lock/.test(e.message); }
};

try {
  // ── Network lock (loaded by lib.mjs) ──
  ok(await blocked(() => fetch('https://example.com')), 'network lock blocks fetch to the internet');
  ok(await blocked(() => fetch('https://xyz.supabase.co/rest/v1/')), 'network lock blocks Supabase');
  ok(await blocked(() => https.get('https://example.com')), 'network lock blocks https');
  ok(await blocked(() => http.get('http://example.com')), 'network lock blocks http');
  ok(await blocked(() => net.connect(443, 'example.com')), 'network lock blocks raw sockets');
  ok(await blocked(() => net.createConnection({ host: '1.1.1.1', port: 80 })), 'network lock blocks sockets by IP');
  ok(await blocked(() => tls.connect(443, 'example.com')), 'network lock blocks tls');
  ok(!(await blocked(() => net.connect(9, '127.0.0.1'))), 'network lock still allows this computer');

  // ── Cloud models ──
  ok(isCloudModel('gpt-oss:120b-cloud') && isCloudModel('qwen3-coder:480b-cloud') && isCloudModel('deepseek-v3.1:671b-cloud'), 'cloud models are recognised');
  ok(!isCloudModel('qwen3:32b') && !isCloudModel('cloudy-llama:7b'), 'local models are not mistaken for cloud');

  // ── Agent profile ──
  const priv = await scratch('agent-private');
  const p = new AgentProfile(join(GATEWAY_DIR, 'agent'), priv);
  p.init();
  const company = join(priv, 'COMPANY.md');
  await writeFile(company, '# FAKE company — selftest');
  p.init();
  ok((await readFile(company, 'utf8')).includes('FAKE company'), 'profile init never overwrites private files');
  const text = p.text();
  ok(['RULES', 'SOUL', 'PROCESS', 'TOOLS'].every(k => text.includes(k)) && text.includes('FAKE company'), 'profile = public rules + private files');
  ok(text.indexOf('不做猜测') > -1 || text.indexOf('不猜') > -1 || text.indexOf('猜测') > -1, 'rules say: no guessing');
  const chat = withProfile({ messages: [{ role: 'system', content: 'S' }, { role: 'user', content: 'U' }] }, 'PROFILE');
  ok(chat.messages[0].content.startsWith('PROFILE') && chat.messages[0].content.endsWith('S') && chat.messages[1].content === 'U', 'profile goes in front of the system message');
  const plain = { messages: [{ role: 'user', content: 'hi' }] };
  ok(withProfile(plain, 'PROFILE') === plain, 'plain chats (model test) get no profile');

  // ── File library ──
  const lib = new FileStore(await scratch('library'));
  await lib.init();
  const body = (s) => Object.assign(Readable.from([Buffer.from(s)]), { headers: { 'content-length': String(Buffer.byteLength(s)) } });
  const meta = await lib.save(body('FAKE 文件内容'), { name: '测试-假文件.txt', mime: 'text/plain', uploadedBy: 'selftest' });
  const listed = await lib.list();
  ok(listed.length === 1 && listed[0].name === '测试-假文件.txt' && listed[0].kind === 'document', 'upload + list (Chinese file name)');
  const hit = await lib.get(meta.id);
  const chunks = []; for await (const c of hit.stream()) chunks.push(c);
  ok(Buffer.concat(chunks).toString() === 'FAKE 文件内容', 'download returns the same bytes');
  let e1 = null; try { await lib.save(body('MZ'), { name: 'x.exe' }); } catch (e) { e1 = e; }
  ok(e1?.status === 415, '.exe is refused (415)');
  let e2 = null; try { await lib.save(Object.assign(Readable.from([]), { headers: {} }), { name: 'empty.txt' }); } catch (e) { e2 = e; }
  ok(e2?.status === 400 && (await lib.list()).length === 1, 'empty file is refused and leaves nothing behind');
  ok(!('delete' in lib) && !('remove' in lib) && !('move' in lib), 'file library has no delete / move');
  const server = await readFile(join(GATEWAY_DIR, 'server.mjs'), 'utf8');
  ok(!/method === 'DELETE'|'DELETE \//.test(server), 'gateway has no DELETE route');
} catch (e) {
  ok(false, 'safety test ran', e.stack || e.message);
} finally {
  await cleanup();
  done();
}
