import type { IBuffer, IBufferLine, ILink, ILinkProvider, Terminal } from '@xterm/xterm'

/**
 * Makes the file paths Claude prints clickable: a click opens the file (an image in
 * Preview, a folder in the Finder), Cmd-click shows it in the Finder. Only paths that
 * exist on this Mac become links, so a path with spaces is taken up to its longest
 * existing form, and an example path in a reply stays plain text.
 */

/** One character of the joined text, and the cell it sits in (1-based, as ILink wants). */
interface Cell {
  x: number
  y: number
}

/** A run of rows read as one line: soft wraps, and the hard wraps Claude's UI makes at the right edge. */
interface Joined {
  text: string
  cells: Cell[]
  /** Indexes in text where a new row starts: a path may stop there too. */
  breaks: Set<number>
}

export interface Candidate {
  start: number
  /** The forms to try, longest first. */
  forms: { end: number; path: string }[]
}

const MAX_ROWS = 4
const MAX_EXTRA_WORDS = 6
// Where a path may begin: an absolute path, a home path, or a file:// URL.
const START = /(?:file:\/\/)?(?:~\/|\/)(?=[^\s/])/g
// Characters that may come before the start, so that `src/a/b` does not match at `/a/b`.
const BEFORE = /[\s'"`(\[{<=:,│]/
const TRAILING = /[.,;:!?)\]}>'"`│]+$/
const LINE_SUFFIX = /(?::\d+){1,2}$/

function lineText(line: IBufferLine, y: number, out: Joined): void {
  for (let x = 0; x < line.length; x++) {
    const cell = line.getCell(x)
    if (!cell || cell.getWidth() === 0) continue
    const chars = cell.getChars() || ' '
    for (let i = 0; i < chars.length; i++) out.cells.push({ x: x + 1, y: y + 1 })
    out.text += chars
  }
}

/** Last used column of a row (0-based), or -1 for a blank row. */
function lastColumn(line: IBufferLine): number {
  const s = line.translateToString(true)
  return s.length - 1
}

/** True when row y continues row y - 1. */
function continues(buf: IBuffer, y: number, cols: number): boolean {
  const line = buf.getLine(y)
  const prev = buf.getLine(y - 1)
  if (!line || !prev) return false
  if (line.isWrapped) return true
  // Claude's UI wraps its own text: a word too long for the row is cut at the right edge.
  return lastColumn(prev) >= cols - 2 && line.translateToString(true).trim() !== ''
}

export function joinRows(buf: IBuffer, y: number, cols: number): Joined {
  let top = y
  while (top > 0 && y - top < MAX_ROWS && continues(buf, top, cols)) top--
  let bottom = y
  while (bottom - y < MAX_ROWS && continues(buf, bottom + 1, cols)) bottom++
  const out: Joined = { text: '', cells: [], breaks: new Set() }
  for (let row = top; row <= bottom; row++) {
    const line = buf.getLine(row)
    if (!line) break
    if (row > top) {
      // Drop the right padding of the row above and the indent of a hard-wrapped row.
      const keep = out.text.replace(/\s+$/, '').length
      out.text = out.text.slice(0, keep)
      out.cells.length = keep
      out.breaks.add(keep)
      const part: Joined = { text: '', cells: [], breaks: new Set() }
      lineText(line, row, part)
      const indent = line.isWrapped ? 0 : part.text.length - part.text.trimStart().length
      out.text += part.text.slice(indent)
      out.cells.push(...part.cells.slice(indent))
    } else {
      lineText(line, row, out)
    }
  }
  return out
}

/** Turns the text of a link into a path: file:// decoded, line numbers and punctuation dropped. */
export function cleanPath(raw: string): string {
  let p = raw.replace(TRAILING, '').replace(LINE_SUFFIX, '').replace(TRAILING, '')
  if (p.startsWith('file://')) {
    // file:///path, or file://host/path as some programs write it.
    p = p.replace(/^file:\/\/[^/]*/, '')
    try {
      p = decodeURIComponent(p)
    } catch {
      // keep it as it is
    }
  }
  return p
}

/** The places where a path may start in the text, each with the forms worth checking. */
export function candidates(j: Joined): Candidate[] {
  const out: Candidate[] = []
  START.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = START.exec(j.text)) && out.length < 12) {
    const start = m.index
    if (start > 0 && !BEFORE.test(j.text[start - 1]) && !j.breaks.has(start)) continue
    // Possible ends: each space (a path may hold spaces), each row break, and the end of the run.
    const ends: number[] = []
    let words = 0
    for (let i = start + 1; i <= j.text.length; i++) {
      const ch = j.text[i]
      if (j.breaks.has(i) && i < j.text.length) ends.push(i)
      if (i === j.text.length || /\s/.test(ch)) {
        ends.push(i)
        if (i === j.text.length || /\s{2,}/.test(j.text.slice(i, i + 2)) || ++words > MAX_EXTRA_WORDS) break
      } else if (ch === '│' || ch === '`' || ch === '"' || ch === '<' || ch === '>') {
        ends.push(i)
        break
      }
    }
    const forms: Candidate['forms'] = []
    const seen = new Set<string>()
    for (const e of ends.reverse()) {
      const raw = j.text.slice(start, e)
      const path = cleanPath(raw)
      if (path.length < 2 || seen.has(path)) continue
      seen.add(path)
      // The link covers the cleaned path, without the trailing punctuation.
      const shown = raw.replace(TRAILING, '').replace(LINE_SUFFIX, '').replace(TRAILING, '')
      forms.push({ end: start + shown.length, path })
    }
    if (forms.length) out.push({ start, forms })
    START.lastIndex = Math.max(START.lastIndex, start + 1)
  }
  return out
}

export interface FileLinkApi {
  /** For each group of forms, the index of the first one that exists, or -1. */
  existing(groups: string[][]): Promise<number[]>
  open(path: string, reveal: boolean): void
}

export function fileLinkProvider(term: Terminal, api: FileLinkApi): ILinkProvider {
  return {
    provideLinks(y, callback) {
      const buf = term.buffer.active
      const j = joinRows(buf, y - 1, term.cols)
      const found = candidates(j).filter((c) => {
        const first = j.cells[c.start]
        const last = j.cells[c.forms[0].end - 1]
        return first && last && first.y <= y && last.y >= y
      })
      if (!found.length) return callback(undefined)
      api.existing(found.map((c) => c.forms.map((f) => f.path))).then(
        (picks) => {
          const links: ILink[] = []
          found.forEach((c, i) => {
            const form = c.forms[picks[i]]
            if (!form) return
            const from = j.cells[c.start]
            const to = j.cells[form.end - 1]
            if (!from || !to || from.y > y || to.y < y) return
            links.push({
              range: { start: from, end: to },
              text: form.path,
              decorations: { pointerCursor: true, underline: true },
              activate: (e) => api.open(form.path, e.metaKey),
              hover: () => {
                if (term.element) term.element.title = `Ouvrir ${form.path}\n⌘-clic : afficher dans le Finder`
              },
              leave: () => {
                if (term.element) term.element.removeAttribute('title')
              }
            })
          })
          callback(links.length ? links : undefined)
        },
        () => callback(undefined)
      )
    }
  }
}
