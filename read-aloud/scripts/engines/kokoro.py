"""read-aloud engine: Kokoro (kokoro-onnx), local. Reports no word timings (estimated).

Env: READ_ALOUD_VOICE (default pf_dora), READ_ALOUD_SPEED (1.0), READ_ALOUD_KOKORO_DIR
(default ~/.local/share/kokoro), READ_ALOUD_LANG (pt-br). Uses the GPU when
onnxruntime-gpu is installed in its environment.
Protocol: scripts/engines/PROTOCOL.md. Requests run one at a time.
"""

import json
import os
import sys

import soundfile as sf
from kokoro_onnx import Kokoro

DIR = os.environ.get("READ_ALOUD_KOKORO_DIR") or os.path.expanduser("~/.local/share/kokoro")
VOICE = os.environ.get("READ_ALOUD_VOICE") or "pf_dora"
SPEED = float(os.environ.get("READ_ALOUD_SPEED") or 1.0)
LANG = os.environ.get("READ_ALOUD_LANG") or "pt-br"


def send(msg):
    sys.stdout.write(json.dumps(msg) + "\n")
    sys.stdout.flush()


kokoro = Kokoro(os.path.join(DIR, "kokoro-v1.0.onnx"), os.path.join(DIR, "voices-v1.0.bin"))
send({"ready": True})
for line in sys.stdin:
    if not line.strip():
        continue
    req = json.loads(line)
    try:
        samples, rate = kokoro.create(req["text"], voice=VOICE, speed=SPEED, lang=LANG)
        sf.write(req["out"], samples, rate)
        send({"id": req["id"], "out": req["out"]})
    except Exception as err:
        send({"id": req["id"], "error": str(err)})
