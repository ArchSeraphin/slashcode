import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http'
import { WebSocketServer, WebSocket } from 'ws'
import { randomBytes, timingSafeEqual } from 'crypto'
import { execFile } from 'child_process'
import { existsSync } from 'fs'
import { readFile } from 'fs/promises'
import { networkInterfaces } from 'os'
import { extname, join, resolve, sep } from 'path'
import type { AppData, PermissionAnswer, RemoteStatus, Settings } from '@shared/types'
import { REMOTE_EVENTS } from '@shared/api'

/** A window connected from afar: SlashCode on another Mac, a browser, or the iPhone page. */
export interface RemoteClient {
  id: number
  kind: 'app' | 'mobile'
  native: boolean // SlashCode's own client window, which shows macOS notifications itself
  focused: boolean
  visible: string | null // session on screen
}

export interface RemoteHandlers {
  invoke(channel: string, client: RemoteClient, args: unknown[]): Promise<unknown>
  send(channel: string, client: RemoteClient, args: unknown[]): void
  /** A button of a phone notification. */
  action(sessionId: string, seq: number, choice: PermissionAnswer): boolean
  closed(client: RemoteClient): void
  /** The part of the app data the iPhone page uses. */
  phoneData(data: AppData): unknown
}

interface Conn {
  client: RemoteClient
  ws: WebSocket
  dirty: Map<string, NodeJS.Timeout> // mobile: sessions whose screen changed, throttled
  alive: boolean // answered the last ping
  lastData: string // mobile: the app data it has, not sent again when nothing it shows changed
}

const COOKIE = 'slashcode'
const ACTION_TTL = 2 * 60 * 60 * 1000
const PING_MS = 20_000
const RETRY_MS = 5_000
const MAX_BUFFERED = 8 * 1024 * 1024

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm'
}

const TAILSCALE_BINS = ['/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale']

/** Loopback (Tailscale Serve proxies from there) or the Tailscale ranges: nobody else gets an answer. */
export function allowedAddress(address: string | undefined): boolean {
  if (!address) return false
  const a = address.replace(/^::ffff:/i, '').toLowerCase()
  if (a === '127.0.0.1' || a === '::1') return true
  const m = a.match(/^100\.(\d+)\.\d+\.\d+$/)
  if (m) return Number(m[1]) >= 64 && Number(m[1]) <= 127
  return a.startsWith('fd7a:115c:a1e0:')
}

function cookieOf(req: IncomingMessage): string {
  const raw = req.headers.cookie ?? ''
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === COOKIE) return decodeURIComponent(v.join('='))
  }
  return ''
}

