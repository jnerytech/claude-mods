// Turns a reply's markdown into the sentences read aloud, each tied to where it
// sits in the markdown, and finds the word being spoken there.
// Pure, so tests call it directly.

/** One sentence: what is spoken, and its span in the markdown source. */
export type Sentence = { speak: string; start: number; end: number }

/** A span of the markdown: [start, end). */
export type Span = { start: number; end: number }

const TERMINATORS = '.!?…'
const CLOSERS = '"\'”’)]*_`'

/** Strips inline markdown from a piece of one line. */
export function plainLine(line: string): string {
  return line
    .replace(/^#{1,6}\s+/, '')
    .replace(/^>\s?/, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/(\*|_|~~)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/[*_`]/g, '')
}

/** Cuts text at a terminator followed by whitespace or the end. Keeps every character. */
export function splitSentences(text: string): string[] {
  const out: string[] = []
  let start = 0
  for (let i = 0; i < text.length; i++) {
    if (!TERMINATORS.includes(text[i]!)) continue
    let j = i + 1
    while (j < text.length && (TERMINATORS + CLOSERS).includes(text[j]!)) j++
    if (j < text.length && !/\s/.test(text[j]!)) continue
    while (j < text.length && /\s/.test(text[j]!)) j++
    out.push(text.slice(start, j))
    start = j
    i = j - 1
  }
  if (start < text.length) out.push(text.slice(start))
  return out
}

const hasWords = (s: string) => /[\p{L}\p{N}]/u.test(s)

/** The sentences of a reply in reading order; code blocks, tables and rules are skipped. */
export function sentencesOf(markdown: string): Sentence[] {
  const out: Sentence[] = []
  let fence: string | null = null
  let inTable = false
  let offset = 0

  for (const raw of markdown.split('\n')) {
    const lineStart = offset
    offset += raw.length + 1

    const fenceMark = raw.match(/^\s*(```+|~~~+)/)
    if (fence !== null) {
      if (fenceMark && fenceMark[1]!.startsWith(fence)) fence = null
      continue
    }
    if (fenceMark) {
      fence = fenceMark[1]!
      continue
    }
    // A table runs to the next blank line, as GFM reads it.
    if (/^\s*\|/.test(raw)) inTable = true
    if (raw.trim() === '') inTable = false
    if (inTable) continue
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(raw)) continue

    const lead = raw.match(/^(\s*(?:[-*+]|\d+[.)])\s+|\s*#{1,6}\s+|\s*>\s?)/)
    let at = lineStart + (lead ? lead[0].length : 0)
    for (const part of splitSentences(raw.slice(at - lineStart))) {
      const speak = plainLine(part).trim()
      if (hasWords(speak)) out.push({ speak, start: at, end: at + part.length })
      at += part.length
    }
  }
  return out
}

const isLetter = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c)

/**
 * Finds `word` as a whole word in `markdown` within [from, end), ignoring case.
 * Returns its span, or null.
 */
export function findWord(markdown: string, word: string, from: number, end: number): Span | null {
  const w = word.trim().toLowerCase()
  if (w === '') return null
  const hay = markdown.toLowerCase()
  let at = hay.indexOf(w, from)
  while (at >= 0 && at + w.length <= end) {
    if (!isLetter(markdown[at - 1]) && !isLetter(markdown[at + w.length])) {
      return { start: at, end: at + w.length }
    }
    at = hay.indexOf(w, at + 1)
  }
  return null
}

/** Whether two renderings of a reply are the same text. */
export function sameText(a: string, b: string): boolean {
  return a.trim() === b.trim()
}

/** Edge's rate from a speed factor: 1.2 → "+20%", 0.9 → "-10%". */
export function rateOf(speed: number): string {
  const pct = Math.round((speed - 1) * 100)
  return `${pct >= 0 ? '+' : ''}${pct}%`
}

/**
 * Replaces each term of `dictionary` in a sentence by how the voice should say
 * it. `aliases` maps each word of a replacement, lowercased, back to a word of
 * the term as written, so the word the voice reports is found in the message.
 */
export function respell(
  speak: string,
  dictionary: Readonly<Record<string, string>>,
): { text: string; aliases: Record<string, string> } {
  const aliases: Record<string, string> = {}
  const terms = Object.keys(dictionary).sort((a, b) => b.length - a.length)
  if (terms.length === 0) return { text: speak, aliases }
  const escaped = terms.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}-])(${escaped.join('|')})(?![\\p{L}\\p{N}-])`, 'giu')
  const text = speak.replace(pattern, (written: string) => {
    const said = dictionary[written.toLowerCase()] ?? written
    const saidWords = said.split(/\s+/)
    const writtenWords = written.split(/\s+/)
    saidWords.forEach((w, i) => {
      aliases[w.toLowerCase()] = writtenWords[Math.min(i, writtenWords.length - 1)]!
    })
    return said
  })
  return { text, aliases }
}
