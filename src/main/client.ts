import { app, BrowserWindow, ipcMain, Notification, shell } from 'electron'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { Dictation } from './dictation'
import { buildMenu } from './menu'
import type { ClientInfo } from '@shared/types'

/**
 * Client mode: this Mac runs no session, its window shows the SlashCode of another Mac (the one
 * at home), reached over Tailscale. Only the window, the microphone and the notifications stay here.
 */
export interface ClientConfig {
  url: string // http(s)://host:port, without the key
  token: string
}

const file = () => join(app.getPath('userData'), 'client.json')

export function readClientConfig(): ClientConfig | null {
  try {
    if (!existsSync(file())) return null
    const c = JSON.parse(readFileSync(file(), 'utf8')) as ClientConfig
    return c.url && c.token ? c : null
  } catch {
    return null
  }
}

export function saveClientConfig(c: ClientConfig | null): void {
  if (c) writeFileSync(file(), JSON.stringify(c, null, 2))
  else if (existsSync(file())) unlinkSync(file())
}

/** Reads the connection link copied from the other Mac: http(s)://host:port/?k=key. */
export function parseLink(link: string): ClientConfig | string {
  let u: URL
  try {
    u = new URL(link.trim())
  } catch {
    return 'Ce n’est pas un lien : copie le « lien de connexion » depuis les paramètres de l’autre Mac.'
  }
  const token = u.searchParams.get('k') ?? ''
  if (!/^https?:$/.test(u.protocol) || !token) return 'Ce lien ne contient pas la clé de connexion.'
  return { url: u.origin, token }
}

/** Checks the link against the other Mac before switching this one over. */
export async function checkServer(c: ClientConfig): Promise<'ok' | string> {
  try {
    const res = await fetch(`${c.url}/api/ping`, {
      headers: { Authorization: `Bearer ${c.token}` },
      signal: AbortSignal.timeout(6000)
    })
    if (res.status === 401) return 'La clé n’est pas (ou plus) valable sur l’autre Mac.'
    if (!res.ok) return `L’autre Mac a répondu ${res.status}.`
    const body = (await res.json().catch(() => ({}))) as { app?: string }
    return body.app === 'SlashCode' ? 'ok' : 'Ce n’est pas un SlashCode qui répond à cette adresse.'
  } catch (err) {
    return `Impossible de joindre l’autre Mac (${(err as Error).message}). Tailscale est-il connecté ?`
  }
}

/** Switches this Mac to client mode (or back to local mode with null), then restarts the app. */
export async function connectTo(link: string | null): Promise<'ok' | string> {
  if (link === null) {
    saveClientConfig(null)
  } else {
    const c = parseLink(link)
    if (typeof c === 'string') return c
    const check = await checkServer(c)
    if (check !== 'ok') return check
    saveClientConfig(c)
  }
  setTimeout(() => {
    app.relaunch()
    app.exit(0)
  }, 300)
  return 'ok'
}

const errorPage = (server: string, reason: string) => `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<style>
  body{margin:0;font:13px Tahoma,'Segoe UI',sans-serif;background:#3a6ea5;display:grid;place-items:center;height:100vh;-webkit-app-region:drag}
  .box{background:#ece9d8;border:1px solid #0a246a;border-radius:8px 8px 0 0;width:440px;box-shadow:0 8px 30px #0006;-webkit-app-region:no-drag}
  .bar{background:linear-gradient(#0a5be0,#0841b8);color:#fff;font-weight:bold;padding:6px 10px;border-radius:7px 7px 0 0}
  .in{padding:16px 18px} p{margin:0 0 10px;line-height:1.45} code{background:#fff;padding:1px 4px;border:1px solid #aaa}
  .row{display:flex;gap:8px;justify-content:flex-end;margin-top:14px}
  button{font:inherit;padding:4px 14px;border:1px solid #003c74;border-radius:3px;background:linear-gradient(#fff,#e3e3db);cursor:pointer}
</style></head><body><div class="box"><div class="bar">SlashCode : connexion impossible</div><div class="in">
<p>Le SlashCode de <code>${server.replace(/[<>&]/g, '')}</code> ne répond pas.</p>
<p>${reason.replace(/[<>&]/g, '')}</p>
<p>Vérifie que Tailscale est connecté sur ce Mac et que SlashCode tourne sur l’autre, avec l’accès à distance activé.</p>
<div class="row"><button onclick="slashLocal.send('client:disconnect')">Revenir en mode local</button>
<button onclick="slashLocal.send('client:retry')" autofocus>Réessayer</button></div></div></div>
<script>setTimeout(()=>slashLocal.send('client:retry'),15000)</script></body></html>`

