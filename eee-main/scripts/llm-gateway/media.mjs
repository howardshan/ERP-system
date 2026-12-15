// Video / audio / image → text, entirely on this machine, for the document review.
//
//   audio:  ffmpeg decodes → transcribe.py (faster-whisper, network-locked) → timed transcript
//   video:  transcript (as audio)  +  one frame every N seconds (ffmpeg) → local vision model
//   image:  ffmpeg normalises to JPEG → local vision model
//
// The result reads like a document: "[mm:ss] what was said" and "[mm:ss] what is on screen",
// so the review treats it like any other file. Frames are written to a temp folder
// and removed right after; nothing is sent anywhere but this computer's Ollama.
//
// Env: FFMPEG, FFPROBE (default: on PATH), PYTHON (default python),
//      VISION_MODEL (default qwen3-vl:8b), WHISPER_MODEL (default large-v3-turbo),
//      MEDIA_MAX_FRAMES (default 30), MEDIA_MIN_FRAME_SECONDS (default 5).

import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCloudModel } from './agent.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const FFPROBE = process.env.FFPROBE || 'ffprobe';
const PYTHON = process.env.PYTHON || 'python';
export const VISION_MODEL = process.env.VISION_MODEL || 'qwen3-vl:8b';
const MAX_FRAMES = Number(process.env.MEDIA_MAX_FRAMES || 30);
const MIN_FRAME_SECONDS = Number(process.env.MEDIA_MIN_FRAME_SECONDS || 5);

if (isCloudModel(VISION_MODEL)) throw new Error('cloud models are not allowed: media must stay on this machine');

function run(cmd, args, { timeoutMs = 4 * 3600_000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true });
    const out = [], err = [];
    const t = setTimeout(() => p.kill(), timeoutMs);
    p.stdout.on('data', d => out.push(d));
    p.stderr.on('data', d => err.push(d));
    p.on('error', e => { clearTimeout(t); reject(e); });
    p.on('close', code => {
      clearTimeout(t);
      const stdout = Buffer.concat(out).toString('utf8');
      if (code === 0) resolve(stdout);
      else reject(Object.assign(new Error(`${cmd} exited ${code}: ${Buffer.concat(err).toString('utf8').slice(-300) || stdout.slice(-300)}`), { stdout }));
    });
  });
}

const mmss = (sec) => {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return (h ? `${h}:${String(m).padStart(2, '0')}` : String(m).padStart(2, '0')) + ':' + String(r).padStart(2, '0');
};

async function probe(path) {
  const j = JSON.parse(await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path], { timeoutMs: 60_000 }));
  const streams = j.streams ?? [];
  return {
    duration: Number(j.format?.duration) || 0,
    hasAudio: streams.some(s => s.codec_type === 'audio'),
    hasVideo: streams.some(s => s.codec_type === 'video' && s.disposition?.attached_pic !== 1),
  };
}

async function transcript(path) {
  const outText = await run(PYTHON, [join(here, 'transcribe.py'), path], { timeoutMs: 6 * 3600_000 })
    .catch(e => e.stdout || JSON.stringify({ error: e.message }));
  const j = JSON.parse(outText.trim().split('\n').pop() || '{}');
  if (j.error) throw new Error(j.error);
  return j;
}

async function describe(ollama, jpg, what) {
  const res = await fetch(`${ollama}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: VISION_MODEL, stream: false, think: false,
      options: { temperature: 0.1, num_ctx: 8192 },
      messages: [{
        role: 'user',
        images: [(await readFile(jpg)).toString('base64')],
        content: `这是公司内部${what}。用中文简要描述画面里与生产、仓储、质检、包装、设备、产品有关的内容；画面里能看到的文字、数字、标签、表格要原样抄下来。看不清就说看不清，不要猜。不超过 120 字。`,
      }],
    }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(j.error || `vision model ${res.status}`);
  return (j.message?.content ?? '').trim().replace(/\s*\n\s*/g, ' ');
}

/** Is the vision model available in this computer's Ollama? */
export async function visionReady(ollama) {
  try {
    const j = await (await fetch(`${ollama}/api/tags`, { signal: AbortSignal.timeout(5000) })).json();
    return (j.models ?? []).some(m => m.name === VISION_MODEL || m.model === VISION_MODEL);
  } catch { return false; }
}

/**
 * Turn one media file into text. Never throws.
 * @returns {{ supported: boolean, text?: string, reason?: string, notes: string[] }}
 */
export async function mediaToText(path, kind, { ollama, onProgress = () => {} }) {
  const notes = [];
  const sections = [];
  let tmp;
  try {
    tmp = await mkdtemp(join(tmpdir(), 'erp-media-'));
    const info = kind === 'image' ? { duration: 0, hasAudio: false, hasVideo: true } : await probe(path);
    const head = kind === 'image' ? '# 图片' : `# ${kind === 'video' ? '视频' : '音频'}，时长 ${mmss(info.duration)}`;

    if (kind !== 'image' && info.hasAudio) {
      onProgress('transcribing');
      try {
        const t = await transcript(path);
        const lines = (t.segments ?? []).filter(s => s.text).map(s => `[${mmss(s.start)}] ${s.text}`);
        sections.push(`## 语音转写（本机语音识别，语言 ${t.language ?? '?'}）\n${lines.join('\n') || '（没有识别到说话内容）'}`);
      } catch (e) {
        notes.push(`转写失败：${e.message.slice(0, 200)}`);
      }
    }

    if (kind === 'image' || (kind === 'video' && info.hasVideo)) {
      if (!(await visionReady(ollama))) {
        notes.push(`没有本机视觉模型 ${VISION_MODEL}，画面未读（ollama pull ${VISION_MODEL}）`);
      } else if (kind === 'image') {
        const jpg = join(tmp, 'image.jpg');
        await run(FFMPEG, ['-nostdin', '-v', 'error', '-i', path, '-frames:v', '1', '-vf', "scale='min(1280,iw)':-2", '-y', jpg], { timeoutMs: 120_000 });
        onProgress('describing image');
        sections.push(`## 画面（本机视觉模型）\n${await describe(ollama, jpg, '的一张图片')}`);
      } else {
        const every = Math.max(MIN_FRAME_SECONDS, Math.ceil(info.duration / MAX_FRAMES));
        await run(FFMPEG, ['-nostdin', '-v', 'error', '-i', path, '-vf', `fps=1/${every},scale='min(1024,iw)':-2`, '-frames:v', String(MAX_FRAMES), '-q:v', '3', join(tmp, 'f%04d.jpg')], { timeoutMs: 3600_000 });
        const frames = (await readdir(tmp)).filter(f => /^f\d+\.jpg$/.test(f)).sort();
        const lines = [];
        for (const [i, f] of frames.entries()) {
          onProgress(`frame ${i + 1}/${frames.length}`);
          lines.push(`[${mmss(i * every)}] ${await describe(ollama, join(tmp, f), `视频的一帧（${mmss(i * every)}）`)}`);
        }
        sections.push(`## 画面（每 ${every} 秒一帧，共 ${frames.length} 帧，本机视觉模型）\n${lines.join('\n')}`);
      }
    }

    if (!sections.length) return { supported: false, reason: notes.join('；') || 'no audio or picture found', notes };
    return { supported: true, text: [head, ...sections, ...(notes.length ? [`## 说明\n${notes.join('\n')}`] : [])].join('\n\n'), notes };
  } catch (e) {
    return { supported: false, reason: `could not read media: ${e.message.slice(0, 200)}`, notes };
  } finally {
    if (tmp) await rm(tmp, { recursive: true, force: true }); // our own temp frames
  }
}
