"""Optional loopback-only speech provider probe. Requires a local Whisper model and macOS say.
   This fixture accepts synthetic test audio, never downloads weights and is not a production server."""
import argparse
import io
import json
import os
import subprocess
import tempfile
import wave
from email.parser import BytesParser
from email.policy import default
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("--model", required=True, type=Path)
parser.add_argument("--port-file", required=True, type=Path)
args = parser.parse_args()
assert args.model.is_dir() and (args.model / "model.bin").is_file()
os.environ["HF_HUB_OFFLINE"] = "1"
from faster_whisper import WhisperModel
import numpy as np

model = WhisperModel(str(args.model.resolve()), device="cpu", compute_type="int8", cpu_threads=3, local_files_only=True)

class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        if self.headers.get("Authorization") != "Bearer synthetic-only":
            return self.send_error(403)
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > 4_100_000:
            return self.send_error(413)
        payload = self.rfile.read(n)
        if self.path == "/v1/audio/transcriptions":
            msg = BytesParser(policy=default).parsebytes(b"Content-Type: " + self.headers["Content-Type"].encode("ascii") + b"\r\n\r\n" + payload)
            audio = next(p.get_payload(decode=True) for p in msg.iter_parts() if p.get_param("name", header="Content-Disposition") == "file")
            # The application already supplies canonical 16 kHz mono PCM WAV.
            # Feed samples directly; this local environment's PyAV has a different
            # av.open signature from the cached faster-whisper version.
            with wave.open(io.BytesIO(audio)) as wav:
                assert wav.getnchannels() == 1 and wav.getframerate() == 16000 and wav.getsampwidth() == 2
                samples = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32) / 32768
            chunks, _ = model.transcribe(samples, language="zh", beam_size=1, initial_prompt="请使用简体中文。")
            result = "".join(s.text for s in chunks).strip()
            body, mime = json.dumps({"text": result}, ensure_ascii=False).encode(), "application/json"
        elif self.path == "/v1/audio/speech":
            text = json.loads(payload)["input"]
            assert isinstance(text, str) and 0 < len(text) <= 100
            with tempfile.TemporaryDirectory() as tmp:
                voice = Path(tmp) / "reply.aiff"
                subprocess.run(["say", "-v", "Tingting", "-o", str(voice), "--", text], check=True, timeout=30)
                body = subprocess.check_output(["ffmpeg", "-nostdin", "-v", "error", "-i", str(voice), "-ar", "16000", "-ac", "1", "-f", "wav", "pipe:1"], timeout=30)
                mime = "audio/wav"
        else:
            return self.send_error(404)
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

server = HTTPServer(("127.0.0.1", 0), Handler)
args.port_file.write_text(str(server.server_port))
server.serve_forever()
