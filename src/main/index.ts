import { app, BrowserWindow, dialog, ipcMain, nativeImage, Notification, powerMonitor, shell } from 'electron'
import { execFile } from 'child_process'
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { extname, join } from 'path'
import { newToken, Store } from './store'
import { SessionManager } from './sessions'
import { Dictation } from './dictation'
import { discoverFolders, encodeProjectDir, lastReply, listHistory } from './history'
import { pushPhone } from './push'
import { ciPrompt, fetchJobs, GitHubWatcher, prPrompt, rerun } from './github'
import { Assistant } from './assistant'
import { buildMenu } from './menu'
import { RemoteServer, type RemoteClient } from './remote'
import { ScreenMirror } from './screen'
import { connectTo, readClientConfig, startClient } from './client'
import { LOCAL_CHANNELS } from '@shared/api'
import mobileHtml from './mobile.html?raw'
import mobileWorker from './mobile-sw.js?raw'
import type {
  AppData,
  AssistantCall,
  ClientInfo,
  GhRun,
  LaunchOptions,
  LiveSession,
  NotifyTestResult,
  PermissionAnswer,
  Settings,
  Usage
} from '@shared/types'

app.setName('SlashCode')
// Lets tests run against a throwaway data folder.
if (process.env.SLASHCODE_USERDATA) app.setPath('userData', process.env.SLASHCODE_USERDATA)

let win: BrowserWindow | null = null

// Sessions keep writing while the window is gone (hidden, or torn down on quit).
function sendLocal(channel: string, ...args: unknown[]): void {
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, ...args)
}

/** To this Mac's window and to the windows connected from afar (the iPhone, the other Mac). */
function send(channel: string, ...args: unknown[]): void {
  sendLocal(channel, ...args)
  remote.broadcast(channel, args)
}
let store: Store
let quitting = false
let asking = false // the « quit? » dialog is open
// What the user is looking at right now, to avoid notifying about it.
let visibleSessionId: string | null = null
// The project whose GitHub tab can be on screen, polled more often than the others.
let visibleProjectId: string | null = null

const sessions = new SessionManager({
  onData(id, data) {
    send('session:data', id, data)
    screens.feed(id, data)
  },
  onResize(id, cols, rows) {
    screens.resize(id, cols, rows)
  },
  onUpdate(info) {
    send('session:update', info)
    refreshBadge()
    if (info.status === 'exited' && assistant.isAgent(info.id)) agentExited(info)
  },
  onHook(info, event, payload) {
    if (info.status !== 'permission') remote.forgetActions(info.id)
    if (info.status === 'permission' || (info.status === 'done' && event === 'Stop')) notify(info, payload)
    if (assistant.isAgent(info.id)) followAgent(info, event, payload)
  },
  onUsage(next) {
    usage = next
    try {
      writeFileSync(usageFile(), JSON.stringify(next))
    } catch {
      // only a cache for the next launch
    }
    send('usage:update', next)
  }
})

const screens = new ScreenMirror(sessions)

const remote = new RemoteServer({
  staticRoot: join(__dirname, '../renderer'),
  mobileHtml,
  mobileWorker,
  icon: join(__dirname, '../../build/icon.png'),
  handlers: {
    invoke(channel, client, args) {
      const fn = invokers.get(channel)
      if (!fn || LOCAL_CHANNELS.has(channel) || MAC_ONLY.has(channel)) {
        return Promise.reject(new Error('Indisponible à distance.'))
      }
      return Promise.resolve(fn({ remote: client }, ...args))
    },
    send(channel, client, args) {
      const fn = listeners.get(channel)
      if (fn && !LOCAL_CHANNELS.has(channel) && !MAC_ONLY.has(channel)) fn({ remote: client }, ...args)
    },
    action: (id, seq, choice) => answer(id, choice, seq),
    closed: (client) => sessions.releaseFit(client.id),
    phoneData
  }
})

