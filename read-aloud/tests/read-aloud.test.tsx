import { expect, mock, test } from 'claude-code/testing'

import { isShortcut, parseCommand, parseShortcut, parseTune, readingKey, resolveEngine, speedLabel, stepSpeedBy } from '../hooks/engines'
import { blocksOf, inlineSegments, layoutRows } from '../hooks/layout'
import { findWord, plainLine, rateOf, respell, sentencesOf, splitSentences } from '../hooks/text'

test('splits at terminators followed by space, not inside numbers', async () => {
  expect(splitSentences('Versão 1.5 pronta. Funciona? Sim!')).toEqual([
    'Versão 1.5 pronta. ',
    'Funciona? ',
    'Sim!',
  ])
  expect(splitSentences('Sem ponto final')).toEqual(['Sem ponto final'])
})

test('strips inline markdown', async () => {
  expect(plainLine('## Use **o mod** com `claude` e [docs](https://x.y).')).toBe(
    'Use o mod com claude e docs.',
  )
})

const REPLY = [
  'Pronto. O mod **funciona** no build.',
  '',
  '- Rode o `plugin validate` agora.',
  '```ts',
  'const x = 1. // not read',
  '```',
  '| a | b |',
  '| - | - |',
  '',
  'Fim.',
].join('\n')

test('sentences are read in order with their spans; code and tables skipped', async () => {
  const s = sentencesOf(REPLY)
  expect(s.map(x => x.speak)).toEqual([
    'Pronto.',
    'O mod funciona no build.',
    'Rode o plugin validate agora.',
    'Fim.',
  ])
  expect(REPLY.slice(s[1]!.start, s[1]!.end)).toBe('O mod **funciona** no build.')
  expect(REPLY.slice(s[2]!.start, s[2]!.end)).toBe('Rode o `plugin validate` agora.')
})

test('a word is found whole, ignoring case', async () => {
  const [, second, third] = sentencesOf(REPLY)
  const span = findWord(REPLY, 'FUNCIONA', second!.start, second!.end)
  expect(REPLY.slice(span!.start, span!.end)).toBe('funciona')
  // "o" whole, not the "o" inside "Rode"
  const o = findWord(REPLY, 'o', third!.start, third!.end)
  expect(REPLY.slice(o!.start - 5, o!.end)).toBe('Rode o')
  expect(findWord(REPLY, 'validate', third!.start, third!.end)).not.toBeNull()
})

test('English terms are respelled for the voice, and mapped back', async () => {
  const dict = { deploy: 'diplói', 'pull request': 'pul ríquest', 'read-aloud': 'ríd alaud' }
  const r = respell('Faça o Deploy e abra o pull request do read-aloud.', dict)
  expect(r.text).toBe('Faça o diplói e abra o pul ríquest do ríd alaud.')
  expect(r.aliases['diplói']).toBe('Deploy')
  expect(r.aliases['pul']).toBe('pull')
  expect(r.aliases['ríquest']).toBe('request')
  expect(r.aliases['ríd']).toBe('read-aloud')
  // not inside another word
  expect(respell('redeploy', dict).text).toBe('redeploy')
})

test('blocks: blank runs collapse, fences and tables stay whole', async () => {
  const md = 'Um.\nDois.\n\n\n\n| a |\n| - |\nlazy row\n\n```\nx\n\ny\n```\nFim.'
  const kinds = blocksOf(md).map(b => (b === null ? 'blank' : b.lines.map(l => l.text).join('|')))
  expect(kinds).toEqual(['Um.|Dois.', 'blank', '| a ||| - ||lazy row', 'blank', '```|x||y|```', 'Fim.'])
  // the lazy row is part of the table, so it is not read
  expect(sentencesOf(md).map(s => s.speak)).toEqual(['Um.', 'Dois.', 'Fim.'])
})

test("the word's line is drawn by the mod; the rest of the reply stays markdown", async () => {
  const span = findWord(REPLY, 'funciona', 0, REPLY.length)!
  const rows = layoutRows(REPLY, span)
  expect(rows.map(r => r.kind)).toEqual(['line', 'blank', 'markdown', 'markdown', 'markdown', 'blank', 'markdown'])
  const line = rows[0]!
  if (line.kind !== 'line') throw new Error('expected line')
  expect(line.segs.map(s => s.text).join('')).toBe('Pronto. O mod funciona no build.')
  expect(line.segs.find(s => s.isWord)).toEqual({ text: 'funciona', bold: true, isWord: true })
  // no word: one markdown row per block
  expect(layoutRows(REPLY, null).map(r => r.kind)).toEqual(['markdown', 'blank', 'markdown', 'markdown', 'markdown', 'blank', 'markdown'])
})