export function startClient(config: ClientConfig): void {
  let win: BrowserWindow | null = null
  const send = (channel: string, ...args: unknown[]) => {
    if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
  }
  const dictation = new Dictation((e) => send('dictation:event', e))
  const target = `${config.url}/?k=${encodeURIComponent(config.token)}`

  const show = () => {
    if (!win) return create()
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }

  const create = () => {
    win = new BrowserWindow({
      width: 1440,
      height: 900,
      minWidth: 980,
      minHeight: 620,
      frame: false,
      show: false,
      backgroundColor: '#3a6ea5',
      title: 'SlashCode',
      webPreferences: {
        preload: join(__dirname, '../preload/client.js'),
        sandbox: false,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    win.once('ready-to-show', () => win?.show())
    win.on('maximize', () => send('win:maximized', true))
    win.on('unmaximize', () => send('win:maximized', false))
    win.on('focus', () => send('win:focus', true))
    win.on('blur', () => send('win:focus', false))
    win.on('closed', () => {
      win = null
      dictation.cancel()
      app.quit()
    })
    win.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
      if (!isMainFrame || code === -3 || url.startsWith('data:')) return // -3: navigation replaced by another one
      void win?.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(errorPage(config.url, desc)))
      win?.show()
    })
    win.webContents.setWindowOpenHandler(({ url }) => {
      shell.openExternal(url)
      return { action: 'deny' }
    })
    void win.loadURL(target)
  }

  ipcMain.on('win:minimize', () => win?.minimize())
  ipcMain.on('win:maximize', () => (win?.isMaximized() ? win.unmaximize() : win?.maximize()))
  ipcMain.on('win:close', () => win?.close())
  ipcMain.handle('win:state', () => ({ maximized: win?.isMaximized() ?? false, focused: win?.isFocused() ?? false }))
  ipcMain.on('open:url', (_e, url: string) => shell.openExternal(url))
  ipcMain.on('open:notification-settings', () =>
    shell.openExternal('x-apple.systempreferences:com.apple.Notifications-Settings.extension')
  )
  ipcMain.on('dictation:start', (_e, lang: string) => dictation.start(lang))
  ipcMain.on('dictation:stop', () => dictation.stop())
  ipcMain.on('dictation:cancel', () => dictation.cancel())
  ipcMain.handle('client:info', (): ClientInfo => ({ mode: 'client', server: config.url }))
  ipcMain.handle('client:connect', (_e, link: string) => connectTo(link))
  ipcMain.on('client:disconnect', () => void connectTo(null))
  ipcMain.on('client:retry', () => void win?.loadURL(target))
  ipcMain.on('client:notify', (_e, n: { title: string; subtitle: string; body: string; sessionId: string }) => {
    if (!Notification.isSupported()) return
    const note = new Notification({ title: n.title, subtitle: n.subtitle, body: n.body, silent: true })
    note.on('click', () => {
      show()
      send('ui:goto', n.sessionId)
    })
    note.show()
  })

  buildMenu((action) => send('menu', action), [
    { label: `Connecté à ${new URL(config.url).hostname.split('.')[0]}`, enabled: false },
    { label: 'Revenir en mode local', click: () => void connectTo(null) }
  ])
  create()
  app.on('activate', show)
  app.on('window-all-closed', () => app.quit())
}
