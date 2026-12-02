// How a reply is drawn while it is read, so that it takes exactly the rows the
// engine's own drawing takes and nothing scrolls:
//
// - the reply is cut into blocks at blank lines (a run of blank lines is one
//   blank row, as the engine draws it); fenced code is one block whatever it
//   holds, and a table runs to the next blank line, as GFM reads it;
// - each block goes to the engine's Markdown whole, so its own rules apply;
// - in the block holding the spoken word, the lines before and after the
//   word's line still go to Markdown, and the word's line is drawn by the mod
//   (so the word can have a background), with the engine's spacing kept: a
//   heading is followed by a blank row, a nested item keeps its indent, a quote
//   its bar.

import type { Span } from './text'

/** A styled run of the highlighted line. */
export type Seg = {
  text: string
  bold?: boolean
  italic?: boolean
  code?: boolean
  /** Inside a link: where it goes. */
  href?: string
  /** The word being spoken. */
  isWord?: boolean
}

export type Row =
  | { kind: 'markdown'; text: string; indent?: number }
  | { kind: 'blank' }
  | { kind: 'line'; indent: number; prefix: string; segs: Seg[]; isHeading: boolean }

type Style = Omit<Seg, 'text'>

const sameStyle = (a: Style, b: Style) =>
  !!a.bold === !!b.bold &&
  !!a.italic === !!b.italic &&
  !!a.code === !!b.code &&
  !!a.isWord === !!b.isWord &&
  a.href === b.href

function clean(s: Style): Style {
  const out: Style = {}
  if (s.bold) out.bold = true
  if (s.italic) out.italic = true
  if (s.code) out.code = true
  if (s.href !== undefined) out.href = s.href
  if (s.isWord) out.isWord = true
  return out
}

/** A single `*` or `_` opens or closes emphasis only at a word's edge, not inside snake_case. */
function isEmphasis(line: string, i: number): boolean {
  const before = line[i - 1]
  const after = line[i + 1]
  const word = (ch: string | undefined) => ch !== undefined && /[\p{L}\p{N}]/u.test(ch)
  if (line[i] === '_') return !(word(before) && word(after))
  return after !== undefined && after !== ' ' ? true : word(before)
}

/**
 * The inline runs of one line of markdown (markers dropped), the characters
 * inside `span` (offsets into the whole reply) flagged as the spoken word.
 */
export function inlineSegments(line: string, lineStart: number, span: Span | null): Seg[] {
  const out: Seg[] = []
  let bold = false
  let italic = false

  const put = (ch: string, at: number, style: Style) => {
    const isWord = span !== null && at >= span.start && at < span.end
    const full: Style = { ...style, isWord }
    const last = out.at(-1)
    if (last && sameStyle(last, full)) last.text += ch
    else out.push({ text: ch, ...clean(full) })
  }

  let i = 0
  while (i < line.length) {
    const c = line[i]!
    if (c === '`') {
      const close = line.indexOf('`', i + 1)
      if (close > i) {
        for (let k = i + 1; k < close; k++) put(line[k]!, lineStart + k, { bold, italic, code: true })
        i = close + 1
        continue
      }
    }
    if (line.startsWith('**', i) || line.startsWith('__', i)) {
      bold = !bold
      i += 2
      continue
    }
    if ((c === '*' || c === '_') && isEmphasis(line, i)) {
      italic = !italic
      i += 1
      continue
    }
    if (c === '[') {
      const link = line.slice(i).match(/^\[([^\]]+)\]\(([^)\s]*)\)/)
      if (link) {
        const href = link[2]!
        for (let k = 0; k < link[1]!.length; k++) put(link[1]![k]!, lineStart + i + 1 + k, { bold, italic, href })
        i += link[0].length
        continue
      }
    }
    // A bare URL is a link too, as GFM autolinks it; trailing punctuation is not part of it.
    if ((c === 'h' || c === 'w') && (i === 0 || !/[\p{L}\p{N}]/u.test(line[i - 1]!))) {
      const url = line.slice(i).match(/^(?:https?:\/\/|www\.)[^\s<]*[^\s<.,:;!?'")\]*_]/)
      if (url) {
        const href = url[0].startsWith('www.') ? `http://${url[0]}` : url[0]
        for (let k = 0; k < url[0].length; k++) put(url[0][k]!, lineStart + i + k, { bold, italic, href })
        i += url[0].length
        continue
      }
    }
    put(c, lineStart + i, { bold, italic })
    i += 1
  }
  return out
}

/** One line of the reply and where it starts in it. */
type Line = { text: string; start: number }

/** A block: lines between blank lines; `isWhole` blocks (code, tables) are never split. */
type Block = { lines: Line[]; isWhole: boolean }

