"""read-aloud engine: Microsoft Edge neural voices (edge-tts). Online.

Env: READ_ALOUD_VOICE (default pt-BR-ThalitaMultilingualNeural), READ_ALOUD_RATE ("+0%"),
READ_ALOUD_PITCH ("+0Hz"), READ_ALOUD_VOLUME ("+0%").
Protocol: scripts/engines/PROTOCOL.md. Requests run concurrently.
"""

import asyncio
import json
import os
import sys
import wave

import edge_tts
import miniaudio

VOICE = os.environ.get("READ_ALOUD_VOICE") or "pt-BR-ThalitaMultilingualNeural"
RATE = os.environ.get("READ_ALOUD_RATE") or "+0%"
PITCH = os.environ.get("READ_ALOUD_PITCH") or "+0Hz"
VOLUME = os.environ.get("READ_ALOUD_VOLUME") or "+0%"


def send(msg):
    sys.stdout.write(json.dumps(msg) + "\n")
    sys.stdout.flush()


async def synth(req):
    try:
        comm = edge_tts.Communicate(
            req["text"], VOICE, rate=RATE, pitch=PITCH, volume=VOLUME, boundary="WordBoundary"
        )
        audio, words = bytearray(), []
        async for chunk in comm.stream():
            if chunk["type"] == "audio":
                audio += chunk["data"]
            elif chunk["type"] == "WordBoundary":
                words.append([chunk["offset"] / 1e7, chunk["text"]])
        pcm = miniaudio.decode(bytes(audio), output_format=miniaudio.SampleFormat.SIGNED16)
        with wave.open(req["out"], "wb") as out:
            out.setnchannels(pcm.nchannels)
            out.setsampwidth(2)
            out.setframerate(pcm.sample_rate)
            out.writeframes(pcm.samples.tobytes())
        send({"id": req["id"], "out": req["out"], "words": words})
    except Exception as err:
        send({"id": req["id"], "error": str(err)})


async def main():
    send({"ready": True})
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader()
    await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin)
    tasks = set()
    async for line in reader:
        if line.strip():
            task = asyncio.create_task(synth(json.loads(line)))
            tasks.add(task)
            task.add_done_callback(tasks.discard)
    await asyncio.gather(*tasks)


asyncio.run(main())
