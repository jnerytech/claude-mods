import { atom, read, update } from 'claude-code'
import type {
  EngineInterface,
  HookStream,
  PluginOptions,
  ProcessSpawnChunk,
  ProcessSpawnResult,
  Register,
} from 'claude-code'

import type { Reading } from '../types'
import type { Sentence } from './text'
import type { Choice } from './engines'
import type { Tuning } from './engines'
import {
  DEFAULT_TUNING,
  HELP,
  PRESETS,
  isShortcut,
  readingKey,
  stepSpeedBy,
  parseCommand,
  parseShortcut,
  parseTune,
  resolveEngine,
  speedLabel,
} from './engines'
import { layoutRows } from './layout'
import { PRONUNCIATIONS } from './pronunciations'
import { findWord, rateOf, respell, sameText, sentencesOf } from './text'

const last = atom({ plugin: 'read-aloud', key: 'last' } as const, null)
const reading = atom({ plugin: 'read-aloud', key: 'reading' } as const, null)
const engineInUse = atom({ plugin: 'read-aloud', key: 'engine' } as const, null)
const speedNow = atom({ plugin: 'read-aloud', key: 'speed' } as const, 1)
const spin = atom({ plugin: 'read-aloud', key: 'spin' } as const, 0)

/** The band's spinner, turning while audio is generated. */
const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
let spinner: { cancel(): void } | null = null

/** Turns the spinner while `isWaiting`, stops it otherwise. */
function spinWhile($: EngineInterface, isWaiting: boolean): void {
  if (!isWaiting) {
    spinner?.cancel()
    spinner = null
  } else if (spinner === null) {
    spinner = $.clock.every(100, async () => {
      await update($, spin, n => (n + 1) % SPINNER.length)
    })
  }
}

type Speech = HookStream<ProcessSpawnChunk, ProcessSpawnResult>

/** The spoken word: white on a blue background. Inline code: the terminal's code blue. */
const WORD_INK = '#ffffff'
const WORD_BACKGROUND = '#2f6fbd'
const CODE_INK = '#afd7ff'

// The helper speaking now. Leaving its loop (`return()`) kills it, and it
// kills the Windows player with it.
let speech: Speech | null = null

/** What the person chose: the plugin's options under what `/read-aloud use|voice` stored. */
async function choiceOf($: EngineInterface, options: PluginOptions): Promise<Choice> {
  const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
  const configured = text(options.engine) || 'edge'
  const engine = text(await $.store.get('engine')) ?? configured
  const voice =
    text(await $.store.get(`voice:${engine}`)) ?? (engine === configured ? (text(options.voice) ?? '') : '')
  const command = text(await $.store.get('command')) ?? text(options.engineCommand) ?? ''
  return { engine, voice, command }
}

/** The tuning: what `/read-aloud speed|pitch|volume` stored over the plugin's options. */
async function tuningOf($: EngineInterface, options: PluginOptions): Promise<Tuning> {
  const text = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)
  const speed = Number(text(await $.store.get('speed')) ?? options.speed ?? DEFAULT_TUNING.speed)
  return {
    speed: Number.isFinite(speed) && speed > 0 ? speed : DEFAULT_TUNING.speed,
    pitch: text(await $.store.get('pitch')) ?? text(options.pitch) ?? DEFAULT_TUNING.pitch,
    volume: text(await $.store.get('volume')) ?? text(options.volume) ?? DEFAULT_TUNING.volume,
  }
}

/** Publishes the engine and voice in use for the band. */
async function showEngine($: EngineInterface, options: PluginOptions): Promise<void> {
  const resolved = resolveEngine(await choiceOf($, options))
  const value = 'error' in resolved ? null : { name: resolved.engine, voice: resolved.voice }
  await update($, engineInUse, () => value)
}

/** Ends the helper, if one speaks, and leaves the reading as it is. */
async function halt(): Promise<void> {
  const running = speech
  speech = null
  if (running) await running.return(undefined as never)
}

async function stopReading($: EngineInterface): Promise<void> {
  await halt()
  spinWhile($, false)
  await update($, reading, () => null)
}

/**
 * Reads `text` from sentence `from`. Pause, skip and a new speed all come here:
 * the helper plays a reading through, so a change ends it and starts another
 * at the sentence in question.
 */
