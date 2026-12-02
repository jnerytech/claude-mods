import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { HudCompact, HudStats } from '../types'
import { hudLines } from './format'

const EMPTY: HudStats = {
  turns: 0,
  toolCalls: 0,
  outputTokens: 0,
  lastTurnMs: null,
  lastTurnEndAt: null,
  turnStartedAt: null,
}

const stats = atom({ plugin: 'session-hud', key: 'stats' } as const, EMPTY)
const compact = atom({ plugin: 'session-hud', key: 'compact' } as const, null)
const now = atom({ plugin: 'session-hud', key: 'now' } as const, 0)

// Auto-compact state and threshold: read at session start and after each
// turn, never per redraw (the summary breakdown is a local estimate).
async function refreshCompact($: EngineInterface): Promise<void> {
  const usage = await $.session.usage({ breakdown: 'summary' })
  const b = usage.context.breakdown
  if (!b) return
  const value: HudCompact = {
    isEnabled: b.isAutoCompactEnabled,
    threshold: b.isAutoCompactEnabled ? (b.autoCompactThreshold ?? null) : null,
  }
  await update($, compact, () => value)
}

export const register: Register = on => {
  let tick: Timer | undefined

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    tick?.cancel()
    tick = $.clock.every(5000, async () => {
      const t = await $.clock.now()
      await update($, now, () => t)
    })
    await refreshCompact($)
    return result
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      const t = await $.clock.now()
      await update($, stats, s => ({ ...s, turnStartedAt: t }))
    }
    return next(e)
  })

  // Counts only; never gates. A failed count lets the call through.
  on('tool.call', async ($, e, next) => {
    await update($, stats, s => ({ ...s, toolCalls: s.toolCalls + 1 }))
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined) {
      const t = await $.clock.now()
      await update($, stats, s => ({
        ...s,
        turns: s.turns + 1,
        outputTokens: s.outputTokens + (e.usage?.output_tokens ?? 0),
        lastTurnMs: e.durationMs,
        lastTurnEndAt: t,
        turnStartedAt: null,
      }))
      await refreshCompact($)
    }
    return result
  })

  // Context or cost moved: redraw with fresh figures.
  on('session.measure', async ($, e, next) => {
    const t = await $.clock.now()
    await update($, now, () => t)
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)

    const [s, c] = [await read($, stats), await read($, compact)]
    await read($, now) // subscribe to the 5s tick
    const [usage, model, id, t] = await Promise.all([
      $.session.usage(),
      $.session.model(),
      $.session.id(),
      $.clock.now(),
    ])

    const lines = hudLines({
      model,
      columns: e.viewport?.columns ?? e.props.bodyColumns,
      tokens: usage.context.tokens,
      window: usage.context.window,
      costUsd: usage.cost?.usd,
      rateLimits: usage.rateLimits,
      compact: c,
      stats: s,
      now: t,
      startedAt: usage.startedAt,
      isWorking: e.props.isWorking,
      sessionId: id,
    })

    const { Box, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="column" borderStyle="round" borderColor="claude" paddingX={1}>
        {lines.map(line => (
          <Text wrap="truncate-end">
            {line.map(seg => (
              <Text color={seg.color} bold={seg.bold} dimColor={seg.dim}>
                {seg.text}
              </Text>
            ))}
          </Text>
        ))}
      </Box>
    )
  })
}