function sameSecret(a: string, b: string): boolean {
  if (!a || !b) return false
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

const page = (title: string, body: string) =>
  `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
  `<title>${title}</title><style>body{font:16px -apple-system,system-ui,sans-serif;margin:0;padding:32px 20px;background:#ece9d8;color:#222}` +
  `h1{font-size:20px;color:#0a246a}@media(prefers-color-scheme:dark){body{background:#16181d;color:#ddd}h1{color:#8fb4ff}}</style></head>` +
  `<body><h1>${title}</h1>${body}</body></html>`

export class RemoteServer {
  private server: Server | null = null
  private wss: WebSocketServer | null = null
  private pinger: NodeJS.Timeout | null = null
  private retry: NodeJS.Timeout | null = null
  private conns = new Set<Conn>()
  private actions = new Map<string, { sid: string; seq: number; expires: number }>()
  private seq = 0
  private token = ''
  private port = 0
  private enabled = false
  private customUrl = ''
  private error = ''
  private dns = ''
  private tailscaleDown = false
  private ip = ''

  constructor(
    private opts: {
      staticRoot: string
      mobileHtml: string
      mobileWorker: string
      icon: string
      handlers: RemoteHandlers
    }
  ) {}

  /** Starts, stops or restarts the server to match the settings. */
  async apply(s: Settings): Promise<void> {
    const tokenChanged = this.token !== s.remoteToken
    this.token = s.remoteToken
    this.customUrl = s.remoteUrl.trim().replace(/\/+$/, '')
    // A new key disconnects everyone who came in with the old one.
    if (tokenChanged) for (const c of this.conns) c.ws.close(4001, 'token')
    const want = s.remoteEnabled ? s.remotePort : 0
    if (this.enabled && want === this.port && this.server) return
    await this.stop()
    this.enabled = s.remoteEnabled
    this.port = s.remotePort
    if (!want) return
    void this.detectTailscale()
    await this.listen(want)
  }

  private listen(port: number): Promise<void> {
    this.error = ''
    const server = createServer((req, res) => {
      this.handle(req, res).catch((err) => {
        if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end(String((err as Error).message))
      })
    })
    const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 })
    server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', 'http://x')
      if (url.pathname !== '/ws' || !allowedAddress(req.socket.remoteAddress) || !this.authorized(req, url) || !this.sameOrigin(req)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
        socket.destroy()
        return
      }
      wss.handleUpgrade(req, socket, head, (ws) => this.connect(ws, url))
    })
    this.server = server
    this.wss = wss
    // A phone that went to sleep or lost the network never says goodbye.
    if (this.pinger) clearInterval(this.pinger)
    this.pinger = setInterval(() => {
      for (const conn of this.conns) {
        if (!conn.alive) {
          conn.ws.terminate()
          continue
        }
        conn.alive = false
        conn.ws.ping()
      }
    }, PING_MS)
    this.pinger.unref()
    return new Promise((done) => {
      server.once('error', (err: NodeJS.ErrnoException) => {
        this.error = err.code === 'EADDRINUSE' ? `Le port ${port} est déjà utilisé sur ce Mac.` : err.message
        if (this.server === server) this.server = null
        // Often the previous SlashCode still closing: it frees the port in a moment.
        this.retry = setTimeout(() => {
          this.retry = null
          if (this.enabled && !this.server && this.port === port) void this.listen(port)
        }, RETRY_MS)
        done()
      })
      // Every address, but only loopback and Tailscale peers get an answer (see allowedAddress).
      server.listen(port, '::', () => done())
    })
  }

  async stop(): Promise<void> {
    this.enabled = false
    if (this.pinger) clearInterval(this.pinger)
    this.pinger = null
    if (this.retry) clearTimeout(this.retry)
    this.retry = null
    for (const c of this.conns) c.ws.terminate()
    this.conns.clear()
    this.wss?.close()
    this.wss = null
    const server = this.server
    this.server = null
    if (server) await new Promise<void>((done) => server.close(() => done()))
  }

  private cookie(req: IncomingMessage): string {
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''
    return `${COOKIE}=${encodeURIComponent(this.token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure}`
  }

  private authorized(req: IncomingMessage, url: URL): boolean {
    const bearer = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
    return [cookieOf(req), bearer, url.searchParams.get('k') ?? ''].some((k) => sameSecret(k, this.token))
  }

  /** A page from another site must not open a socket with the cookie of this one. */
  private sameOrigin(req: IncomingMessage): boolean {
    const origin = req.headers.origin
    if (!origin) return true
    try {
      return new URL(origin).host === req.headers.host
    } catch {
      return false
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!allowedAddress(req.socket.remoteAddress)) {
      res.writeHead(403).end()
      return
    }
    const url = new URL(req.url ?? '/', 'http://x')
    const path = url.pathname

    // Buttons of the phone notifications: a one-time key per question, no cookie needed.
    const act = path.match(/^\/a\/([A-Za-z0-9_-]{16,})\/(allow|always|deny)$/)
    if (act) {
      if (req.method !== 'POST') {
        res.writeHead(405, { Allow: 'POST' }).end()
        return
      }
      const entry = this.actions.get(act[1])
      const ok = Boolean(entry && entry.expires > Date.now()) && this.opts.handlers.action(entry!.sid, entry!.seq, act[2] as PermissionAnswer)
      if (entry) this.actions.delete(act[1])
      res.writeHead(ok ? 200 : 410, { 'Content-Type': 'text/plain; charset=utf-8' }).end(ok ? 'ok' : 'Cette demande a déjà eu une réponse.')
      return
    }

    // No secret in there, and the browser checks it for updates on its own.
    if (path === '/sw.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }).end(this.opts.mobileWorker)
      return
    }
    if (path === '/icon.png') return this.file(res, this.opts.icon, 'public, max-age=86400')

    const key = url.searchParams.get('k')
    if (key !== null) {
      if (!sameSecret(key, this.token)) {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(page('Lien périmé', '<p>Ce lien de connexion n’est plus valable. Envoie-toi un nouveau lien depuis les paramètres de SlashCode.</p>'))
        return
      }
      // The key goes into a cookie and leaves the address bar.
      url.searchParams.delete('k')
      res.writeHead(302, {
        'Set-Cookie': this.cookie(req),
        Location: url.pathname + url.search + url.hash,
        'Cache-Control': 'no-store'
      })
      res.end()
      return
    }

    if (!this.authorized(req, url)) {
      res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(
        page(
          'SlashCode',
          '<p>Cet appareil n’est pas encore connecté.</p><p>Sur le Mac, ouvre <b>Paramètres → Accès à distance</b> puis ' +
            '<b>Envoyer le lien sur l’iPhone</b>, ou copie le lien de connexion.</p>'
        )
      )
      return
    }

    if (path === '/api/ping') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, app: 'SlashCode' }))
      return
    }
    if (path === '/m' || path === '/m/') {
      // The cookie starts a new year at each visit.
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Set-Cookie': this.cookie(req) })
      res.end(this.opts.mobileHtml)
      return
    }
    if (path === '/manifest.webmanifest') {
      // The icon on the home screen keeps its own cookies: its start address carries the key.
      res.writeHead(200, { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'no-store' })
      res.end(
        JSON.stringify({
          name: 'SlashCode',
          short_name: 'SlashCode',
          start_url: `/m?k=${encodeURIComponent(this.token)}`,
          display: 'standalone',
          background_color: '#0a246a',
          theme_color: '#0a246a',
          icons: [{ src: '/icon.png', sizes: '512x512', type: 'image/png' }]
        })
      )
      return
    }
    return this.serveStatic(path, res)
  }

  /** The full SlashCode window, as built in out/renderer. */
  private async serveStatic(path: string, res: ServerResponse): Promise<void> {
    const root = resolve(this.opts.staticRoot)
    const rel = decodeURIComponent(path === '/' ? '/index.html' : path)
    const file = resolve(join(root, rel))
    if (file !== root && !file.startsWith(root + sep)) {
      res.writeHead(403).end()
      return
    }
    if (!existsSync(join(root, 'index.html'))) {
      res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(page('SlashCode', '<p>L’interface n’est pas construite sur ce Mac : lance <code>npm run build</code>.</p>'))
      return
    }
    const cache = rel.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-store'
    return this.file(res, file, cache)
  }

  private async file(res: ServerResponse, file: string, cache: string): Promise<void> {
    try {
      const body = await readFile(file)
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': cache }).end(body)
    } catch {
      res.writeHead(404).end()
    }
  }

  private connect(ws: WebSocket, url: URL): void {
    const client: RemoteClient = {
      id: ++this.seq,
      kind: url.searchParams.get('kind') === 'mobile' ? 'mobile' : 'app',
      native: url.searchParams.get('native') === '1',
      focused: false,
      visible: null
    }
    const conn: Conn = { client, ws, dirty: new Map(), alive: true, lastData: '' }
    this.conns.add(conn)
    ws.on('close', () => {
      this.conns.delete(conn)
      for (const t of conn.dirty.values()) clearTimeout(t)
      this.opts.handlers.closed(client)
    })
    ws.on('pong', () => (conn.alive = true))
    ws.on('error', () => ws.terminate())
    ws.on('message', async (raw) => {
      conn.alive = true
      let m: { t?: string; id?: number; ch?: string; args?: unknown[] }
      try {
        m = JSON.parse(String(raw))
      } catch {
        return
      }
      const args = Array.isArray(m.args) ? m.args : []
      if (typeof m.ch !== 'string') return
      if (m.t === 'send') {
        try {
          this.opts.handlers.send(m.ch, client, args)
        } catch {
          // a fire-and-forget message has nobody to tell
        }
        return
      }
      if (m.t !== 'invoke') return
      try {
        const value = await this.opts.handlers.invoke(m.ch, client, args)
        this.post(conn, { t: 'result', id: m.id, ok: true, value: value ?? null })
      } catch (err) {
        this.post(conn, { t: 'result', id: m.id, ok: false, error: String((err as Error)?.message ?? err) })
      }
    })
    this.post(conn, { t: 'hello', id: client.id })
  }

  private post(conn: Conn, msg: unknown): void {
    if (conn.ws.readyState !== WebSocket.OPEN) return
    // A client that cannot keep up reloads and repaints from the scrollback instead.
    if (conn.ws.bufferedAmount > MAX_BUFFERED) {
      conn.ws.close(4002, 'slow')
      return
    }
    conn.ws.send(JSON.stringify(msg))
  }

  /** Passes a main-process event on to the remote windows (except the one it came from). */
  broadcast(channel: string, args: unknown[], except?: RemoteClient): void {
    if (!this.conns.size || !REMOTE_EVENTS.has(channel)) return
    for (const conn of this.conns) {
      if (conn.client === except) continue
      if (conn.client.kind === 'mobile') {
        if (channel === 'session:data') this.markDirty(conn, String(args[0]))
        else if (channel === 'data:changed') this.postData(conn, args[0] as AppData)
        else if (channel !== 'assistant:event' && channel !== 'github:status' && channel !== 'remote:notify') {
          this.post(conn, { t: 'event', ch: channel, args })
        }
        continue
      }
      if (channel === 'remote:notify' && !conn.client.native) continue
      this.post(conn, { t: 'event', ch: channel, args })
    }
  }

  /** Saved several times a second while Claude works, mostly for things the phone does not show. */
  private postData(conn: Conn, data: AppData): void {
    const slim = this.opts.handlers.phoneData(data)
    // Ignore the time of the last activity when comparing: it moves all the time.
    const key = JSON.stringify(slim, (k, v) => (k === 'lastActiveAt' ? undefined : v))
    if (key === conn.lastData) return
    conn.lastData = key
    this.post(conn, { t: 'event', ch: 'data:changed', args: [slim] })
  }

  /** The phone page only needs to know that a screen changed, a few times a second at most. */
  private markDirty(conn: Conn, id: string): void {
    if (conn.dirty.has(id)) return
    conn.dirty.set(
      id,
      setTimeout(() => {
        conn.dirty.delete(id)
        this.post(conn, { t: 'event', ch: 'session:dirty', args: [id] })
      }, 400)
    )
  }

  clients(): RemoteClient[] {
    return [...this.conns].map((c) => c.client)
  }

  /**
   * Addresses for the buttons of a permission notification, valid for this question only: the
   * notification goes through the ntfy server, so it must never carry the key of the remote access.
   */
  actionUrls(sessionId: string, seq: number): Record<PermissionAnswer, string> {
    const now = Date.now()
    for (const [k, v] of this.actions) if (v.expires < now) this.actions.delete(k)
    const nonce = randomBytes(18).toString('base64url')
    this.actions.set(nonce, { sid: sessionId, seq, expires: now + ACTION_TTL })
    const base = `${this.baseUrl()}/a/${nonce}`
    return { allow: `${base}/allow`, always: `${base}/always`, deny: `${base}/deny` }
  }

  /** Answered elsewhere: the buttons of that question stop working. */
  forgetActions(sessionId: string): void {
    for (const [k, v] of this.actions) if (v.sid === sessionId) this.actions.delete(k)
  }

  isListening(): boolean {
    return Boolean(this.server?.listening)
  }

  baseUrl(): string {
    if (this.customUrl) return this.customUrl
    const host = this.dns || this.ip || 'localhost'
    return `http://${host}:${this.port}`
  }

  private detectTailscale(): Promise<void> {
    const bin = TAILSCALE_BINS.find((b) => existsSync(b))
    const fallback = () => {
      for (const list of Object.values(networkInterfaces())) {
        for (const a of list ?? []) if (a.family === 'IPv4' && allowedAddress(a.address) && a.address !== '127.0.0.1') this.ip = a.address
      }
    }
    if (!bin) {
      fallback()
      return Promise.resolve()
    }
    return new Promise((done) => {
      execFile(bin, ['status', '--json'], { timeout: 4000, maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
        try {
          if (err) throw err
          const st = JSON.parse(out)
          this.tailscaleDown = st.BackendState !== 'Running'
          const self = st.Self ?? {}
          this.dns = String(self.DNSName ?? '').replace(/\.$/, '')
          this.ip = (self.TailscaleIPs ?? []).find((x: string) => x.includes('.')) ?? ''
        } catch {
          fallback()
        }
        done()
      })
    })
  }

  async status(): Promise<RemoteStatus> {
    if (this.enabled) await this.detectTailscale()
    const base = this.baseUrl()
    const k = encodeURIComponent(this.token)
    return {
      enabled: this.enabled,
      listening: this.isListening(),
      error: this.error,
      baseUrl: base,
      https: base.startsWith('https:'),
      tailscale: this.dns,
      tailscaleDown: this.tailscaleDown,
      link: `${base}/?k=${k}`,
      mobileLink: `${base}/m?k=${k}`,
      clients: this.conns.size
    }
  }
}
