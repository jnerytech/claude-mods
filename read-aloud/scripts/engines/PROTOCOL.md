# read-aloud engine protocol

An engine is any program that turns text into a WAV file. read-aloud starts it
once per reading with a shell command, and talks to it over stdin/stdout, one
JSON object per line. The orchestrator (`scripts/speak.py`) does everything
else: playback on Windows, the word highlight, stop.

1. Load the model, then write `{"ready": true}`.
2. For each request line read from stdin:
   `{"id": 0, "text": "Olá, mundo.", "out": "/tmp/read-aloud-x/0.wav"}`
   write a WAV (PCM) file at `out` and answer with one line:
   `{"id": 0, "out": "/tmp/read-aloud-x/0.wav", "words": [[0.05, "Olá"], [0.42, "mundo"]]}`
   - `words` is optional: each `[seconds from the start of the WAV, word]`.
     Without it, read-aloud spreads the words over the clip by their length.
   - on failure: `{"id": 0, "error": "why"}`; the sentence is skipped.
3. Exit when stdin closes. Up to 3 requests are sent ahead; answer them in any
   order (the `id` matches them back), one at a time or concurrently.

Write logs to stderr, never stdout. The last stderr line is shown if the
engine dies.

Environment the engine gets: `READ_ALOUD_VOICE` (the configured voice, empty
for the engine's default), `READ_ALOUD_SPEED` (1 = normal), `READ_ALOUD_RATE`
(the same as Edge's `+20%` form), `READ_ALOUD_PITCH` (`+0Hz`),
`READ_ALOUD_VOLUME` (`+0%`), `READ_ALOUD_ROOT` (the mod's folder).

Use one with `/read-aloud use custom <command>`, e.g.

    /read-aloud use custom ~/tts/.venv/bin/python ~/tts/my_engine.py