/** The app data as the iPhone page needs it: a few KB instead of the notes, the tasks and the closed sessions. */
function phoneData(data: AppData): unknown {
  const live = new Set(sessions.list().map((l) => l.id))
  return {
    projects: data.projects.map(({ id, name, color, archived, lastOpenedAt }) => ({ id, name, color, archived, lastOpenedAt })),
    sessions: data.sessions
      .filter((s) => s.open || live.has(s.id))
      .map(({ id, projectId, title, open, lastActiveAt }) => ({ id, projectId, title, open, lastActiveAt }))
  }
}

function answer(id: string, choice: PermissionAnswer, seq?: number): boolean {
  const ok = sessions.answer(id, choice, seq)
  if (ok) remote.forgetActions(id)
  return ok
}

const dictation = new Dictation((e) => sendLocal('dictation:event', e))

// Changes asked by the assistant are made by the renderer, which owns the app data.
let callSeq = 0
const pendingCalls = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()

function callRenderer(call: AssistantCall): Promise<unknown> {
  if (!win || win.isDestroyed()) return Promise.reject(new Error('La fenêtre de SlashCode est fermée.'))
  const id = ++callSeq
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingCalls.delete(id)
      reject(new Error('SlashCode ne répond pas.'))
    }, 15_000)
    pendingCalls.set(id, {
      resolve: (v) => (clearTimeout(timer), resolve(v)),
      reject: (e) => (clearTimeout(timer), reject(e))
    })
    sendLocal('assistant:call', id, call)
  })
}

const assistant = new Assistant({
  data: () => store.data,
  live: () => sessions.list(),
  workDir: join(app.getPath('userData'), 'assistant'),
  mcp: () => sessions.mcpEndpoint(),
  call: callRenderer,
  lastReply: (path, id, max) => lastReply(transcriptPath(path, id), max),
  emit: (e) => send('assistant:event', e)
})
sessions.setMcpHandler((msg) => assistant.handleMcp(msg))

function agentExited(info: LiveSession): void {
  const record = store.data.sessions.find((s) => s.id === info.id)
  const name = `« ${record?.title ?? 'Session'} »`
  assistant.notice(
    `${name} s’est arrêtée${info.exitCode ? ` (code ${info.exitCode})` : ''}.`,
    info.id,
    `La session ${name} (id ${info.id}, projet « ${projectOf(info)?.name ?? ''} ») s'est arrêtée (code ${info.exitCode}). ` +
      `Si son travail n'était pas fini, reprends-la avec resume_session.`
  )
}

/** Tells the assistant how the sessions it started are doing, so it can chain the next task. */
function followAgent(info: LiveSession, event: string, payload: Record<string, unknown>): void {
  const record = store.data.sessions.find((s) => s.id === info.id)
  const name = `« ${record?.title ?? 'Session'} »`
  if (info.status === 'permission') {
    assistant.notice(`${name} demande une autorisation.`, info.id, null)
    return
  }
  if (info.status !== 'done' || event !== 'Stop') return
  // The transcript is written right after the Stop hook fires, so give it a moment.
  setTimeout(() => {
    const reply = typeof payload.transcript_path === 'string' ? lastReply(payload.transcript_path, 600) : ''
    const project = projectOf(info)?.name ?? ''
    assistant.notice(
      `${name} a fini son tour.`,
      info.id,
      `La session ${name} (id ${info.id}, projet « ${project} ») a fini son tour. Début de sa réponse : ${reply || '(vide)'}`
    )
  }, 700)
}

// Plan limits only arrive while a session runs, so keep the last ones for the next launch.
let usage: Usage | null = null
const usageFile = () => join(app.getPath('userData'), 'usage.json')

function loadUsage(): void {
  try {
    usage = JSON.parse(readFileSync(usageFile(), 'utf8'))
  } catch {
    usage = null
  }
}

function projectOf(info: LiveSession) {
  return store.data.projects.find((p) => p.id === info.projectId)
}

let screenLocked = false
const AWAY_IDLE_SECONDS = 120

/** Away from the Mac: screen locked, or no keyboard/mouse activity for two minutes. */
function isAway(): boolean {
  return screenLocked || powerMonitor.getSystemIdleTime() >= AWAY_IDLE_SECONDS
}

function showNative(title: string, subtitle: string | undefined, body: string, onClick?: () => void): boolean {
  if (!Notification.isSupported()) return false
  const n = new Notification({ title, subtitle, body, silent: true })
  n.on('click', () => {
    showWindow()
    onClick?.()
  })
  n.show()
  return true
}