async function startReading($: EngineInterface, text: string, options: PluginOptions, from = 0): Promise<void> {
  await halt()
  const sentences = sentencesOf(text)
  if (sentences.length === 0) {
    $.ui.toast('read-aloud: nothing to read in that answer')
    return
  }
  const spoken = sentences.map(s => respell(s.speak, PRONUNCIATIONS))
  const aliases: Record<string, string> = Object.assign({}, ...spoken.map(s => s.aliases))
  const resolved = resolveEngine(await choiceOf($, options))
  if ('error' in resolved) {
    $.ui.toast(`read-aloud: ${resolved.error}`)
    return
  }
  const env = await $.process.hookEnv()
  const root = env.CLAUDE_PLUGIN_ROOT ?? ''
  const tuning = await tuningOf($, options)
  const start = Math.max(0, Math.min(from, sentences.length - 1))
  const value: Reading = {
    text,
    total: sentences.length,
    current: start > 0 ? start : -1,
    word: null,
    isLoaded: false,
    isPaused: false,
    isWaiting: true,
  }
  spinWhile($, true)
  await update($, reading, () => value)

  // The orchestrator needs nothing but the standard library: the system python3.
  const child = $.process.spawn({
    argv: ['python3', '-I', `${root}/scripts/speak.py`],
    input: JSON.stringify({
      sentences: spoken.map(s => s.text),
      start,
      command: resolved.command,
      env: {
        READ_ALOUD_ROOT: root,
        READ_ALOUD_VOICE: resolved.voice,
        READ_ALOUD_SPEED: String(tuning.speed),
        READ_ALOUD_RATE: rateOf(tuning.speed),
        READ_ALOUD_PITCH: tuning.pitch,
        READ_ALOUD_VOLUME: tuning.volume,
      },
    }),
  })
  speech = child
  void follow($, child, text, sentences, aliases, start)
}

/** Stops the sound and keeps the place: the highlight stays on the word. */
async function pauseReading($: EngineInterface): Promise<void> {
  await halt()
  spinWhile($, false)
  await update($, reading, r => (r === null ? null : { ...r, isPaused: true, isLoaded: true, isWaiting: false }))
}

/** Goes on from the start of the sentence it paused in. */
async function resumeReading($: EngineInterface, options: PluginOptions): Promise<void> {
  const r = await read($, reading)
  if (r !== null) await startReading($, r.text, options, Math.max(0, r.current))
}

/** One sentence back or ahead; paused, it only moves the place. */
async function skip($: EngineInterface, options: PluginOptions, by: number): Promise<void> {
  const r = await read($, reading)
  if (r === null) return
  const to = Math.max(0, Math.min(Math.max(0, r.current) + by, r.total - 1))
  if (r.isPaused) await update($, reading, x => (x === null ? null : { ...x, current: to, word: null }))
  else await startReading($, r.text, options, to)
}

/** One speed step faster or slower, 0.5 to 2; a reading goes on at it from the sentence it is in. */
async function stepSpeed($: EngineInterface, options: PluginOptions, by: 1 | -1): Promise<void> {
  const before = (await tuningOf($, options)).speed
  const speed = stepSpeedBy(before, by)
  if (speed === before) return
  await $.store.set('speed', String(speed))
  await update($, speedNow, () => speed)
  const r = await read($, reading)
  if (r !== null && !r.isPaused) await startReading($, r.text, options, Math.max(0, r.current))
}

