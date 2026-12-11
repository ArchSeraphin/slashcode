import { LOCAL_CHANNELS, type Transport } from '@shared/api'
import type { ClientInfo, DictationEvent } from '@shared/types'

/**
 * The window shown on another Mac (SlashCode in client mode) or in a browser: the page comes
 * from the Mac that runs the sessions and talks to it over a WebSocket. Local channels go to
 * SlashCode's client preload when there is one, and fall back to the browser otherwise.
 */
type Listener = (...args: unknown[]) => void

declare global {
  interface Window {
    slashLocal?: Transport
  }
}

export function remoteTransport(): Transport {
  const local = window.slashLocal
  const listeners = new Map<string, Set<Listener>>()
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  let queue: string[] = []
  let ws: WebSocket | null = null
  let open = false
  let connectedOnce = false
  let seq = 0
  let visible: string | null = null

  const emit = (channel: string, args: unknown[]) => listeners.get(channel)?.forEach((cb) => cb(...args))

  const post = (msg: unknown) => {
    const text = JSON.stringify(msg)
    if (open && ws) ws.send(text)
    else queue.push(text)
  }

  function connect(): void {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    const socket = new WebSocket(`${proto}://${location.host}/ws?kind=app${local ? '&native=1' : ''}`)
    ws = socket
    socket.onopen = () => {
      // Back after a cut: what happened meanwhile is missing from the terminals, start afresh.
      if (connectedOnce) {
        location.reload()
        return
      }
      open = true
      connectedOnce = true
      for (const text of queue) socket.send(text)
      queue = []
      socket.send(JSON.stringify({ t: 'send', ch: 'remote:focus', args: [document.hasFocus()] }))
      overlay(false)
    }
    socket.onmessage = (e) => {
      let m: { t: string; id?: number; ok?: boolean; value?: unknown; error?: string; ch?: string; args?: unknown[] }
      try {
        m = JSON.parse(String(e.data))
      } catch {
        return
      }
      if (m.t === 'result') {
        const p = pending.get(m.id!)
        if (!p) return
        pending.delete(m.id!)
        if (m.ok) p.resolve(m.value)
        else p.reject(new Error(m.error))
      } else if (m.t === 'event' && m.ch) {
        if (m.ch === 'remote:notify') notifyHere(m.args?.[0] as Notice)
        else emit(m.ch, m.args ?? [])
      }
    }
    socket.onclose = () => {
      const wasOpen = open
      open = false
      ws = null
      if (!connectedOnce) {
        // Never got in: the server explains why (missing or stale key) on a plain page.
        fetch('/api/ping', { cache: 'no-store' })
          .then((r) => r.status === 401 && location.reload())
          .catch(() => {})
      }
      if (wasOpen || connectedOnce) overlay(true)
      setTimeout(connect, 2000)
    }
  }

  interface Notice {
    title: string
    subtitle: string
    body: string
    sessionId: string
  }

  /** In SlashCode's client window, a macOS notification on this Mac, unless the session is on screen. */
  function notifyHere(n: Notice): void {
    if (!local || !n) return
    if (document.hasFocus() && visible === n.sessionId) return
    local.send('client:notify', n)
  }

  const onFocus = () => post({ t: 'send', ch: 'remote:focus', args: [true] })
  const onBlur = () => post({ t: 'send', ch: 'remote:focus', args: [false] })
  window.addEventListener('focus', onFocus)
  window.addEventListener('blur', onBlur)

  /** What a browser can do in place of the client preload. */
  function browserInvoke(channel: string, args: unknown[]): Promise<unknown> {
    switch (channel) {
      case 'win:state':
        return Promise.resolve({ maximized: false, focused: document.hasFocus() })
      case 'client:info':
        return Promise.resolve<ClientInfo>({ mode: 'browser', server: location.origin })
      case 'client:connect':
        return Promise.resolve('Depuis un navigateur, ouvre directement le lien de l’autre Mac.')
      default:
        void args
        return Promise.resolve(null)
    }
  }

  function browserSend(channel: string, args: unknown[]): void {
    if (channel === 'open:url') window.open(String(args[0]), '_blank', 'noopener')
    if (channel === 'dictation:start') {
      const e: DictationEvent = { type: 'error', code: 'remote', message: 'La dictée n’est disponible que dans l’app SlashCode.' }
      setTimeout(() => emit('dictation:event', [e]), 0)
    }
  }

  connect()

  return {
    invoke(channel, ...args) {
      if (LOCAL_CHANNELS.has(channel)) return local ? local.invoke(channel, ...args) : browserInvoke(channel, args)
      // Paths in a terminal point to the far Mac's files: no links to them here.
      if (channel === 'fs:existing') return Promise.resolve((args[0] as unknown[]).map(() => -1))
      if (channel === 'dialog:folder') {
        alert('Le choix d’un dossier se fait sur le Mac qui fait tourner les sessions. D’ici, utilise « Importer depuis Claude ».')
        return Promise.resolve([])
      }
      const id = ++seq
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject })
        post({ t: 'invoke', id, ch: channel, args })
      })
    },
    send(channel, ...args) {
      if (channel === 'ui:visible') visible = (args[0] as string | null) ?? null
      if (LOCAL_CHANNELS.has(channel)) {
        if (local) local.send(channel, ...args)
        else browserSend(channel, args)
        return
      }
      // Finder and the other apps would open on the far Mac, where nobody sees them.
      if (channel === 'open:finder' || channel === 'open:app' || channel === 'open:path') return
      post({ t: 'send', ch: channel, args })
    },
    on(channel, cb) {
      if (LOCAL_CHANNELS.has(channel)) {
        if (local) return local.on(channel, cb)
        if (channel === 'win:focus') {
          const f = () => cb(true)
          const b = () => cb(false)
          window.addEventListener('focus', f)
          window.addEventListener('blur', b)
          return () => (window.removeEventListener('focus', f), window.removeEventListener('blur', b))
        }
        // dictation:event comes from browserSend
      }
      let set = listeners.get(channel)
      if (!set) listeners.set(channel, (set = new Set()))
      set.add(cb)
      return () => set!.delete(cb)
    }
  }
}

let shade: HTMLDivElement | null = null

/** Covers the window while the link to the other Mac is down. */
function overlay(show: boolean): void {
  if (!show) {
    shade?.remove()
    shade = null
    return
  }
  if (shade) return
  shade = document.createElement('div')
  shade.className = 'remote-shade'
  shade.innerHTML = '<div class="remote-shade-box"><b>Connexion au Mac perdue</b><span>Reconnexion…</span></div>'
  document.body.appendChild(shade)
}
