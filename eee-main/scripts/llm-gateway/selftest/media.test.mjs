// Self-test: video / audio / image → text on this machine (FAKE media made on the spot):
// speech-to-text, video frames and pictures read by the local vision model,
// and the network lock of the Python speech-to-text process.
import { ok, info, done, cleanup, scratch, OLLAMA, GATEWAY_DIR } from './lib.mjs';
import { mediaToText, visionReady, VISION_MODEL } from '../media.mjs';
import { spawnSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const PYTHON = process.env.PYTHON || 'python';
const sh = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true });
const FONT = "fontfile='C\\:/Windows/Fonts/arial.ttf'";
const SPEECH = 'This is a fake training video. The water activity limit for fake chew sticks is zero point six five. The supplier lead time is fourteen days.';

try {
  const dir = await scratch('media');
  ok(sh(FFMPEG, ['-version']).status === 0, 'ffmpeg is installed', 'install ffmpeg and put it on PATH (or set FFMPEG)');
  ok(sh(PYTHON, ['-c', 'import faster_whisper']).status === 0, 'speech-to-text (faster-whisper) is installed', `${PYTHON} -m pip install --user faster-whisper`);
  ok(await visionReady(OLLAMA), `vision model ${VISION_MODEL} is installed`, `ollama pull ${VISION_MODEL}`);

  // Fake voice (Windows text-to-speech), fake video with on-screen text, fake label picture.
  const wav = join(dir, 'voice.wav');
  sh('powershell', ['-NoProfile', '-Command',
    `Add-Type -AssemblyName System.Speech; $s=New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.Rate=-1; $s.SetOutputToWaveFile('${wav}'); $s.Speak('${SPEECH}'); $s.Dispose()`]);
  const mp4 = join(dir, 'video.mp4'), mp3 = join(dir, 'audio.mp3'), png = join(dir, 'label.png');
  sh(FFMPEG, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x1e3a5f:s=1280x720:d=12', '-i', wav,
    '-vf', `drawtext=${FONT}:text='FAKE-SKU-777  Dryer 5':fontsize=72:fontcolor=white:x=(w-tw)/2:y=(h-th)/2`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', mp4]);
  sh(FFMPEG, ['-y', '-v', 'error', '-i', wav, mp3]);
  sh(FFMPEG, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=white:s=1400x500', '-frames:v', '1',
    '-vf', `drawtext=${FONT}:text='Lot FL-999':fontsize=90:fontcolor=black:x=(w-tw)/2:y=(h-th)/2`, png]);
  const made = await readdir(dir);
  ok(['video.mp4', 'audio.mp3', 'label.png'].every(f => made.includes(f)), 'fake media created', made.join(', '));

  const tmpBefore = (await readdir(tmpdir())).filter(f => f.startsWith('erp-media-')).length;

  let t0 = Date.now();
  const v = await mediaToText(mp4, 'video', { ollama: OLLAMA });
  info(`video → text in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  ok(v.supported, 'video converted', v.reason);
  ok(/0\.65/.test(v.text) && /14/.test(v.text), 'video: speech transcribed (0.65, 14 days)', v.text?.slice(0, 300));
  ok(/\[00:0\d\]/.test(v.text ?? ''), 'video: transcript and frames carry timestamps');
  ok(/777/.test(v.text ?? ''), 'video: on-screen text read from frames (FAKE-SKU-777)', v.text?.slice(-300));

  t0 = Date.now();
  const a = await mediaToText(mp3, 'audio', { ollama: OLLAMA });
  info(`audio → text in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  ok(a.supported && /lead time/i.test(a.text) && !/画面/.test(a.text), 'audio: transcribed, no picture section', a.text?.slice(0, 300) ?? a.reason);

  const im = await mediaToText(png, 'image', { ollama: OLLAMA });
  ok(im.supported && /FL-999/.test(im.text), 'image: label text read (FL-999)', im.text ?? im.reason);

  const bad = await mediaToText(join(dir, 'label.png'), 'video', { ollama: OLLAMA });
  ok(typeof bad.supported === 'boolean', 'odd input does not crash');

  const tmpAfter = (await readdir(tmpdir())).filter(f => f.startsWith('erp-media-')).length;
  ok(tmpAfter <= tmpBefore, 'temporary frames are removed afterwards');

  // The Python speech-to-text process locks its own network.
  const lock = sh(PYTHON, ['-c',
    `import sys; sys.path.insert(0, r'${GATEWAY_DIR}'); import transcribe, socket; transcribe.lock_network()\n` +
    `try:\n  socket.create_connection(('1.1.1.1', 80), timeout=3); print('LEAK')\nexcept OSError as e:\n  print('BLOCKED' if 'network lock' in str(e) else 'OTHER ' + str(e))`]);
  ok(lock.stdout.includes('BLOCKED'), 'speech-to-text process cannot reach the internet', lock.stdout + lock.stderr);
} catch (e) {
  ok(false, 'media test ran', e.stack || e.message);
} finally {
  await cleanup();
  done();
}
