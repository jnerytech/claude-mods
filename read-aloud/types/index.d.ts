/** A span of the reply's markdown: [start, end). */
export type WordSpan = { start: number; end: number }

/** The reading in progress. */
export type Reading = {
  /** The reply's markdown, as the transcript draws it: matched to find the message. */
  text: string
  total: number
  /** False while the engine loads its model. */
  isLoaded: boolean
  /** The sentence playing now; -1 while the first one is synthesized. */
  current: number
  /** The word being spoken now, in `text`; null between words. */
  word: WordSpan | null
  /** Paused: nothing plays; ▶ goes on from the start of `current`. */
  isPaused: boolean
  /** Waiting for audio: from a start until a sentence plays, and when the next one is not ready. */
  isWaiting: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'read-aloud': {
      /** The last answer of the main loop, what ▶ reads. */
      last: string | null
      reading: Reading | null
      /** The engine and voice in use, as the band names them. */
      engine: { name: string; voice: string } | null
      /** The speed in use, as the band's speed button shows it. */
      speed: number
      /** The frame of the band's spinner, while audio is generated. */
      spin: number
    }
  }
}