function formatDuration(ms: number | null): string {
  if (!ms || ms < 1000) return ''
  const sec = Math.round(ms / 1000)
  if (sec < 60) return `${sec} s`
  const min = Math.floor(sec / 60)
  return min < 60 ? `${min} min ${String(sec % 60).padStart(2, '0')} s` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`
}

const MODEL_LABEL: Record<string, string> = { default: '', fable: 'Fable', opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' }

/** Someone is looking at this session in a window connected from afar. */
function watchedRemotely(sessionId: string): boolean {
  return remote.clients().some((c) => c.kind === 'app' && c.focused && c.visible === sessionId)
}

/** The other Mac's window has the focus: the user is in front of it, not away. */
function activeRemotely(): boolean {
  return remote.clients().some((c) => c.kind === 'app' && c.focused)
}

function notify(info: LiveSession, payload: Record<string, unknown>): void {
  const settings = store.data.settings
  if (info.status === 'done' && !settings.notifyOnFinish) return
  const away = isAway() && !activeRemotely()
  const looking = (!isAway() && win?.isFocused() && visibleSessionId === info.id) || watchedRemotely(info.id)
  if (looking) {
    sessions.acknowledge(info.id)
    return
  }
  const project = projectOf(info)
  const record = store.data.sessions.find((s) => s.id === info.id)
  const title = project ? project.name : 'SlashCode'
  const subtitle = record?.title ?? ''
  const permission = info.status === 'permission'

  // The transcript is written right after the Stop hook fires, so give it a moment.
  setTimeout(
    () => {
      const meta = [MODEL_LABEL[info.model], formatDuration(info.turnMs)].filter(Boolean).join(' · ')
      let body: string
      if (permission) {
        body = info.message + (info.detail ? `\n${info.detail}` : '')
      } else {
        const reply = typeof payload.transcript_path === 'string' ? lastReply(payload.transcript_path) : ''
        body = (reply || 'Claude a terminé, à toi de jouer.') + (meta ? `\n${meta}` : '')
      }
      send('ui:balloon', { ...info, detail: body })
      if (settings.notifyNative) {
        showNative(title, subtitle, body, () => sendLocal('ui:goto', info.id))
        remote.broadcast('remote:notify', [{ title, subtitle, body, sessionId: info.id }])
      }
      if (settings.phoneEnabled && (settings.phoneWhen === 'always' || away)) {
        const reachable = remote.isListening()
        void pushPhone(settings, {
          kind: permission ? 'permission' : 'done',
          title,
          subtitle,
          body,
          group: title,
          click: reachable ? `${remote.baseUrl()}/m#s=${info.id}` : undefined,
          // The notification shown to the phone is for this very question, still the current one.
          actions: reachable && permission ? remote.actionUrls(info.id, info.permissionSeq) : undefined
        })
      }
    },
    permission ? 0 : 700
  )
}

const github = new GitHubWatcher({
  pathOf: (id) => store.data.projects.find((p) => p.id === id)?.path ?? null,
  watched: () => ({
    visible: visibleProjectId,
    background: [...new Set(sessions.list().filter((s) => s.status !== 'exited').map((s) => s.projectId))]
  }),
  onStatus: (id, status) => send('github:status', id, status),
  onFinished: notifyRun
})

const RUN_VERDICT: Record<string, string> = { success: 'CI réussie', failure: 'CI en échec', neutral: 'CI annulée' }

function notifyRun(projectId: string, run: GhRun): void {
  const settings = store.data.settings
  if (!settings.notifyCi) return
  const project = store.data.projects.find((p) => p.id === projectId)
  const title = project?.name ?? 'SlashCode'
  const subtitle = `${RUN_VERDICT[run.state] ?? 'CI terminée'} · ${run.workflow}`
  const body = `${run.title}\n${run.branch}`
  send('github:finished', projectId, run)
  const away = isAway()
  const looking = !away && win?.isFocused() && visibleProjectId === projectId
  if (settings.notifyNative && !looking) showNative(title, subtitle, body, () => sendLocal('ui:github', projectId))
  if (settings.phoneEnabled && (settings.phoneWhen === 'always' || away)) {
    void pushPhone(settings, { kind: 'done', title, subtitle, body, group: title })
  }
}

