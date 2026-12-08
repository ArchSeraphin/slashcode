import { Terminal } from '@xterm/headless'

/**
 * Plain-text copy of what a session's terminal shows, for the iPhone page: Claude redraws its
 * screen with escape sequences, so the raw output cannot be read as text. A mirror is only
 * built the first time someone looks, from the scrollback the session keeps anyway.
 */
export class ScreenMirror {
  private terms = new Map<string, Terminal>()

  constructor(
    private source: {
      buffer(id: string): string
      size(id: string): { cols: number; rows: number } | null
    }
  ) {}

  private get(id: string): Terminal | null {
    let term = this.terms.get(id)
    if (term) return term
    const size = this.source.size(id)
    if (!size) return null
    term = new Terminal({ cols: size.cols, rows: size.rows, scrollback: 400, allowProposedApi: true })
    term.write(this.source.buffer(id))
    this.terms.set(id, term)
    return term
  }

  feed(id: string, data: string): void {
    this.terms.get(id)?.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    this.terms.get(id)?.resize(cols, rows)
  }

  drop(id: string): void {
    this.terms.get(id)?.dispose()
    this.terms.delete(id)
  }

  /** The last lines on screen, trailing blanks removed. Waits for pending output to be parsed. */
  async text(id: string, maxLines = 80): Promise<string[]> {
    const term = this.get(id)
    if (!term) return []
    await new Promise<void>((resolve) => term.write('', resolve))
    const buf = term.buffer.active
    const end = buf.baseY + term.rows
    const lines: string[] = []
    for (let y = Math.max(0, end - maxLines); y < end; y++) {
      const line = buf.getLine(y)
      if (!line) continue
      // A wrapped line continues the previous one.
      const text = line.translateToString(true)
      if (line.isWrapped && lines.length) lines[lines.length - 1] += text
      else lines.push(text)
    }
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
    return lines
  }
}
