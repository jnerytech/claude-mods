// Which voice engine reads, and the shell command that starts it. Pure, so
// tests call it directly. An engine speaks scripts/engines/PROTOCOL.md.

export type EngineName = string

/** A built-in engine: its adapter in scripts/engines/, the Python it runs on, its default voice. */
type Preset = { script: string; python: string; voice: string; describe: string }

export const PRESETS: Readonly<Record<string, Preset>> = {
  edge: {
    script: 'edge.py',
    python: '${READ_ALOUD_EDGE_PYTHON:-$HOME/.local/share/read-aloud/.venv/bin/python}',
    voice: 'pt-BR-ThalitaMultilingualNeural',
    describe: 'Microsoft Edge neural voices, online, word timings from the service',
  },
  kokoro: {
    script: 'kokoro.py',
    python: '${READ_ALOUD_KOKORO_PYTHON:-$HOME/.local/share/kokoro/.venv/bin/python}',
    voice: 'pf_dora',
    describe: 'Kokoro, local, word timings estimated',
  },
}

/** What the person chose: the plugin's options under what `/read-aloud use|voice` stored. */
export type Choice = {
  engine: EngineName
  /** Empty: the engine's default voice. */
  voice: string
  /** The custom engine's command; empty for a built-in one. */
  command: string
}

export type Resolved = { engine: EngineName; voice: string; command: string } | { error: string }

const EDGE_VOICE = /^[a-z]{2,3}-[A-Z]{2,}-\w+Neural$/

/** The engine to run, its voice, and the shell command that starts it. */
export function resolveEngine(choice: Choice): Resolved {
  const preset = PRESETS[choice.engine]
  if (preset) {
    let voice = choice.voice || preset.voice
    // A voice left from another engine (Kokoro's pf_dora under Edge) reads as the default.
    if (choice.engine === 'edge' && !EDGE_VOICE.test(voice)) voice = preset.voice
    if (choice.engine === 'kokoro' && EDGE_VOICE.test(voice)) voice = preset.voice
    return {
      engine: choice.engine,
      voice,
      command: `exec "${preset.python}" -I "$READ_ALOUD_ROOT/scripts/engines/${preset.script}"`,
    }
  }
  if (choice.engine === 'custom') {
    if (choice.command.trim() === '') {
      return { error: 'no command for the custom engine: /read-aloud use custom <command>' }
    }
    return { engine: 'custom', voice: choice.voice, command: choice.command }
  }
  return { error: `unknown engine "${choice.engine}": use ${[...Object.keys(PRESETS), 'custom'].join(', ')}` }
}

/** What `/read-aloud <args>` asks for. */
export type Action =
  | { kind: 'play' }
  | { kind: 'stop' }
  | { kind: 'status' }
  | { kind: 'help' }
  | { kind: 'use'; engine: EngineName; command: string }
  | { kind: 'voice'; voice: string }
  | { kind: 'tune'; key: TuneKey; value: string }
  | { kind: 'unknown'; text: string }

export function parseCommand(args: string): Action {
  const text = args.trim()
  if (text === '' || text === 'play') return { kind: 'play' }
  const [head, ...rest] = text.split(/\s+/)
  const tail = text.slice(head!.length).trim()
  switch (head) {
    case 'stop':
      return { kind: 'stop' }
    case 'status':
      return { kind: 'status' }
    case 'help':
      return { kind: 'help' }
    case 'voice':
      return { kind: 'voice', voice: tail }
    case 'speed':
    case 'pitch':
    case 'volume':
      return { kind: 'tune', key: head, value: tail }
    case 'use': {
      const engine = rest[0] ?? ''
      return { kind: 'use', engine, command: tail.slice(engine.length).trim() }
    }
    default:
      return { kind: 'unknown', text }
  }
}

/** How the voice is tuned. Edge reads all three; another engine reads what it can. */
export type TuneKey = 'speed' | 'pitch' | 'volume'
export type Tuning = { speed: number; pitch: string; volume: string }

export const DEFAULT_TUNING: Tuning = { speed: 1, pitch: '+0Hz', volume: '+0%' }

/**
 * Checks a tuning value as typed: speed 0.5–2 (1 = normal), pitch `+5Hz` /
 * `-10Hz`, volume `+20%` / `-10%`. Empty or `reset` gives back the default.
 */
