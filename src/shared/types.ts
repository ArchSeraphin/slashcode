export type ModelId = 'default' | 'fable' | 'opus' | 'sonnet' | 'haiku'
export type PermissionMode = 'default' | 'acceptEdits' | 'auto' | 'plan' | 'bypassPermissions'
export type Effort = 'default' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export const MODELS: { id: ModelId; label: string; hint: string }[] = [
  { id: 'default', label: 'Par défaut', hint: 'Modèle configuré dans Claude Code' },
  { id: 'fable', label: 'Fable', hint: 'Le plus puissant' },
  { id: 'opus', label: 'Opus', hint: 'Exécution sensible, code' },
  { id: 'sonnet', label: 'Sonnet', hint: 'Rapide et polyvalent' },
  { id: 'haiku', label: 'Haiku', hint: 'Tâches mécaniques' }
]

export const PERMISSIONS: { id: PermissionMode; label: string }[] = [
  { id: 'default', label: 'Par défaut' },
  { id: 'auto', label: 'Auto' },
  { id: 'acceptEdits', label: 'Accepter les modifs' },
  { id: 'plan', label: 'Plan' },
  { id: 'bypassPermissions', label: 'Sans autorisation' }
]

export const EFFORTS: Effort[] = ['default', 'low', 'medium', 'high', 'xhigh', 'max']

export interface Group {
  id: string
  name: string
  collapsed: boolean
}

export interface Project {
  id: string
  name: string
  path: string
  groupId: string | null
  favorite: boolean
  archived: boolean
  color: string
  model: ModelId
  permission: PermissionMode
  createdAt: number
  lastOpenedAt: number
  split?: SplitCount // sessions shown side by side (1 when missing)
}

export type SplitCount = 1 | 2 | 3 | 4

export interface Note {
  id: string
  projectId: string
  title: string
  body: string
  updatedAt: number
}

export interface Task {
  id: string
  projectId: string
  text: string
  done: boolean
  createdAt: number
  doneAt: number | null
  sessionId?: string // the session the assistant handed it to
}

export type Appearance = 'light' | 'dark' | 'system'

// auto: the black console with Royale Noir, the light one with Luna.
export type TerminalTheme = 'auto' | 'xp' | 'luna'

export interface Settings {
  defaultModel: ModelId
  defaultPermission: PermissionMode
  effort: Effort
  claudePath: string
  notifyNative: boolean
  notifySound: boolean
  notifyOnFinish: boolean
  fontSize: number
  terminalTheme: TerminalTheme
  appearance: Appearance
  phoneEnabled: boolean
  phoneProvider: 'bark' | 'ntfy'
  barkServer: string
  barkKey: string
  phoneServer: string
  phoneTopic: string
  phoneWhen: 'away' | 'always'
  dictationLang: string
  notifyCi: boolean
  assistant: boolean // show Slashy, the desktop assistant
  assistantModel: ModelId
  remoteEnabled: boolean // reach this Mac from the iPhone or another Mac, over Tailscale
  remotePort: number
  remoteToken: string // the only key to the remote access: never shown in a notification
  remoteUrl: string // address of this Mac for the other devices; empty: found with Tailscale
}

export interface NotifyTestResult {
  native: boolean
  phone: 'off' | 'ok' | string
}

/** A session known to the app: open (live pty) or closed but resumable. */
export interface SessionRecord {
  id: string // also the Claude Code session id (--session-id / --resume)
  projectId: string
  title: string
  model: ModelId
  permission: PermissionMode
  createdAt: number
  lastActiveAt: number
  open: boolean // was open in a tab (used to restore after a restart)
}

export interface AppData {
  version: 1
  groups: Group[]
  projects: Project[]
  notes: Note[]
  tasks: Task[]
  sessions: SessionRecord[]
  settings: Settings
}

/**
 * starting: pty launched, Claude booting
 * ready: Claude waiting for a first prompt
 * working: Claude is thinking / running tools
 * permission: Claude asks for an authorisation
 * done: Claude finished its turn, your move
 * exited: the process ended
 */
export type LiveStatus = 'starting' | 'ready' | 'working' | 'permission' | 'done' | 'exited'

export interface LiveSession {
  id: string
  projectId: string
  status: LiveStatus
  attention: boolean // needs the user and has not been looked at yet
  message: string
  pid: number
  exitCode: number | null
  startedAt: number
  model: ModelId
  detail: string // permission: the pending tool call; done: start of Claude's last reply
  turnMs: number | null
  contextPercent: number | null // from Claude's status line
  costUsd: number | null
  permissionSeq: number // bumped at each permission request, so a stale answer cannot hit a newer one
}