function refreshBadge(): void {
  const count = sessions.list().filter((s) => s.attention).length
  if (process.platform === 'darwin') app.dock?.setBadge(count ? String(count) : '')
}

function showWindow(): void {
  if (!win) createWindow()
  if (win?.isMinimized()) win.restore()
  win?.show()
  win?.focus()
}

function quit(): void {
  quitting = true
  store.flush()
  void remote.stop()
  dictation.cancel()
  assistant.kill()
  sessions.killAll()
  app.quit()
}

function createWindow(): void {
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
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  win.once('ready-to-show', () => win?.show())
  win.on('maximize', () => send('win:maximized', true))
  win.on('unmaximize', () => send('win:maximized', false))
  win.on('focus', () => {
    send('win:focus', true)
    if (!visibleSessionId) return
    sessions.acknowledge(visibleSessionId)
    sessions.takeBack(visibleSessionId)
  })
  win.on('blur', () => send('win:focus', false))
  win.on('closed', () => (win = null))
  win.on('close', (e) => {
    if (quitting) return
    const running = sessions.runningCount()
    if (running === 0) return quit()
    e.preventDefault()
    if (asking) return
    asking = true
    // Never the synchronous dialog: it freezes the sessions and the remote access until it is answered.
    void dialog
      .showMessageBox(win!, {
        type: 'warning',
        buttons: ['Garder en arrière-plan', 'Quitter', 'Annuler'],
        defaultId: 0,
        cancelId: 2,
        title: 'Fermer SlashCode',
        message: `${running} session${running > 1 ? 's' : ''} Claude en cours.`,
        detail:
          'En arrière-plan, les sessions continuent et les notifications arrivent toujours (clic sur l’icône du Dock pour revenir). ' +
          'Si tu quittes, elles seront arrêtées et tu pourras les reprendre au prochain lancement.'
      })
      .then(({ response }) => {
        if (response === 0) win?.hide()
        if (response === 1) quit()
      })
      .finally(() => (asking = false))
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })

  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
}

function transcriptPath(cwd: string, id: string): string {
  return join(homedir(), '.claude', 'projects', encodeProjectDir(cwd), id + '.jsonl')
}

function transcriptTitle(cwd: string, id: string): string | null {
  const file = transcriptPath(cwd, id)
  if (!existsSync(file)) return null
  // Titles are rewritten as the conversation goes, so the newest one sits near the end.
  const size = statSync(file).size
  const fd = openSync(file, 'r')
  const len = Math.min(size, 256 * 1024)
  const buf = Buffer.alloc(len)
  readSync(fd, buf, 0, len, size - len)
  closeSync(fd)
  const text = buf.toString('utf8')
  let title: string | null = null
  for (const m of text.matchAll(/"(?:customTitle|aiTitle)":"((?:[^"\\]|\\.)*)"/g)) title = m[1]
  if (!title) return null
  try {
    return JSON.parse('"' + title + '"')
  } catch {
    return title
  }
}

function pollTitles(): void {
  for (const live of sessions.list()) {
    const record = store.data.sessions.find((s) => s.id === live.id)
    const project = store.data.projects.find((p) => p.id === live.projectId)
    if (!record || !project) continue
    const title = transcriptTitle(project.path, live.id)
    if (title && title !== record.title) send('session:title', live.id, title)
  }
}