export function parseTune(key: TuneKey, value: string): { value: string } | { error: string } {
  const v = value.trim()
  if (v === '' || v === 'reset') return { value: String(DEFAULT_TUNING[key]) }
  if (key === 'speed') {
    const n = Number(v.replace(',', '.').replace(/x$/, ''))
    return Number.isFinite(n) && n >= 0.5 && n <= 2
      ? { value: String(n) }
      : { error: 'speed is a number from 0.5 to 2 (1 = normal), e.g. 1.15' }
  }
  if (key === 'pitch') {
    const m = v.match(/^([+-]?)(\d+)\s*(hz)?$/i)
    return m ? { value: `${m[1] || '+'}${m[2]}Hz` } : { error: 'pitch is like +5Hz or -10Hz' }
  }
  const m = v.match(/^([+-]?)(\d+)\s*%?$/)
  return m ? { value: `${m[1] || '+'}${m[2]}%` } : { error: 'volume is like +20% or -10%' }
}

export const HELP = [
  '/read-aloud                     read the last answer',
  '/read-aloud stop                stop reading',
  '/read-aloud use edge|kokoro     switch to a built-in engine',
  '/read-aloud use custom <cmd>    use your own engine (scripts/engines/PROTOCOL.md)',
  '/read-aloud voice <name>        set the voice of the current engine (empty: its default)',
  '/read-aloud speed <0.5–2>        e.g. 1.15 (empty or reset: normal)',
  '/read-aloud pitch <±NHz>         e.g. -5Hz, lower; +5Hz, higher',
  '/read-aloud volume <±N%>         e.g. +20%',
  '/read-aloud status              show the engine, voice, tuning and command',
].join('\n')

/** A key with its modifiers, as `ui.key` reports it. */
export type Shortcut = { key: string; ctrl: boolean; meta: boolean; shift: boolean; label: string }

/**
 * Reads a shortcut as typed in the config: `alt+r`, `ctrl+shift+l`, `meta+r`.
 * `alt`, `option` and `meta` are the same modifier in a terminal. Null when it
 * names no key, or no modifier (a bare letter would type into the prompt).
 */
export function parseShortcut(text: string): Shortcut | null {
  const parts = text.toLowerCase().split('+').map(p => p.trim()).filter(Boolean)
  const key = parts.pop()
  if (key === undefined) return null
  const mods = new Set(parts.map(p => (p === 'alt' || p === 'option' ? 'meta' : p === 'control' ? 'ctrl' : p)))
  if ([...mods].some(m => m !== 'ctrl' && m !== 'meta' && m !== 'shift')) return null
  if (!mods.has('ctrl') && !mods.has('meta')) return null
  const label = [mods.has('ctrl') && 'ctrl', mods.has('meta') && 'alt', mods.has('shift') && 'shift', key]
    .filter(Boolean)
    .join('+')
  return { key, ctrl: mods.has('ctrl'), meta: mods.has('meta'), shift: mods.has('shift'), label }
}

/** Whether a key event is the shortcut. */
export function isShortcut(
  s: Shortcut,
  e: { key: string; ctrl?: true; meta?: true; shift?: true },
): boolean {
  return (
    e.key.toLowerCase() === s.key &&
    !!e.ctrl === s.ctrl &&
    !!e.meta === s.meta &&
    (!!e.shift === s.shift || e.key !== e.key.toLowerCase())
  )
}

/** The speeds the band's button steps through, 0.5 at a time. */
export const SPEED_STEPS = [0.5, 1, 1.5, 2] as const

/** One step faster (`by` 1) or slower (-1) from `speed`, held within 0.5 and 2. */
export function stepSpeedBy(speed: number, by: 1 | -1): number {
  const up = SPEED_STEPS.find(s => s > speed + 1e-9) ?? SPEED_STEPS.at(-1)!
  const down = [...SPEED_STEPS].reverse().find(s => s < speed - 1e-9) ?? SPEED_STEPS[0]
  return by === 1 ? up : down
}

/** What a key at the prompt does while a reading is on (playing or paused). */
export type ReadingKey = 'prev' | 'next' | 'faster' | 'slower' | 'stop'

/**
 * alt+j and alt+l move a sentence (as j and l seek a video), alt+i and alt+d
 * increase and decrease the speed, alt+s stops; anything else is not ours.
 * Letters only: terminals keep alt+arrows, and alt with punctuation never
 * reaches a key hook.
 */
export function readingKey(e: { key: string; ctrl?: true; meta?: true; shift?: true }): ReadingKey | null {
  if (!e.meta || e.ctrl || e.shift) return null
  switch (e.key) {
    case 'j':
      return 'prev'
    case 'l':
      return 'next'
    case 'i':
      return 'faster'
    case 'd':
      return 'slower'
    case 's':
      return 'stop'
    default:
      return null
  }
}

/** A speed as the band shows it: 1×, 1.5×. */
export const speedLabel = (speed: number) => `${String(Math.round(speed * 100) / 100)}×`
