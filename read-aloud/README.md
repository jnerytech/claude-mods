# read-aloud

A Claude Code mod that reads Claude's last answer aloud, Portuguese and English mixed, and highlights each word as it is spoken.

```
🔊 [ ▶ play ] read the last answer aloud · edge · pt-BR-ThalitaMultilingual
🔊 [ ■ stop ] reading 3/12 · “deploy” · edge · pt-BR-ThalitaMultilingual
```

- **▶ play / ■ stop** in a row above the prompt (click it, or focus the band with ctrl+x tab and press `p` / `s`)
- `/read-aloud` reads the last answer, `/read-aloud stop` stops
- the word being spoken is highlighted on a blue background inside the message itself; while reading, the message is drawn one row per source line, so the highlight moving from line to line never shifts the layout (code blocks and tables are skipped)
- English terms the pt-BR voice would read as Portuguese (deploy, pull request, Speechify, …) are respelled for the voice only, from the dictionary in `hooks/pronunciations.ts`; add your own terms there and run `/reload-plugins`
- sentences are synthesized a few ahead, in parallel, so there are no gaps after the first one

## Voice engines

The voice is pluggable. `scripts/speak.py` (standard library only) plays the audio on Windows, keeps the highlight in step and handles stop; the speech itself comes from an **engine**, a separate process in its own Python that speaks the small JSON-lines protocol in [`scripts/engines/PROTOCOL.md`](scripts/engines/PROTOCOL.md).

| Engine | What it is | Word timings |
| --- | --- | --- |
| `edge` (default) | Microsoft Edge neural voices via [edge-tts](https://github.com/rany2/edge-tts), online: **the answer's text is sent to Microsoft**. Default voice `pt-BR-ThalitaMultilingualNeural` reads pt-BR and English together | from the service |
| `kokoro` | [Kokoro](https://github.com/thewh1teagle/kokoro-onnx), local. Default voice `pf_dora` | estimated |
| `custom` | your own engine: any command that speaks the protocol (a GPU model, a local server) | yours, or estimated |

```
/read-aloud use edge|kokoro          switch engine (kept across sessions)
/read-aloud use custom <command>     e.g. ~/tts/.venv/bin/python ~/tts/my_engine.py
/read-aloud voice <name>             voice of the current engine; empty resets it
/read-aloud status                   engine, voice and command in use
```

The same can be set in the plugin's config (`engine`, `voice`, `engineCommand`, `speed`). English terms the pt-BR voices would read as Portuguese are respelled before they reach any engine, from `hooks/pronunciations.ts`.

Audio is played through Windows from WSL with `powershell.exe` (`System.Media.SoundPlayer`), since WSL without WSLg has no audio output.

## Setup (WSL, no sudo)

Edge:

```sh
D=~/.local/share/read-aloud; mkdir -p $D && cd $D
uv venv .venv --python 3.12
uv pip install --python .venv/bin/python edge-tts miniaudio
```

Kokoro:

```sh
K=~/.local/share/kokoro; mkdir -p $K && cd $K
uv venv .venv --python 3.12
uv pip install --python .venv/bin/python kokoro-onnx soundfile
R=https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0
curl -LO $R/kokoro-v1.0.onnx && curl -LO $R/voices-v1.0.bin
```

`READ_ALOUD_EDGE_PYTHON` and `READ_ALOUD_KOKORO_PYTHON` override where each engine's Python is.

## Install

```
/plugin install read-aloud --marketplace jnerytech/claude-mods
```
