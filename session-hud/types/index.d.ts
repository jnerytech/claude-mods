/** Counters the HUD keeps for the session. */
export type HudStats = {
  turns: number
  toolCalls: number
  outputTokens: number
  /** Length of the last finished turn, ms; null before the first. */
  lastTurnMs: number | null
  /** `$.clock.now()` when the last turn ended; null before the first. */
  lastTurnEndAt: number | null
  /** `$.clock.now()` when the running turn began; null while idle. */
  turnStartedAt: number | null
}

/** Auto-compact state, read from `$.session.usage({ breakdown: 'summary' })`. */
export type HudCompact = {
  isEnabled: boolean
  /** Token count at which auto-compaction runs; null when off. */
  threshold: number | null
}

declare module 'claude-code' {
  interface PluginState {
    'session-hud': {
      stats: HudStats
      compact: HudCompact | null
      /** Bumped by the 5s timer and by usage measurements so the band redraws. */
      now: number
    }
  }
}
