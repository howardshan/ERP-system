// Self-test: the document review end to end — local model reads a FAKE file
// library and writes notes + a gap report into a FAKE agent folder.
import { ok, info, done, cleanup, scratch, ollamaReady, MODEL, GATEWAY_DIR, FIXTURES, OLLAMA } from './lib.mjs';
import { writeFakeLibrary, addLibraryFile, UNREADABLE } from './fixtures/make-docs.mjs';
import { visionReady } from '../media.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { readdir, readFile, copyFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

function runReview(env, args = []) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [join(GATEWAY_DIR, 'review-docs.mjs'), ...args], { env: { ...process.env, ...env } });
    let out = '';
    p.stdout.on('data', d => (out += d)); p.stderr.on('data', d => (out += d));
    p.on('close', code => resolve({ code, out }));
  });
}

try {
  if (!ok(await ollamaReady(), `local model ${MODEL} is running`, 'start Ollama / pull the model first')) throw null;
  const libDir = await scratch('review-library');
  const agentDir = await scratch('review-agent');
  writeFakeLibrary(libDir);
  // One fake training video (on-screen text only) — checks media → text → notes → report.
  const mp4 = join(await scratch('review-media'), 'v.mp4');
  spawnSync(process.env.FFMPEG || 'ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x1e3a5f:s=1280x720:d=6',
    '-vf', "drawtext=fontfile='C\\:/Windows/Fonts/arial.ttf':text='FAKE-SKU-777 Dryer 5 max 0.62 aw':fontsize=64:fontcolor=white:x=(w-tw)/2:y=(h-th)/2",
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', mp4], { windowsHide: true });
  const withVideo = ok(await visionReady(OLLAMA), 'vision model available for the fake video');
  addLibraryFile(libDir, 'FAKE-培训视频.mp4', readFileSync(mp4), 'video');
  for (const f of ['COMPANY.md', 'MEMORY.md']) await copyFile(join(FIXTURES, 'fake-agent', f), join(agentDir, f));

  const t0 = Date.now();
  const r = await runReview({ ERP_UPLOAD_DIR: libDir, ERP_AGENT_DIR: agentDir, REVIEW_MODEL: MODEL });
  info(`review took ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  ok(r.code === 0, 'review finished', r.out.slice(-400));
  ok(!/FAKE-/.test(r.out), 'console shows no file names or content');

  const notes = await readdir(join(agentDir, 'doc-notes'));
  ok(notes.length === (withVideo ? 8 : 7), `one note file per readable file (7 documents${withVideo ? ' + 1 video' : ''})`, `got ${notes.length}`);
  const allNotes = (await Promise.all(notes.map(n => readFile(join(agentDir, 'doc-notes', n), 'utf8')))).join('\n');
  ok(allNotes.includes('0.65') && allNotes.includes('14'), 'notes keep facts from the documents (0.65, 14 days)');
  if (withVideo) ok(allNotes.includes('777'), 'notes include what was on screen in the video (FAKE-SKU-777)');
  const mediaText = await readdir(join(agentDir, 'media-text')).catch(() => []);
  ok(mediaText.length === 2, 'media converted to text and cached (video + photo)', `got ${mediaText.length}`);

  const reports = (await readdir(join(agentDir, 'reports'))).filter(f => f.endsWith('.md'));
  ok(reports.length === 1, 'report written');
  const report = await readFile(join(agentDir, 'reports', reports[0]), 'utf8');
  for (const h of ['资料覆盖', '缺口', '矛盾', 'COMPANY.md', 'MEMORY.md', '补充']) ok(report.includes(h), `report has section: ${h}`);
  ok(UNREADABLE.filter(n => !n.endsWith('.jpg')).every(n => report.includes(n)), 'report lists the unread files');

  const again = await runReview({ ERP_UPLOAD_DIR: libDir, ERP_AGENT_DIR: agentDir, REVIEW_MODEL: MODEL });
  ok(/cached/.test(again.out) && !/part 1\/1 read/.test(again.out), 'second run re-uses notes (no re-reading)');

  // --no-media: a new video is left alone (not converted), documents still reviewed.
  addLibraryFile(libDir, 'FAKE-新视频.mp4', Buffer.concat([readFileSync(mp4), Buffer.from('x')]), 'video');
  const noMedia = await runReview({ ERP_UPLOAD_DIR: libDir, ERP_AGENT_DIR: agentDir, REVIEW_MODEL: MODEL }, ['--no-media']);
  ok(noMedia.code === 0 && /--no-media/.test(noMedia.out) && !/media \d+\/\d+/.test(noMedia.out), '--no-media run skips video conversion', noMedia.out.slice(-400));
  ok((await readdir(join(agentDir, 'media-text'))).length === 2, '--no-media converted nothing new');

  const cloud = await runReview({ ERP_UPLOAD_DIR: libDir, ERP_AGENT_DIR: agentDir, REVIEW_MODEL: 'gpt-oss:120b-cloud' });
  ok(cloud.code !== 0 && /cloud models are not allowed/.test(cloud.out), 'refuses a cloud model');
  const remote = await runReview({ ERP_UPLOAD_DIR: libDir, ERP_AGENT_DIR: agentDir, OLLAMA_URL: 'https://example.com' });
  ok(remote.code !== 0 && /network lock/.test(remote.out), 'refuses a non-local Ollama address');
} catch (e) {
  if (e) ok(false, 'review test ran', e.stack || e.message);
} finally {
  await cleanup();
  done();
}
