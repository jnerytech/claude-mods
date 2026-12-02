# session-hud

A Claude Code mod that draws a two-line HUD above the prompt, in a rounded box:

```
╭──────────────────────────────────────────────────────────────────────────────────────────────╮
│ ✦ HUD claude-opus-5-5 │ ctx ███░░░░┃░░░░░░░░░░░░ 8% 84.1k/1.0M │ auto-compact ● on @245k · 160k left │ $1.23 est. │
│ ◌ idle 2m14s │ session 1h05m │ turns 3 · tools 12 · out 4.5k · last 30s │ 5h 23% · 7d 41% │ id a1b2c3d4 │
╰──────────────────────────────────────────────────────────────────────────────────────────────╯
```

**Line 1**
- model name
- context bar (20 cells, 10 under 100 columns), percentage and tokens used / window; a `┃` marks where auto-compact fires
- bar color: green under 50%, yellow to 80%, red above — measured against the auto-compact point
- auto-compact state: `● on @<threshold> · <left> left` (green, red under 20k left) or `○ off` (yellow), read from `$.session.usage({ breakdown: 'summary' })` at session start and after each turn
- session cost in USD, marked `est.` (a local estimate, not your bill)

**Line 2**
- `◌ idle 2m14s` since the last turn ended (yellow past 5 min) or `⚡ working Xs` during a turn, refreshed every second
- session duration; turns, tool calls, output tokens, last turn's duration
- 5h / 7d usage limits when the account reports them
- short session id

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install session-hud --marketplace jnerytech/claude-mods
```

Answer `y` to add the marketplace, then pick the **user** scope so it loads in every session.

From a shell:

```
claude plugin install session-hud --marketplace jnerytech/claude-mods
```

Optional, in `~/.claude/settings.json`:

```json
{ "autoCompactEnabled": true, "autoCompactWindow": 256000 }
```

## Develop

```
claude plugin validate session-hud
claude plugin test session-hud
```