test("engine spacing kept around the word's line", async () => {
  const md = '## Título\nTexto aqui.\n- item\n  - aninhado agora'
  const inHeading = layoutRows(md, findWord(md, 'Título', 0, md.length))
  expect(inHeading.map(r => r.kind)).toEqual(['line', 'blank', 'markdown'])
  const nested = layoutRows(md, findWord(md, 'agora', 0, md.length))
  const row = nested.at(-1)!
  expect(row.kind === 'line' && row.indent).toBe(2)
  expect(nested[0]).toEqual({ kind: 'markdown', text: '## Título\nTexto aqui.\n- item' })
})

test('links keep their target, bare URLs included', async () => {
  const line = 'Veja [o PR](https://github.com/x/y/pull/1) e https://example.com/a.'
  const segs = inlineSegments(line, 0, null)
  expect(segs).toEqual([
    { text: 'Veja ' },
    { text: 'o PR', href: 'https://github.com/x/y/pull/1' },
    { text: ' e ' },
    { text: 'https://example.com/a', href: 'https://example.com/a' },
    { text: '.' },
  ])
})

test('inline markdown in the highlighted line', async () => {
  const segs = inlineSegments('Rode `plugin validate` e [docs](https://x.y) em snake_case.', 0, { start: 6, end: 12 })
  expect(segs.map(s => s.text).join('')).toBe('Rode plugin validate e docs em snake_case.')
  expect(segs.find(s => s.isWord)).toEqual({ text: 'plugin', code: true, isWord: true })
  expect(segs.find(s => s.text === ' validate')?.code).toBe(true)
})

test('engines resolve to a command; stale voices fall back to the default', async () => {
  const edge = resolveEngine({ engine: 'edge', voice: 'pf_dora', command: '' })
  expect(edge).toMatchObject({ engine: 'edge', voice: 'pt-BR-ThalitaMultilingualNeural' })
  expect('command' in edge && edge.command).toContain('scripts/engines/edge.py')
  expect(resolveEngine({ engine: 'kokoro', voice: '', command: '' })).toMatchObject({ voice: 'pf_dora' })
  expect(resolveEngine({ engine: 'custom', voice: 'x', command: 'my-tts --serve' })).toEqual({
    engine: 'custom',
    voice: 'x',
    command: 'my-tts --serve',
  })
  expect('error' in resolveEngine({ engine: 'custom', voice: '', command: '' })).toBe(true)
  expect('error' in resolveEngine({ engine: 'nope', voice: '', command: '' })).toBe(true)
})

test('/read-aloud arguments', async () => {
  expect(parseCommand('')).toEqual({ kind: 'play' })
  expect(parseCommand('stop')).toEqual({ kind: 'stop' })
  expect(parseCommand('use kokoro')).toEqual({ kind: 'use', engine: 'kokoro', command: '' })
  expect(parseCommand('use custom ~/tts/.venv/bin/python ~/tts/x.py --gpu')).toEqual({
    kind: 'use',
    engine: 'custom',
    command: '~/tts/.venv/bin/python ~/tts/x.py --gpu',
  })
  expect(parseCommand('voice pm_alex')).toEqual({ kind: 'voice', voice: 'pm_alex' })
  expect(parseCommand('voice')).toEqual({ kind: 'voice', voice: '' })
})

test('speed, pitch and volume are checked as typed', async () => {
  expect(parseCommand('pitch -5Hz')).toEqual({ kind: 'tune', key: 'pitch', value: '-5Hz' })
  expect(parseTune('speed', '1,15')).toEqual({ value: '1.15' })
  expect(parseTune('speed', '1.2x')).toEqual({ value: '1.2' })
  expect('error' in parseTune('speed', '5')).toBe(true)
  expect(parseTune('pitch', '5')).toEqual({ value: '+5Hz' })
  expect(parseTune('pitch', '-10hz')).toEqual({ value: '-10Hz' })
  expect(parseTune('volume', '+20')).toEqual({ value: '+20%' })
  expect(parseTune('volume', 'reset')).toEqual({ value: '+0%' })
  expect('error' in parseTune('volume', 'loud')).toBe(true)
})

test('shortcuts', async () => {
  const altR = parseShortcut('alt+r')!
  expect(altR).toMatchObject({ key: 'r', meta: true, ctrl: false, label: 'alt+r' })
  expect(isShortcut(altR, { key: 'r', meta: true })).toBe(true)
  expect(isShortcut(altR, { key: 'r' })).toBe(false)
  expect(isShortcut(altR, { key: 'r', ctrl: true, meta: true })).toBe(false)
  expect(parseShortcut('Ctrl+Shift+L')).toMatchObject({ key: 'l', ctrl: true, shift: true, label: 'ctrl+shift+l' })
  expect(parseShortcut('option+r')?.meta).toBe(true)
  // a bare key would type into the prompt
  expect(parseShortcut('r')).toBeNull()
  expect(parseShortcut('hyper+r')).toBeNull()
})

