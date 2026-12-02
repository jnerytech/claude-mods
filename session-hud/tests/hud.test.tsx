import { expect, test } from 'claude-code/testing'

import {
  contextBar,
  fmtDuration,
  fmtK,
  fmtTokens,
  fmtUsd,
  hudLines,
  tone,
} from '../hooks/format'
import type { HudInput } from '../hooks/format'

const text = (segs: { text: string }[]) => segs.map(s => s.text).join('')

test('formatters', async () => {
  expect(fmtTokens(84_123)).toBe('84.1k')
  expect(fmtTokens(200_000)).toBe('200.0k')
  expect(fmtTokens(1_000_000)).toBe('1.0M')
  expect(fmtTokens(512)).toBe('512')
  expect(fmtK(245_760)).toBe('245k')
  expect(fmtDuration(42_000)).toBe('42s')
  expect(fmtDuration(5 * 60_000 + 5_000)).toBe('5m05s')
  expect(fmtDuration(65 * 60_000)).toBe('1h05m')
  expect(fmtUsd(0.4234)).toBe('$0.42 est.')
  expect(tone(0.49)).toBe('success')
  expect(tone(0.8)).toBe('warning')
  expect(tone(0.81)).toBe('error')
})

test('context bar: 20 cells with the auto-compact marker', async () => {
  const bar = contextBar(100_000, 200_000, 20, 150_000, 'warning')
  expect(text(bar)).toBe('██████████░░░░░┃░░░░')
  expect(text(bar).length).toBe(20)
  expect(text(contextBar(0, 200_000, 10, null, 'success'))).toBe('░░░░░░░░░░')
})

const BASE: HudInput = {
  model: 'claude-opus-5-5',
  columns: 120,
  tokens: 84_100,
  window: 1_000_000,
  costUsd: 1.234,
  rateLimits: [
    { kind: 'five_hour', percentUsed: 23 },
    { kind: 'seven_day', percentUsed: 85 },
  ],
  compact: { isEnabled: true, threshold: 245_000 },
  stats: {
    turns: 3,
    toolCalls: 12,
    outputTokens: 4_500,
    lastTurnMs: 30_000,
    lastTurnEndAt: 0,
    turnStartedAt: null,
  },
  now: 6 * 60_000,
  startedAt: 0,
  isWorking: false,
  sessionId: 'a1b2c3d4-0000-4000-8000-000000000000',
}

test('HUD lines: auto-compact on, idle past 5 min', async () => {
  const [l1, l2] = hudLines(BASE)
  expect(text(l1)).toContain('✦ HUD claude-opus-5-5')
  expect(text(l1)).toContain('84.1k/1.0M')
  expect(text(l1)).toContain('auto-compact ● on @245k · 160k left')
  expect(text(l1)).toContain('$1.23 est.')
  expect(text(l1)).toContain('┃')
  const idle = l2.find(s => s.text.startsWith('◌ idle'))
  expect(idle?.text).toBe('◌ idle 6m00s')
  expect(idle?.color).toBe('warning')
  expect(text(l2)).toContain('turns 3 · tools 12 · out 4.5k · last 30s')
  expect(l2.find(s => s.text === '7d 85%')?.color).toBe('error')
  expect(text(l2)).toContain('id a1b2c3d4')
})

test('HUD lines: auto-compact off, working, narrow terminal', async () => {
  const [l1, l2] = hudLines({
    ...BASE,
    columns: 80,
    compact: { isEnabled: false, threshold: null },
    isWorking: true,
    stats: { ...BASE.stats, turnStartedAt: BASE.now - 12_000 },
  })
  const off = l1.find(s => s.text === 'auto-compact ○ off')
  expect(off?.color).toBe('warning')
  expect(text(l1)).not.toContain('┃')
  const bar = l1.filter(s => /^[█░]+$/.test(s.text)).map(s => s.text).join('')
  expect(bar.length).toBe(10)
  expect(text(l2)).toContain('⚡ working 12s')
})

test('headroom under 20k turns red', async () => {
  const [l1] = hudLines({ ...BASE, tokens: 230_000 })
  expect(l1.find(s => s.text.startsWith('auto-compact'))?.color).toBe('error')
})

test('the band renders in a rounded box after a turn', async ($, on) => {
  let clock = 1_000
  on('clock.now', () => ({ value: clock }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.id', () => ({ value: 'abcdef1234567890' }))
  on('session.usage', (_, e) => ({
    value: {
      startedAt: 0,
      context: {
        tokens: 50_000,
        window: 200_000,
        percent: 25,
        ...(e.breakdown
          ? {
              breakdown: {
                isAutoCompactEnabled: true,
                autoCompactThreshold: 167_000,
              } as never,
            }
          : {}),
      },
      rateLimits: [{ kind: 'five_hour', percentUsed: 10 }],
      cost: { usd: 0.5 },
    },
  }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('tool.call', () => ({ result: {} }))
  on('turn.complete', () => ({ text: '' }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ turnId: 't1' } as never)
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  clock = 61_000
  await $.turn.complete({
    turnId: 't1',
    answer: 'ok',
    durationMs: 60_000,
    isAborted: false,
    reason: 'answer',
    usage: {
      input_tokens: 10,
      output_tokens: 1_200,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
      model: 'claude-opus-5-5',
    },
  })

  const ui = await $.ui.mount({
    plugin: 'session-hud',
    surface: 'terminal',
    component: 'AbovePrompt',
    viewport: { columns: 120, rows: 40 },
    props: {
      hasSurvey: false,
      isCollapsed: false,
      isWorking: false,
      maxRows: 10,
      bodyColumns: 115,
      scroll: { offset: 0, bodyRows: 10 },
      view: {},
    },
  })

  const box = await ui.find({ type: 'Box' })
  expect(box?.props.borderStyle).toBe('round')
  expect(box?.props.borderColor).toBe('claude')
  expect((await ui.find({ type: 'Text', text: /auto-compact ● on @167k · 117k left/ }))).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /turns 1 · tools 1 · out 1\.2k · last 1m00s/ }))).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /id abcdef12/ }))).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /\$0\.50 est\./ }))).toBeTruthy()
  await ui.unmount()
})
