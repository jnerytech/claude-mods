"""Read sentences aloud through a pluggable voice engine, playing through Windows (WSL).

Standard library only: the engine runs in its own process (and its own Python),
spoken to over the protocol in scripts/engines/PROTOCOL.md.

Reads JSON from stdin:
  {"sentences": [...], "start": <first sentence to play, default 0>,
   "command": "<shell command that starts the engine>",
   "env": {"READ_ALOUD_VOICE": "...", ...}}
Writes one line per event to stdout:
  LOADING            engine started, loading its model
  READY              engine ready
  WAIT <i>           sentence i is still being generated
  SAY <i>            sentence i starts playing
  WORD <i> <text>    word <text> of sentence i is being spoken now
  END                every sentence played
  ERROR <msg>        something failed
SIGTERM stops playback, the engine and the player at once.
"""

import asyncio
import json
import os
import re
import signal
import sys
import tempfile
import wave

AHEAD = 3
LOAD_TIMEOUT = 600
PLAYER = (
    "$p = New-Object System.Media.SoundPlayer;"
    "while (($l = [Console]::In.ReadLine()) -ne $null) {"
    " $p.SoundLocation = $l; $p.Load();"
    " [Console]::Out.WriteLine('start'); [Console]::Out.Flush();"
    " $p.PlaySync();"
    " [Console]::Out.WriteLine('done'); [Console]::Out.Flush() }"
)

children = []


def emit(line):
    sys.stdout.write(line + "\n")
    sys.stdout.flush()


def stop(*_):
    for proc in children:
        if proc.returncode is None:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                proc.kill()
    os._exit(0)


def estimate_words(text, seconds):
    """Word timings for an engine that reports none: spread by length, pauses at punctuation."""
    words = re.findall(r"[\w'’-]+[^\w\s]*", text)
    if not words:
        return []
    weights = [len(w) + 1 + (4 if re.search(r"[,.;:!?…]$", w) else 0) for w in words]
    total = sum(weights)
    out, at = [], 0.0
    for w, weight in zip(words, weights):
        out.append((at, re.sub(r"[^\w'’-]+$", "", w)))
        at += seconds * weight / total
    return out


def wav_seconds(path):
    with wave.open(path, "rb") as w:
        return w.getnframes() / float(w.getframerate())


async def to_windows(path):
    proc = await asyncio.create_subprocess_exec("wslpath", "-w", path, stdout=asyncio.subprocess.PIPE)
    out, _ = await proc.communicate()
    return out.decode().strip()


class Engine:
    """The engine process: requests by id, answers matched back to them."""

    def __init__(self, proc):
        self.proc = proc
        self.pending = {}
        self.ready = asyncio.get_running_loop().create_future()
        self.stderr_tail = []

    async def pump(self):
        async for raw in self.proc.stdout:
            try:
                msg = json.loads(raw)
            except ValueError:
                continue
            if msg.get("ready") and not self.ready.done():
                self.ready.set_result(True)
            elif "id" in msg and msg["id"] in self.pending:
                self.pending.pop(msg["id"]).set_result(msg)
        reason = self.stderr_tail[-1] if self.stderr_tail else "engine exited"
        err = RuntimeError(reason)
        if not self.ready.done():
            self.ready.set_exception(err)
        for fut in self.pending.values():
            if not fut.done():
                fut.set_exception(err)

    async def drain_stderr(self):
        async for raw in self.proc.stderr:
            line = raw.decode(errors="replace").strip()
            if line:
                self.stderr_tail = (self.stderr_tail + [line])[-20:]
                sys.stderr.write(line + "\n")

    async def request(self, i, text, out):
        fut = asyncio.get_running_loop().create_future()
        self.pending[i] = fut
        self.proc.stdin.write((json.dumps({"id": i, "text": text, "out": out}) + "\n").encode())
        await self.proc.stdin.drain()
        return fut


async def main():
    loop = asyncio.get_running_loop()
    loop.add_signal_handler(signal.SIGTERM, stop)
    loop.add_signal_handler(signal.SIGINT, stop)

    req = json.loads(sys.stdin.read())
    sentences = req["sentences"]
    first = max(0, min(int(req.get("start", 0)), len(sentences)))
    tmp = tempfile.mkdtemp(prefix="read-aloud-")

    engine_proc = await asyncio.create_subprocess_shell(
        req["command"],
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        env={**os.environ, **req.get("env", {})}, start_new_session=True,
    )
    children.append(engine_proc)
    engine = Engine(engine_proc)
    asyncio.create_task(engine.pump())
    asyncio.create_task(engine.drain_stderr())
    emit("LOADING")

    player = await asyncio.create_subprocess_exec(
        "powershell.exe", "-NoProfile", "-NonInteractive", "-Command", PLAYER,
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, start_new_session=True,
    )
    children.append(player)

    try:
        await asyncio.wait_for(engine.ready, LOAD_TIMEOUT)
    except Exception as err:
        emit(f"ERROR engine did not start: {err}")
        stop()
    emit("READY")

    answers = {}

    async def ask(i):
        if i < len(sentences) and i not in answers:
            answers[i] = await engine.request(i, sentences[i], os.path.join(tmp, f"{i}.wav"))

    for i in range(first, first + AHEAD):
        await ask(i)

    for i in range(first, len(sentences)):
        await ask(i + AHEAD)
        if not answers[i].done():
            emit(f"WAIT {i}")
        try:
            msg = await answers.pop(i)
        except Exception as err:
            emit(f"ERROR {err}")
            break
        if "error" in msg:
            emit(f"ERROR sentence {i}: {msg['error']}")
            continue
        path = msg.get("out") or os.path.join(tmp, f"{i}.wav")
        words = msg.get("words") or estimate_words(sentences[i], wav_seconds(path))

        player.stdin.write((await to_windows(path) + "\n").encode())
        await player.stdin.drain()
        if (await player.stdout.readline()).strip() != b"start":
            emit("ERROR player exited")
            break
        start = loop.time()
        emit(f"SAY {i}")

        async def mark():
            for at, word in words:
                delay = start + at - loop.time()
                if delay > 0:
                    await asyncio.sleep(delay)
                emit(f"WORD {i} {word}")

        marker = asyncio.create_task(mark())
        line = await player.stdout.readline()
        marker.cancel()
        try:
            os.remove(path)
        except OSError:
            pass
        if line.strip() != b"done":
            emit("ERROR player exited")
            break

    emit("END")
    stop()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception as err:
        emit(f"ERROR {err}")
        stop()