/** Moves the highlight as the helper reports each sentence and word; clears it at the end. */
async function follow(
  $: EngineInterface,
  child: Speech,
  text: string,
  sentences: Sentence[],
  aliases: Record<string, string>,
  from: number,
): Promise<void> {
  let buffer = ''
  let cursor = sentences[from]?.start ?? 0
  try {
    for await (const chunk of child) {
      if (chunk.stream !== 'stdout') continue
      buffer += chunk.text
      let nl = buffer.indexOf('\n')
      while (nl >= 0) {
        const line = buffer.slice(0, nl).trim()
        buffer = buffer.slice(nl + 1)
        nl = buffer.indexOf('\n')

        const say = line.match(/^SAY (\d+)$/)
        const wait = line.match(/^WAIT (\d+)$/)
        const word = line.match(/^WORD (\d+) (.+)$/)
        if (say) {
          const i = Number(say[1])
          cursor = sentences[i]?.start ?? cursor
          spinWhile($, false)
          await update($, reading, r => (r === null ? null : { ...r, current: i, word: null, isWaiting: false }))
        } else if (wait) {
          const i = Number(wait[1])
          spinWhile($, true)
          await update($, reading, r => (r === null ? null : { ...r, current: i, word: null, isWaiting: true }))
        } else if (word) {
          const s = sentences[Number(word[1])]
          if (s === undefined) continue
          const said = word[2]!
          const written = aliases[said.toLowerCase()] ?? said
          const span = findWord(text, written, Math.max(cursor, s.start), s.end)
          if (span === null) continue
          cursor = span.end
          await update($, reading, r => (r === null ? null : { ...r, word: span }))
        } else if (line === 'READY') {
          await update($, reading, r => (r === null ? null : { ...r, isLoaded: true }))
        } else if (line.startsWith('ERROR')) {
          $.ui.toast(`read-aloud: ${line.slice(6)}`)
        }
      }
    }
  } catch (err) {
    if (speech === child) $.ui.toast(`read-aloud could not start: ${String(err)}`)
  } finally {
    if (speech === child) {
      speech = null
      spinWhile($, false)
      await update($, reading, () => null)
    }
  }
}

