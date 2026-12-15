"""Local speech-to-text for the document review (faster-whisper).

    python transcribe.py <audio-file> [--model large-v3-turbo]   -> JSON on stdout
    python transcribe.py --setup [--model large-v3-turbo]        -> download the model once

Privacy: except in --setup, this process is network-locked before anything is
imported — every socket connection that is not to this computer is refused,
and Hugging Face is forced offline — so audio never leaves the machine.
The model file itself is downloaded once with --setup (no company data is sent).
"""
import argparse
import json
import os
import socket
import subprocess
import sys

LOCAL = {"127.0.0.1", "::1", "localhost"}


def lock_network():
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    real_connect = socket.socket.connect

    def guarded(self, address):
        host = address[0] if isinstance(address, tuple) else address
        if isinstance(host, str) and self.family in (socket.AF_INET, socket.AF_INET6) and host not in LOCAL:
            raise OSError(f'network lock: connection to "{host}" refused (audio must stay on this machine)')
        return real_connect(self, address)

    socket.socket.connect = guarded


def read_audio(path):
    """Decode any audio/video file to 16 kHz mono float32 with ffmpeg (no PyAV)."""
    import numpy as np

    ffmpeg = os.environ.get("FFMPEG", "ffmpeg")
    raw = subprocess.run(
        [ffmpeg, "-nostdin", "-v", "error", "-i", path, "-vn", "-ac", "1", "-ar", "16000", "-f", "s16le", "-"],
        capture_output=True, check=True,
    ).stdout
    return np.frombuffer(raw, np.int16).astype(np.float32) / 32768.0


def transcribe(model_name, audio):
    """Try the GPU first, fall back to CPU (missing CUDA libraries, GPU memory full)."""
    from faster_whisper import WhisperModel

    wanted = os.environ.get("WHISPER_DEVICE", "auto")
    devices = [("cuda", "float16"), ("cpu", "int8")]
    if wanted in ("cuda", "cpu"):
        devices = [d for d in devices if d[0] == wanted]
    errors = []
    for device, compute in devices:
        try:
            model = WhisperModel(model_name, device=device, compute_type=compute, cpu_threads=os.cpu_count() or 4)
            segments, info = model.transcribe(audio, vad_filter=True, beam_size=5)
            return [s for s in segments], info, device
        except Exception as e:
            errors.append(f"{device}: {e}")
    raise RuntimeError("; ".join(errors))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("audio", nargs="?")
    ap.add_argument("--model", default=os.environ.get("WHISPER_MODEL", "large-v3-turbo"))
    ap.add_argument("--setup", action="store_true")
    args = ap.parse_args()

    if args.setup:
        from faster_whisper import download_model

        path = download_model(args.model)
        print(json.dumps({"ok": True, "model": args.model, "path": path}))
        return

    lock_network()
    if not args.audio:
        ap.error("audio file required")
    segments, info, device = transcribe(args.model, read_audio(args.audio))
    out = {
        "language": info.language,
        "duration": round(info.duration, 1),
        "device": device,
        "segments": [{"start": round(s.start, 1), "end": round(s.end, 1), "text": s.text.strip()} for s in segments],
    }
    sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        sys.stdout.reconfigure(encoding="utf-8")
        print(json.dumps({"error": str(e)}, ensure_ascii=False))
        sys.exit(1)