/** allow: "1. Yes"; always: "2. Yes, and don't ask again…"; deny: Esc. */
export type PermissionAnswer = 'allow' | 'always' | 'deny'

export interface RemoteStatus {
  enabled: boolean
  listening: boolean
  error: string
  baseUrl: string // what the iPhone and the other Mac open
  https: boolean
  tailscaleDown: boolean // installed but disconnected: nobody can reach this Mac
  tailscale: string // MagicDNS name of this Mac, or '' when Tailscale was not found
  link: string // full app, with the key
  mobileLink: string // phone page, with the key
  clients: number
}

/** Where this window runs: on the Mac with the sessions, in another Mac's client, in a browser. */
export interface ClientInfo {
  mode: 'local' | 'client' | 'browser'
  server: string // the Mac the client is connected to
}

export interface UsageWindow {
  percent: number
  resetsAt: number | null // ms
}

/** Plan limits as last reported by any session's status line (they are shared by the whole account). */
export interface Usage {
  fiveHour: UsageWindow | null
  sevenDay: UsageWindow | null
  updatedAt: number
}

export interface HistoryEntry {
  id: string
  title: string
  firstPrompt: string
  updatedAt: number
  sizeKb: number
}

export interface DiscoveredFolder {
  path: string
  name: string
  sessions: number
  lastUsedAt: number
  exists: boolean
  known: boolean
}

export interface LaunchOptions {
  projectId: string
  model?: ModelId
  permission?: PermissionMode
  effort?: Effort
  resumeId?: string
  prompt?: string
  title?: string
  background?: boolean // start without bringing the project on screen
}

export const DICTATION_LANGS: { id: string; label: string }[] = [
  { id: 'fr-FR', label: 'Français' },
  { id: 'en-US', label: 'Anglais (États-Unis)' },
  { id: 'en-GB', label: 'Anglais (Royaume-Uni)' },
  { id: 'es-ES', label: 'Espagnol' },
  { id: 'de-DE', label: 'Allemand' },
  { id: 'it-IT', label: 'Italien' }
]

export type DictationEvent =
  | { type: 'installing' }
  | { type: 'ready'; engine?: string }
  | { type: 'level'; value: number }
  | { type: 'partial'; text: string }
  | { type: 'final'; text: string }
  | { type: 'error'; code: string; message: string }

/** A check, a workflow run or a job, reduced to what the UI draws. */
export type CiState = 'success' | 'failure' | 'pending' | 'neutral'

export interface GhPull {
  number: number
  title: string
  author: string
  branch: string
  draft: boolean
  review: 'approved' | 'changes' | 'required' | null
  checks: CiState | null // null: no checks on this PR
  failing: string[] // names of the failing checks
  url: string
  updatedAt: number
}

export interface GhRun {
  id: number
  workflow: string
  title: string
  branch: string
  event: string
  state: CiState
  running: boolean // queued or in progress
  url: string
  startedAt: number
  updatedAt: number
}

export interface GhJob {
  id: number
  name: string
  state: CiState
  running: boolean
  url: string
  failedSteps: string[]
}

/**
 * no-gh: the GitHub CLI is not installed; no-auth: it is not logged in;
 * no-repo: the folder has no GitHub remote (the panel tab is hidden).
 */
export interface GhStatus {
  state: 'loading' | 'ok' | 'no-gh' | 'no-auth' | 'no-repo' | 'error'
  repo: string // owner/name
  branch: string // the local branch checked out in the folder
  prs: GhPull[]
  runs: GhRun[]
  error: string
  updatedAt: number
}

export const ATTENTION_STATUSES: LiveStatus[] = ['permission', 'done']

/* ---------------- assistant ---------------- */

/** One line of the conversation with Slashy, as shown in its balloon. */
export type AssistantItem =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string }
  | { kind: 'action'; text: string; sessionId?: string } // a tool call, in plain words
  | { kind: 'notice'; text: string; sessionId?: string } // SlashCode telling Slashy about a session
  | { kind: 'error'; text: string }

export type AssistantEvent =
  | { type: 'item'; item: AssistantItem }
  | { type: 'busy'; busy: boolean }
  | { type: 'reset' }

export interface AssistantState {
  items: AssistantItem[]
  busy: boolean
}

/** Changes the assistant asks of the renderer, which owns the app data. */
export type AssistantCall =
  | { name: 'start_session'; projectId: string; prompt: string; title?: string; model?: ModelId; taskId?: string }
  | { name: 'send_to_session'; sessionId: string; text: string; submit: boolean }
  | { name: 'resume_session'; sessionId: string }
  | { name: 'add_tasks'; projectId: string; texts: string[] }
  | { name: 'complete_task'; taskId: string; done: boolean }
  | { name: 'show'; projectId?: string; sessionId?: string }