/** Who is asking: this Mac's own window, or a window connected from afar. */
interface Ctx {
  remote: RemoteClient | null
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handler = (ctx: Ctx, ...args: any[]) => unknown

const invokers = new Map<string, Handler>()
const listeners = new Map<string, Handler>()
// Only this Mac's window may use these: they act on its screen, or answer the assistant.
const MAC_ONLY = new Set(['dialog:folder', 'open:finder', 'open:app', 'assistant:reply', 'open:url', 'open:path', 'fs:existing'])

function handle(channel: string, fn: Handler): void {
  invokers.set(channel, fn)
  ipcMain.handle(channel, (_e, ...args) => fn({ remote: null }, ...args))
}

function listen(channel: string, fn: Handler): void {
  listeners.set(channel, fn)
  ipcMain.on(channel, (_e, ...args) => fn({ remote: null }, ...args))
}

/** A path from a terminal, with ~ expanded; null when it is not absolute. */
function localPath(p: unknown): string | null {
  if (typeof p !== 'string' || p.length > 4096) return null
  const full = p.startsWith('~/') ? join(homedir(), p.slice(2)) : p
  return full.startsWith('/') ? full : null
}

/** For each group of forms of a path in a terminal, the index of the first one that exists, or -1. */
function existingForms(groups: unknown): number[] {
  if (!Array.isArray(groups)) return []
  return groups.slice(0, 50).map((forms) => {
    if (!Array.isArray(forms)) return -1
    return forms.slice(0, 20).findIndex((f) => {
      const p = localPath(f)
      return p !== null && existsSync(p)
    })
  })
}

// Files that would run something when opened: they are shown in the Finder instead.
const RUNNABLE = new Set([
  '.app', '.command', '.sh', '.zsh', '.bash', '.tool', '.terminal', '.pkg', '.mpkg', '.scpt', '.scptd',
  '.applescript', '.workflow', '.action', '.jar', '.webloc', '.inetloc', '.fileloc', '.url', '.prefpane',
  '.dylib', '.kext', '.plugin', '.bundle', '.osax', '.mobileconfig', '.saver', '.qlgenerator'
])

/** Opens a path clicked in a terminal: a file with its app, a folder in the Finder. */
function openPath(raw: unknown, reveal: unknown): void {
  const p = localPath(raw)
  if (!p || !existsSync(p)) return
  let runnable = RUNNABLE.has(extname(p).toLowerCase())
  try {
    const st = statSync(p)
    if (st.isFile() && st.mode & 0o111) runnable = true
  } catch {
    return
  }
  if (reveal === true || runnable) shell.showItemInFolder(p)
  else void shell.openPath(p)
}

const remoteKeys = (s: Settings) => [s.remoteEnabled, s.remotePort, s.remoteToken, s.remoteUrl].join('|')

/** Saves the app data and hands it to every other window, which would otherwise save a stale copy. */
function saveData(data: AppData, from: RemoteClient | null): void {
  const before = remoteKeys(store.data.settings)
  store.replace(data)
  if (from) sendLocal('data:changed', data)
  remote.broadcast('data:changed', [data], from ?? undefined)
  if (remoteKeys(data.settings) !== before) void remote.apply(data.settings)
}

/** A change made here, in the main process: every window gets it. */
function changeSettings(patch: Partial<Settings>): void {
  const data = { ...store.data, settings: { ...store.data.settings, ...patch } }
  store.replace(data)
  send('data:changed', data)
}

function registerIpc(): void {
  handle('data:load', (ctx) => (ctx.remote?.kind === 'mobile' ? phoneData(store.data) : store.data))
  listen('data:save', (ctx, data: AppData) => {
    // The phone only holds a part of the data: it must never replace the whole.
    if (ctx.remote?.kind !== 'mobile') saveData(data, ctx.remote)
  })

  handle('session:spawn', (_c, opts: LaunchOptions & { id: string; cols: number; rows: number }) => {
    const project = store.data.projects.find((p) => p.id === opts.projectId)
    if (!project) throw new Error('Projet introuvable')
    const s = store.data.settings
    screens.drop(opts.id)
    return sessions.spawn({
      id: opts.id,
      projectId: project.id,
      cwd: project.path,
      claudePath: s.claudePath,
      model: opts.model ?? project.model,
      permission: opts.permission ?? project.permission,
      effort: opts.effort ?? s.effort,
      // A session closed before its first prompt has no transcript: start it fresh with the same id.
      resume: Boolean(opts.resumeId) && existsSync(transcriptPath(project.path, opts.id)),
      prompt: opts.prompt,
      trustFolder: Boolean(opts.background),
      cols: opts.cols,
      rows: opts.rows
    })
  })
  listen('session:write', (ctx, id: string, data: string) => sessions.write(id, data, ctx.remote?.kind === 'mobile'))
  listen('session:resize', (ctx, id: string, cols: number, rows: number) => {
    const inFront = ctx.remote ? ctx.remote.focused : Boolean(win?.isFocused()) && !isAway()
    sessions.resize(id, cols, rows, inFront)
  })
  handle('session:buffer', (_c, id: string) => sessions.buffer(id))
  handle('session:list', () => sessions.list())
  handle('session:answer', (_c, id: string, choice: PermissionAnswer) => answer(id, choice))
  handle('usage:get', () => usage)
  listen('session:kill', (_c, id: string) => {
    sessions.kill(id)
    screens.drop(id)
    refreshBadge()
  })
  listen('session:ack', (_c, id: string) => sessions.acknowledge(id))
  listen('ui:visible', (ctx, id: string | null) => {
    if (ctx.remote) {
      ctx.remote.visible = id
      return
    }
    visibleSessionId = id
    if (id && win?.isFocused()) sessions.acknowledge(id)
  })

  // What the iPhone page and the other Mac need on top of the window's own channels.
  listen('remote:focus', (ctx, focused: boolean) => {
    if (!ctx.remote) return
    ctx.remote.focused = Boolean(focused)
    if (focused && ctx.remote.visible) sessions.acknowledge(ctx.remote.visible)
  })
  handle('remote:screen', (_c, id: string) => screens.text(id, 120))
  handle('remote:ping', () => true)
  // A message from the phone, with an answer: it keeps the text when the connection was dead.
  handle('remote:type', async (_c, id: string, text: string) => {
    if (!sessions.write(id, `\x1b[200~${text}\x1b[201~`, true)) return false
    await new Promise((r) => setTimeout(r, 120))
    return sessions.write(id, '\r', true)
  })
  // The phone shows this session (or none): its terminal takes the width of the phone meanwhile.
  handle('remote:fit', (ctx, id: string | null, cols: number) => {
    if (ctx.remote?.kind !== 'mobile') return 0
    sessions.releaseFit(ctx.remote.id)
    return id ? sessions.fitTo(id, ctx.remote.id, cols) : 0
  })
  handle('remote:start', async (_c, projectId: string, prompt: string) => {
    if (!store.data.projects.some((p) => p.id === projectId)) throw new Error('Projet introuvable.')
    if (!String(prompt ?? '').trim()) throw new Error('Écris ce que Claude doit faire.')
    return callRenderer({ name: 'start_session', projectId, prompt: String(prompt).trim() })
  })
  handle('remote:resume', (_c, sessionId: string) => callRenderer({ name: 'resume_session', sessionId }))
  handle('remote:status', () => remote.status())
  handle('remote:new-token', async () => {
    changeSettings({ remoteToken: newToken() })
    await remote.apply(store.data.settings)
    return remote.status()
  })
  handle('remote:send-link', async () => {
    const s = store.data.settings
    if (!remote.isListening()) return 'Active d’abord l’accès à distance.'
    if (!s.phoneEnabled) return 'Active d’abord les notifications sur l’iPhone, plus haut.'
    const st = await remote.status()
    return pushPhone(s, {
      kind: 'test',
      title: 'SlashCode',
      subtitle: 'Accès à distance',
      body: 'Touche cette notification pour ouvrir SlashCode sur cet iPhone, puis ajoute la page à l’écran d’accueil.',
      group: 'SlashCode',
      click: st.mobileLink
    })
  })
  handle('client:info', (): ClientInfo => ({ mode: 'local', server: '' }))
  handle('client:connect', (_c, link: string) => connectTo(link))

  listen('dictation:start', (_c, lang: string) => dictation.start(lang))
  listen('dictation:stop', () => dictation.stop())
  listen('dictation:cancel', () => dictation.cancel())

  handle('assistant:state', () => assistant.state())
  listen('assistant:send', (_c, text: string, context: string) => assistant.send(text, context))
  listen('assistant:interrupt', () => assistant.interrupt())
  listen('assistant:reset', () => assistant.reset())
  listen('assistant:reply', (_c, id: number, ok: boolean, value: unknown) => {
    const call = pendingCalls.get(id)
    if (!call) return
    pendingCalls.delete(id)
    if (ok) call.resolve(value)
    else call.reject(new Error(String(value)))
  })

  handle('github:all', () => github.all())
  listen('github:watch', (_c, projectId: string | null) => {
    visibleProjectId = projectId
    if (projectId) github.touch(projectId)
  })
  const pathOf = (projectId: string) => {
    const p = store.data.projects.find((x) => x.id === projectId)
    if (!p) throw new Error('Projet introuvable')
    return p.path
  }
  handle('github:refresh', (_c, projectId: string) => github.refresh(projectId))
  handle('github:jobs', (_c, projectId: string, runId: number) => fetchJobs(pathOf(projectId), runId))
  handle('github:rerun', async (_c, projectId: string, run: GhRun) => {
    await rerun(pathOf(projectId), run)
    github.later(projectId)
  })
  handle('github:ci-prompt', (_c, projectId: string, runId: number) => ciPrompt(pathOf(projectId), runId))
  handle('github:pr-prompt', (_c, projectId: string, num: number) => prPrompt(pathOf(projectId), num))

  handle('history:list', (_c, path: string) => listHistory(path))
  handle('history:discover', () => discoverFolders(new Set(store.data.projects.map((p) => p.path))))

  handle('dialog:folder', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Choisir un dossier de travail',
      buttonLabel: 'Ajouter',
      properties: ['openDirectory', 'createDirectory', 'multiSelections']
    })
    return r.canceled ? [] : r.filePaths
  })
  handle('fs:exists', (_c, path: string) => existsSync(path))
  listen('open:finder', (_c, path: string) => shell.openPath(path))
  handle('fs:existing', (_c, groups: unknown) => existingForms(groups))
  listen('open:path', (_c, path: string, reveal: boolean) => openPath(path, reveal))
  listen('open:app', (_c, appName: string, path: string) => {
    execFile('open', ['-a', appName, path], (err) => {
      if (err) dialog.showErrorBox('Ouverture impossible', `${appName} n'a pas pu ouvrir ce dossier.`)
    })
  })
  listen('open:url', (_c, url: string) => shell.openExternal(url))
  listen('open:notification-settings', () =>
    shell.openExternal('x-apple.systempreferences:com.apple.Notifications-Settings.extension')
  )
  handle('notify:test', async (_c, phone: boolean): Promise<NotifyTestResult> => {
    const native = showNative('SlashCode', 'Notification de test', 'Les notifications fonctionnent sur ce Mac.')
    const result = phone
      ? await pushPhone(store.data.settings, {
          kind: 'test',
          title: 'SlashCode',
          subtitle: 'Notification de test',
          body: 'Les notifications arrivent bien sur ton iPhone.',
          group: 'SlashCode'
        })
      : 'off'
    return { native, phone: result }
  })

  listen('win:minimize', () => win?.minimize())
  listen('win:maximize', () => (win?.isMaximized() ? win.unmaximize() : win?.maximize()))
  listen('win:close', () => win?.close())
  handle('win:state', () => ({ maximized: win?.isMaximized() ?? false, focused: win?.isFocused() ?? false }))
}

app.whenReady().then(async () => {
  // This Mac may only show the SlashCode of another one (the Mac at home).
  const client = readClientConfig()
  if (client) return startClient(client)
  store = new Store()
  loadUsage()
  await sessions.start()
  registerIpc()
  buildMenu((action) => sendLocal('menu', action))
  void remote.apply(store.data.settings)
  if (process.platform === 'darwin') {
    const icon = join(__dirname, '../../build/icon.png')
    if (existsSync(icon)) app.dock?.setIcon(nativeImage.createFromPath(icon))
  }
  powerMonitor.on('lock-screen', () => (screenLocked = true))
  powerMonitor.on('unlock-screen', () => (screenLocked = false))
  createWindow()
  setInterval(pollTitles, 12_000).unref()
  github.start()
  app.on('activate', showWindow)
})

// Cmd+Q closes the window first, so its close handler asks for confirmation.
app.on('window-all-closed', () => {
  if (quitting || readClientConfig()) app.quit()
})