export const register: Register = (on, options) => {
  const shortcut = parseShortcut(typeof options.shortcut === 'string' ? options.shortcut : 'alt+r')

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    // A reload ends the helper; a highlight left from before it is stale.
    await update($, reading, () => null)
    await showEngine($, options)
    const speed = (await tuningOf($, options)).speed
    await update($, speedNow, () => speed)
    await $.command.register({
      name: 'read-aloud',
      description: 'Read the last answer aloud · stop · use <engine> · voice <name> · status · help',
    })
    return result
  })

  on('command.run', { command: 'read-aloud' }, async ($, e) => {
    const action = parseCommand(e.args)
    switch (action.kind) {
      case 'stop':
        await stopReading($)
        return { text: 'Stopped reading.' }
      case 'help':
        return { text: HELP }
      case 'status': {
        const choice = await choiceOf($, options)
        const resolved = resolveEngine(choice)
        if ('error' in resolved) return { text: resolved.error }
        const about = PRESETS[resolved.engine]?.describe ?? 'your own engine'
        const t = await tuningOf($, options)
        return {
          text:
            `engine ${resolved.engine} (${about})\nvoice ${resolved.voice || '(engine default)'}\n` +
            `speed ${t.speed} · pitch ${t.pitch} · volume ${t.volume}\ncommand ${resolved.command}`,
        }
      }
      case 'tune': {
        const parsed = parseTune(action.key, action.value)
        if ('error' in parsed) return { text: parsed.error }
        await $.store.set(action.key, parsed.value)
        if (action.key === 'speed') await update($, speedNow, () => Number(parsed.value))
        return { text: `${action.key} ${parsed.value}. /read-aloud to hear it.` }
      }
      case 'use': {
        const resolved = resolveEngine({ engine: action.engine, voice: '', command: action.command })
        if ('error' in resolved) return { text: resolved.error }
        await $.store.set('engine', action.engine)
        if (action.engine === 'custom') await $.store.set('command', action.command)
        await showEngine($, options)
        return { text: `Engine: ${action.engine}. /read-aloud to hear it.` }
      }
      case 'voice': {
        const { engine } = await choiceOf($, options)
        if (action.voice === '') await $.store.delete(`voice:${engine}`)
        else await $.store.set(`voice:${engine}`, action.voice)
        await showEngine($, options)
        const shown = await read($, engineInUse)
        return { text: `Voice for ${engine}: ${shown?.voice ?? action.voice}.` }
      }
      case 'unknown':
        return { text: `Unknown: ${action.text}\n${HELP}` }
      case 'play': {
        const text = await read($, last)
        if (text === null) return { text: 'No answer to read yet.' }
        await startReading($, text, options)
        return { text: 'Reading the last answer aloud.' }
      }
    }
  })

  // The shortcut, from the prompt: plays the last answer, pauses, goes on.
  // A key hook answers within 50 ms, so the reading starts after it returns.
  on('ui.key', { component: 'Prompt' }, async ($, e, next) => {
    const r = await read($, reading)
    // While a reading is on, its keys are its; otherwise they go to the prompt.
    const key = r === null ? null : readingKey(e)
    if (key !== null) {
      if (key === 'prev') void skip($, options, -1)
      else if (key === 'next') void skip($, options, 1)
      else if (key === 'faster') void stepSpeed($, options, 1)
      else if (key === 'slower') void stepSpeed($, options, -1)
      else void stopReading($)
      return {}
    }
    if (shortcut === null || !isShortcut(shortcut, e)) return next(e)
    if (r !== null && r.isPaused) {
      void resumeReading($, options)
    } else if (r !== null) {
      void pauseReading($)
    } else {
      const text = await read($, last)
      if (text === null) $.ui.toast('read-aloud: no answer to read yet')
      else void startReading($, text, options)
    }
    return {}
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined && e.answer.trim() !== '') {
      await update($, last, () => e.answer)
    }
    return result
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const [r, text] = [await read($, reading), await read($, last)]
    if (e.props.hasSurvey || (r === null && text === null)) return next(e)

    const { Box, Text } = $.ui.resolve(e)
    const using = await read($, engineInUse)
    const voice = using === null ? '' : `${using.name} · ${using.voice.replace(/Neural$/, '') || 'default'}`
    const speed = speedLabel(await read($, speedNow))
    const play = shortcut === null ? '/read-aloud' : shortcut.label
    if (r !== null) {
      const where = r.current < 0 ? '' : ` ${r.current + 1}/${r.total}`
      const frame = SPINNER[(await read($, spin)) % SPINNER.length]
      const status = r.isPaused
        ? `❚❚ paused${where}`
        : r.isWaiting
          ? `${frame} ${r.isLoaded ? 'generating audio' : 'loading voice'}${where}`
          : `▶ reading${where}`
      return (
        <Box flexDirection="column">
          <Box>
            <Text color="claude">🔊 </Text>
            <Text color={r.isWaiting ? 'claude' : undefined} bold={!r.isWaiting}>
              {status}
            </Text>
            <Text dimColor>
              {r.word === null ? '' : ` · “${r.text.slice(r.word.start, r.word.end)}”`} · {speed} · {voice}
            </Text>
          </Box>
          <Text dimColor>
            {'   '}
            {play} {r.isPaused ? 'play' : 'pause'} · alt+j/l sentence · alt+i/d speed · alt+s stop
          </Text>
        </Box>
      )
    }
    return (
      <Box>
        <Text color="claude">🔊 </Text>
        <Text dimColor>
          {play} read the last answer aloud · {speed} · {voice}
        </Text>
      </Box>
    )
  })

  // While a reply is read, the mod draws it one row per source line: the line
  // holding the spoken word is drawn here, the word on a background; every
  // other line goes to the engine's Markdown. Each line is its own element, so
  // the highlight moving to the next line changes no row's height.
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const r = await read($, reading)
    if (r === null || !sameText(e.props.text, r.text)) return next(e)
    const shift = e.props.text.indexOf(r.text.trim()) - r.text.indexOf(r.text.trim())
    const span = r.word === null ? null : { start: r.word.start + shift, end: r.word.end + shift }

    const { Box, Link, Markdown, Text } = $.ui.resolve(e)
    return (
      // The engine draws a reply with a blank row above it.
      <Box flexDirection="row" marginTop={1}>
        <Box width={2} flexShrink={0}>
          <Text>{e.props.isFirstOfReply ? '●' : ' '}</Text>
        </Box>
        <Box flexDirection="column" flexGrow={1}>
          {layoutRows(e.props.text, span).map(row =>
            row.kind === 'blank' ? (
              <Text> </Text>
            ) : row.kind === 'markdown' ? (
              <Box paddingLeft={row.indent ?? 0}>
                <Markdown text={row.text} />
              </Box>
            ) : (
              <Box paddingLeft={row.indent}>
                <Text wrap="wrap" bold={row.isHeading}>
                  {row.prefix}
                  {row.segs.map(seg =>
                    seg.isWord ? (
                      <Text bold color={WORD_INK} backgroundColor={WORD_BACKGROUND}>
                        {seg.text}
                      </Text>
                    ) : seg.href !== undefined ? (
                      <Link href={seg.href}>
                        <Text bold={seg.bold} italic={seg.italic}>
                          {seg.text}
                        </Text>
                      </Link>
                    ) : (
                      <Text bold={seg.bold} italic={seg.italic} color={seg.code ? CODE_INK : undefined}>
                        {seg.text}
                      </Text>
                    ),
                  )}
                </Text>
              </Box>
            ),
          )}
        </Box>
      </Box>
    )
  })
}
