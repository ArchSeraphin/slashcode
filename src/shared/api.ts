import type {
  AppData,
  AssistantCall,
  AssistantEvent,
  AssistantState,
  ClientInfo,
  DictationEvent,
  DiscoveredFolder,
  GhJob,
  GhRun,
  GhStatus,
  HistoryEntry,
  LaunchOptions,
  LiveSession,
  NotifyTestResult,
  PermissionAnswer,
  RemoteStatus,
  Usage
} from './types'

/**
 * How the renderer reaches a main process: Electron's IPC on the Mac that runs the sessions,
 * a WebSocket from another Mac or a browser. The API below is the same in both cases.
 */
export interface Transport {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  send(channel: string, ...args: unknown[]): void
  on(channel: string, cb: (...args: unknown[]) => void): () => void
}

/**
 * Channels answered by the machine the window runs on, even when the sessions live on
 * another Mac: the window itself, the microphone, the browser, the native notifications.
 */
export const LOCAL_CHANNELS = new Set([
  'win:minimize',
  'win:maximize',
  'win:close',
  'win:state',
  'win:maximized',
  'win:focus',
  'menu',
  'open:url',
  'open:notification-settings',
  'dictation:start',
  'dictation:stop',
  'dictation:cancel',
  'dictation:event',
  'client:info',
  'client:connect',
  'client:disconnect',
  'client:retry',
  'client:notify',
  'ui:goto'
])

/** Events the main process passes on to remote windows (the others stay on the Mac's own window). */
export const REMOTE_EVENTS = new Set([
  'session:data',
  'session:update',
  'session:title',
  'usage:update',
  'ui:balloon',
  'assistant:event',
  'github:status',
  'github:finished',
  'data:changed',
  'remote:notify'
])

export function makeApi(t: Transport, pathForFile: (file: File) => string) {
  const on =
    <T extends unknown[]>(channel: string) =>
    (cb: (...args: T) => void): (() => void) =>
      t.on(channel, (...args) => cb(...(args as T)))
  const invoke =
    <R, A extends unknown[] = []>(channel: string) =>
    (...args: A): Promise<R> =>
      t.invoke(channel, ...args) as Promise<R>
  const send =
    <A extends unknown[] = []>(channel: string) =>
    (...args: A): void =>
      t.send(channel, ...args)

  return {
    loadData: invoke<AppData>('data:load'),
    saveData: send<[AppData]>('data:save'),
    onDataChanged: on<[AppData]>('data:changed'),

    spawn: invoke<LiveSession, [LaunchOptions & { id: string; cols: number; rows: number }]>('session:spawn'),
    write: send<[string, string]>('session:write'),
    resize: send<[string, number, number]>('session:resize'),
    buffer: invoke<string, [string]>('session:buffer'),
    listLive: invoke<LiveSession[]>('session:list'),
    answer: invoke<boolean, [string, PermissionAnswer]>('session:answer'),
    usage: invoke<Usage | null>('usage:get'),
    kill: send<[string]>('session:kill'),
    ack: send<[string]>('session:ack'),
    setVisible: send<[string | null]>('ui:visible'),

    dictationStart: send<[string]>('dictation:start'),
    dictationStop: send('dictation:stop'),
    dictationCancel: send('dictation:cancel'),
    onDictation: on<[DictationEvent]>('dictation:event'),

    assistantState: invoke<AssistantState>('assistant:state'),
    assistantSend: send<[string, string]>('assistant:send'),
    assistantInterrupt: send('assistant:interrupt'),
    assistantReset: send('assistant:reset'),
    assistantReply: send<[number, boolean, unknown]>('assistant:reply'),
    onAssistant: on<[AssistantEvent]>('assistant:event'),
    onAssistantCall: on<[number, AssistantCall]>('assistant:call'),

    githubAll: invoke<Record<string, GhStatus>>('github:all'),
    githubWatch: send<[string | null]>('github:watch'),
    githubRefresh: invoke<GhStatus, [string]>('github:refresh'),
    githubJobs: invoke<GhJob[], [string, number]>('github:jobs'),
    githubRerun: invoke<void, [string, GhRun]>('github:rerun'),
    githubCiPrompt: invoke<string, [string, number]>('github:ci-prompt'),
    githubPrPrompt: invoke<string, [string, number]>('github:pr-prompt'),
    onGithub: on<[string, GhStatus]>('github:status'),
    onGithubFinished: on<[string, GhRun]>('github:finished'),
    onGithubGoto: on<[string]>('ui:github'),

    history: invoke<HistoryEntry[], [string]>('history:list'),
    discover: invoke<DiscoveredFolder[]>('history:discover'),

    pickFolders: invoke<string[]>('dialog:folder'),
    exists: invoke<boolean, [string]>('fs:exists'),
    pathForFile,
    openFinder: send<[string]>('open:finder'),
    openApp: send<[string, string]>('open:app'),
    openUrl: send<[string]>('open:url'),
    existingPaths: invoke<number[], [string[][]]>('fs:existing'),
    openPath: send<[string, boolean]>('open:path'),
    openNotificationSettings: send('open:notification-settings'),
    testNotify: invoke<NotifyTestResult, [boolean]>('notify:test'),

    remoteStatus: invoke<RemoteStatus>('remote:status'),
    remoteNewToken: invoke<RemoteStatus>('remote:new-token'),
    remoteSendLink: invoke<'ok' | string>('remote:send-link'),
    clientInfo: invoke<ClientInfo>('client:info'),
    clientConnect: invoke<'ok' | string, [string]>('client:connect'),
    clientDisconnect: send('client:disconnect'),

    minimize: send('win:minimize'),
    maximize: send('win:maximize'),
    close: send('win:close'),
    winState: invoke<{ maximized: boolean; focused: boolean }>('win:state'),

    onData: on<[string, string]>('session:data'),
    onUpdate: on<[LiveSession]>('session:update'),
    onTitle: on<[string, string]>('session:title'),
    onUsage: on<[Usage]>('usage:update'),
    onBalloon: on<[LiveSession]>('ui:balloon'),
    onGoto: on<[string]>('ui:goto'),
    onMenu: on<[string]>('menu'),
    onMaximized: on<[boolean]>('win:maximized'),
    onFocus: on<[boolean]>('win:focus')
  }
}

export type Api = ReturnType<typeof makeApi>