/** Cuts the reply into blocks and the blank runs between them (null). */
export function blocksOf(markdown: string): (Block | null)[] {
  const out: (Block | null)[] = []
  const lines: Line[] = []
  let offset = 0
  for (const text of markdown.split('\n')) {
    lines.push({ text, start: offset })
    offset += text.length + 1
  }

  let current: Block | null = null
  const close = () => {
    if (current) out.push(current)
    current = null
  }
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    const fence = line.text.match(/^\s*(```+|~~~+)/)
    if (fence) {
      // A fence is a block of its own, blank lines inside included.
      close()
      const block: Block = { lines: [line], isWhole: true }
      i++
      while (i < lines.length) {
        block.lines.push(lines[i]!)
        if (lines[i]!.text.trim().startsWith(fence[1]!)) {
          i++
          break
        }
        i++
      }
      out.push(block)
      continue
    }
    if (line.text.trim() === '') {
      close()
      if (out.length > 0 && out.at(-1) !== null) out.push(null)
      i++
      continue
    }
    if (/^\s*\|/.test(line.text)) {
      // A table takes every line up to the next blank one.
      close()
      const block: Block = { lines: [], isWhole: true }
      while (i < lines.length && lines[i]!.text.trim() !== '') block.lines.push(lines[i++]!)
      out.push(block)
      continue
    }
    current ??= { lines: [], isWhole: false }
    current.lines.push(line)
    i++
  }
  close()
  while (out.at(-1) === null) out.pop()
  return out
}

const joined = (lines: Line[]) => lines.map(l => l.text).join('\n')

const leading = (text: string) => text.length - text.trimStart().length

/** Starts a block element of its own, so it is no lazy continuation of a quote. */
const isBlockStart = (text: string) => /^\s*([-*+]\s|\d+[.)]\s|#{1,6}\s|>|```|~~~|\||([-*_])\s*\2\s*\2)/.test(text)

/** Which lines of a block sit in a quote: a `>` line, and the lazy lines after it. */
function quoted(lines: Line[]): boolean[] {
  let inQuote = false
  return lines.map(l => {
    if (/^\s*>/.test(l.text)) inQuote = true
    else if (isBlockStart(l.text)) inQuote = false
    return inQuote
  })
}

/**
 * A run of a block's lines for the engine's Markdown, drawn as it is inside the
 * whole block: a run that starts on a nested item keeps its indent, and a run
 * that starts inside a quote keeps the quote.
 */
function markdownRun(lines: Line[], inQuote: boolean[]): Row {
  const indent = /^\s+([-*+]|\d+[.)])\s/.test(lines[0]!.text) ? leading(lines[0]!.text) : 0
  const text = lines
    .map((l, i) => {
      const t = indent > 0 && leading(l.text) >= indent ? l.text.slice(indent) : l.text
      return inQuote[i] && !/^\s*>/.test(t) ? `> ${t}` : t
    })
    .join('\n')
  return indent > 0 ? { kind: 'markdown', text, indent } : { kind: 'markdown', text }
}

const isHeading = (text: string) => /^\s*#{1,6}\s+/.test(text)

/** The rows a reply is drawn in while read; `span` marks the spoken word, if any. */
export function layoutRows(markdown: string, span: Span | null): Row[] {
  const rows: Row[] = []
  for (const block of blocksOf(markdown)) {
    if (block === null) {
      rows.push({ kind: 'blank' })
      continue
    }
    const at =
      span === null || block.isWhole
        ? -1
        : block.lines.findIndex(l => span.start >= l.start && span.start < l.start + l.text.length)
    if (at < 0) {
      rows.push({ kind: 'markdown', text: joined(block.lines) })
      continue
    }

    const inQuote = quoted(block.lines)
    const before = block.lines.slice(0, at)
    const line = block.lines[at]!
    const after = block.lines.slice(at + 1)
    if (before.length > 0) {
      rows.push(markdownRun(before, inQuote.slice(0, at)))
      // The engine follows a heading with a blank row; a run ending on one loses it.
      if (isHeading(before.at(-1)!.text)) rows.push({ kind: 'blank' })
    }

    const heading = line.text.match(/^\s*#{1,6}\s+/)
    const quote = line.text.match(/^\s*>\s?/)
    const bullet = line.text.match(/^(\s*)([-*+])\s+/)
    const numbered = line.text.match(/^(\s*)(\d+[.)])\s+/)
    const lead = heading ?? quote ?? bullet ?? numbered
    const indent = (bullet ?? numbered)?.[1]?.length ?? 0
    const prefix = inQuote[at] ? '▎ ' : bullet ? '- ' : numbered ? `${numbered[2]} ` : ''
    const bodyAt = lead ? lead[0].length : 0
    rows.push({
      kind: 'line',
      indent,
      prefix,
      segs: inlineSegments(line.text.slice(bodyAt), line.start + bodyAt, span),
      isHeading: heading !== null,
    })
    if (heading !== null && after.length > 0) rows.push({ kind: 'blank' })
    if (after.length > 0) rows.push(markdownRun(after, inQuote.slice(at + 1)))
  }
  return rows
}