test('speed steps 0.5 at a time, held within 0.5 and 2', async () => {
  expect([0.5, 1, 1.5, 2].map(v => stepSpeedBy(v, 1))).toEqual([1, 1.5, 2, 2])
  expect([0.5, 1, 1.5, 2].map(v => stepSpeedBy(v, -1))).toEqual([0.5, 0.5, 1, 1.5])
  // a speed set by hand goes to the step beside it
  expect(stepSpeedBy(1.15, 1)).toBe(1.5)
  expect(stepSpeedBy(1.15, -1)).toBe(1)
  expect(speedLabel(1.5)).toBe('1.5×')
})

test('the reading keys', async () => {
  expect(readingKey({ key: 'j', meta: true })).toBe('prev')
  expect(readingKey({ key: 'l', meta: true })).toBe('next')
  expect(readingKey({ key: 'i', meta: true })).toBe('faster')
  expect(readingKey({ key: 'd', meta: true })).toBe('slower')
  expect(readingKey({ key: 's', meta: true })).toBe('stop')
  // the arrows are the terminal's
  expect(readingKey({ key: 'left', meta: true })).toBeNull()
  expect(readingKey({ key: 'j' })).toBeNull()
  expect(readingKey({ key: 'j', meta: true, ctrl: true })).toBeNull()
})

test('speed becomes an Edge rate', async () => {
  expect(rateOf(1)).toBe('+0%')
  expect(rateOf(1.25)).toBe('+25%')
  expect(rateOf(0.9)).toBe('-10%')
})

const BAND = {
  plugin: 'read-aloud',
  surface: 'terminal',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

// A voice left from an older version (Kokoro's) falls back to the default.
const OLD = { options: { voice: 'pf_dora', speed: 1 } }

test('the band offers play once there is an answer', OLD, async ($, on) => {
  mock.store(on)
  on('command.run', () => ({ text: '' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'read-aloud' } }))
  on('turn.complete', () => ({ text: '' }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.complete({
    turnId: 't1',
    answer: 'Olá. Tudo certo.',
    durationMs: 1000,
    isAborted: false,
    reason: 'answer',
  })

  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /alt\+r read the last answer aloud/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /edge · pt-BR-ThalitaMultilingual/ })).toBeTruthy()
  await ui.unmount()

  // switching engine by command shows in the band
  await $.command.run({ command: 'read-aloud', args: 'use kokoro', origin: { kind: 'user' } } as never)
  const after = await $.ui.mount(BAND)
  expect(await after.find({ type: 'Text', text: /kokoro · pf_dora/ })).toBeTruthy()
  await after.unmount()
})

test('while reading, the spoken word is drawn on a background', async ($, on) => {
  const span = findWord(REPLY, 'funciona', 0, REPLY.length)!
  let drawn = ''
  // Beneath the plugin, the engine's own drawing of a message.
  on('ui.render', ($, e) => {
    if (e.component === 'AssistantMessage') drawn = e.props.text
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  on('state.get', (_, e) =>
    e.key === 'reading'
      ? { value: { value: { text: REPLY, total: 4, current: 1, word: span, isLoaded: true, isPaused: false, isWaiting: false }, version: 1 } }
      : e.key === 'engine'
        ? { value: { value: { name: 'edge', voice: 'pt-BR-ThalitaMultilingualNeural' }, version: 1 } }
        : { value: { value: REPLY, version: 1 } },
  )

  const msg = await $.ui.mount({
    plugin: 'read-aloud',
    surface: 'terminal',
    component: 'AssistantMessage',
    props: { text: REPLY, isFirstOfReply: true },
  })
  const word = (await msg.findAll({ type: 'Text' })).find(t => t.props.backgroundColor !== undefined)
  expect(word?.text).toBe('funciona')
  expect((await msg.findAll({ type: 'Markdown' })).length).toBe(4)
  expect(await msg.find({ type: 'Text', text: '●' })).toBeTruthy()
  expect(drawn).toBe('')
  await msg.unmount()

  const band = await $.ui.mount(BAND)
  expect(await band.find({ type: 'Text', text: /alt\+j\/l sentence · alt\+i\/d speed · alt\+s stop/ })).toBeTruthy()
  expect(await band.find({ type: 'Text', text: /reading 2\/4/ })).toBeTruthy()
  expect(await band.find({ type: 'Text', text: /“funciona”/ })).toBeTruthy()
  await band.unmount()

  // Another message is left to the engine.
  const other = await $.ui.mount({
    plugin: 'read-aloud',
    surface: 'terminal',
    component: 'AssistantMessage',
    props: { text: 'Outra resposta.', isFirstOfReply: true },
  })
  expect(drawn).toBe('Outra resposta.')
  await other.unmount()
})
