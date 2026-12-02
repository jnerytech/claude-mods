// Pure formatting for the session HUD: no `$`, so tests can call it directly.

import type { HudCompact, HudStats } from '../types'

export type Tone = 'success' | 'warning' | 'error'

/** One run of text in a HUD line. */
export type Segment = {
  text: string
  color?: string
  bold?: boolean
  dim?: boolean
}

export type RateLimit = { kind: string; percentUsed: number }

export type HudInput = {
  model: string
  /** Terminal width in columns; under 100 the bar shrinks to 10 cells. */
  columns: number
  /** Input tokens in the live window; undefined before the first response. */
  tokens?: number
  window: number
  costUsd?: number
  rateLimits: readonly RateLimit[]
  compact: HudCompact | null
  stats: HudStats
  now: number
  startedAt: number
  isWorking: boolean
  sessionId: string
}

export const IDLE_WARN_MS = 5 * 60_000
export const LOW_HEADROOM = 20_000

/** 84123 → "84.1k", 1_000_000 → "1.0M". */
export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(Math.round(n))
}

/** 245_760 → "245k": whole thousands, for thresholds and headroom. */
export function fmtK(n: number): string {
  return n >= 1_000 ? `${Math.floor(n / 1_000)}k` : String(Math.max(0, Math.round(n)))
}

/** 42_000 → "42s", 305_000 → "5m05s", 3_900_000 → "1h05m". */
export function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m${String(s % 60).padStart(2, '0')}s`
  const h = Math.floor(m / 60)
  return `${h}h${String(m % 60).padStart(2, '0')}m`
}

export function fmtUsd(usd: number): string {
  return `$${usd < 10 ? usd.toFixed(2) : usd.toFixed(1)} est.`
}

/** Green under 50%, yellow up to 80%, red above. */
export function tone(ratio: number): Tone {
  if (ratio < 0.5) return 'success'
  if (ratio <= 0.8) return 'warning'
  return 'error'
}

/**
 * The context bar as segments: filled █, empty ░, and a ┃ at the cell where
 * auto-compact fires (when it is on and inside the window).
 */
export function contextBar(
  tokens: number,
  window: number,
  cells: number,
  threshold: number | null,
  color: Tone,
): Segment[] {
  const filled = Math.max(0, Math.min(cells, Math.round((tokens / window) * cells)))
  const chars: string[] = []
  for (let i = 0; i < cells; i++) chars.push(i < filled ? '█' : '░')
  const marker =
    threshold !== null && threshold > 0 && threshold < window
      ? Math.min(cells - 1, Math.floor((threshold / window) * cells))
      : -1
  if (marker < 0) return [{ text: chars.join(''), color }]
  return [
    { text: chars.slice(0, marker).join(''), color },
    { text: '┃', color: 'claude', bold: true },
    { text: chars.slice(marker + 1).join(''), color },
  ].filter(s => s.text !== '')
}

const SEP: Segment = { text: ' │ ', dim: true }

function rateLabel(kind: string): string {
  if (kind === 'five_hour') return '5h'
  if (kind === 'seven_day') return '7d'
  return kind.replace(/_/g, ' ')
}

/** Both HUD lines as segments. */
export function hudLines(i: HudInput): [Segment[], Segment[]] {
  const cells = i.columns < 100 ? 10 : 20
  const tokens = i.tokens ?? 0
  const isOn = i.compact?.isEnabled === true && i.compact.threshold !== null
  const limit = isOn ? (i.compact!.threshold as number) : i.window
  const barTone = tone(tokens / limit)
  const pct = Math.round((tokens / i.window) * 100)

  const line1: Segment[] = [
    { text: '✦ HUD', bold: true, color: 'claude' },
    { text: ` ${i.model}` },
    SEP,
    { text: 'ctx ', dim: true },
    ...contextBar(tokens, i.window, cells, isOn ? limit : null, barTone),
    { text: ` ${pct}% `, color: barTone },
    { text: `${fmtTokens(tokens)}/${fmtTokens(i.window)}`, dim: true },
    SEP,
  ]
  if (i.compact === null) {
    line1.push({ text: 'auto-compact …', dim: true })
  } else if (isOn) {
    const left = limit - tokens
    line1.push({
      text: `auto-compact ● on @${fmtK(limit)} · ${fmtK(left)} left`,
      color: left < LOW_HEADROOM ? 'error' : 'success',
    })
  } else {
    line1.push({ text: 'auto-compact ○ off', color: 'warning' })
  }
  if (i.costUsd !== undefined) {
    line1.push(SEP, { text: fmtUsd(i.costUsd) })
  }

  const s = i.stats
  const activity: Segment =
    i.isWorking || s.turnStartedAt !== null
      ? {
          text: `⚡ working ${fmtDuration(i.now - (s.turnStartedAt ?? i.now))}`,
          color: 'claude',
        }
      : (() => {
          const idle = i.now - (s.lastTurnEndAt ?? i.startedAt)
          return {
            text: `◌ idle ${fmtDuration(idle)}`,
            color: idle > IDLE_WARN_MS ? 'warning' : undefined,
            dim: idle <= IDLE_WARN_MS,
          }
        })()

  const line2: Segment[] = [
    activity,
    SEP,
    { text: `session ${fmtDuration(i.now - i.startedAt)}` },
    SEP,
    {
      text:
        `turns ${s.turns} · tools ${s.toolCalls} · out ${fmtTokens(s.outputTokens)}` +
        (s.lastTurnMs !== null ? ` · last ${fmtDuration(s.lastTurnMs)}` : ''),
    },
  ]
  const limits = i.rateLimits.filter(r => r.kind === 'five_hour' || r.kind === 'seven_day')
  if (limits.length > 0) {
    line2.push(SEP)
    limits.forEach((r, n) => {
      if (n > 0) line2.push({ text: ' · ', dim: true })
      line2.push({ text: `${rateLabel(r.kind)} ${Math.round(r.percentUsed)}%`, color: tone(r.percentUsed / 100) })
    })
  }
  line2.push(SEP, { text: `id ${i.sessionId.slice(0, 8)}`, dim: true })

  return [line1, line2]
}
