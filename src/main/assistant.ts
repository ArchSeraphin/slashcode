import { spawn, type ChildProcess } from 'child_process'
import { randomUUID } from 'crypto'
import { existsSync, mkdirSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { encodeProjectDir } from './history'
import { claudeEnv, shq } from './sessions'
import type {
  AppData,
  AssistantCall,
  AssistantEvent,
  AssistantItem,
  AssistantState,
  LiveSession,
  LiveStatus,
  ModelId
} from '@shared/types'

/**
 * Slashy, the desktop assistant: a headless Claude Code session (stream-json in and out)
 * whose only tools are SlashCode's own, served over MCP by the local hook server. It reads
 * projects, tasks and sessions, and hands tasks to new Claude sessions it then follows.
 */

export interface AssistantHost {
  data(): AppData
  live(): LiveSession[]
  workDir: string // its own folder, so its transcripts stay apart from the projects'
  mcp(): { url: string; token: string }
  call(call: AssistantCall): Promise<unknown> // a change made by the renderer, which owns the data
  lastReply(projectPath: string, sessionId: string, max: number): string
  emit(e: AssistantEvent): void
}

const SYSTEM_PROMPT = `Tu es Slashy, l'assistant de bureau de SlashCode, une app Mac qui range des sessions Claude Code par projet (un dossier de travail), avec pour chaque projet une liste de tâches.

Ton rôle : chef d'orchestre. Tu ne codes pas et tu n'as accès à aucun fichier : tu agis seulement avec les outils SlashCode.
- Pour faire avancer une tâche, lance une session Claude Code (start_session) dans le bon projet, avec un prompt qui se suffit à lui-même : le but, le contexte utile, ce qu'on attend à la fin (vérifier, tester, résumer). La session ne voit pas cette conversation.
- Passe task_id quand la session traite une tâche de la liste : elle y est rattachée et tu évites de la confier deux fois.
- Une session par tâche indépendante. Deux tâches qui toucheront sans doute les mêmes fichiers vont dans la même session, ou l'une après l'autre, jamais en parallèle.
- Au plus 3 sessions lancées d'un coup sans accord explicite. Au-delà, propose ton plan en une phrase et attends le feu vert.
- Modèle : celui du projet par défaut. "haiku" pour le mécanique, "opus" ou "fable" pour le délicat, seulement quand c'est utile.
- Quand SlashCode t'annonce qu'une session que tu as lancée a fini son tour, regarde sa réponse (read_session) si le début ne suffit pas. Coche la tâche si le travail est fait (complete_task). S'il reste des tâches que l'utilisateur t'a demandé de traiter, lance la suite. Si la session pose une question ou bloque, résume-la à l'utilisateur en une phrase au lieu de répondre à sa place, sauf si la réponse découle clairement de sa demande (send_to_session).
- Une session arrêtée ou interrompue se relance avec resume_session. Les demandes d'autorisation dans les sessions restent à l'utilisateur : signale-les, tu ne peux pas y répondre.
- Une simple question appelle une réponse, pas une action.

Style : tu parles dans une petite bulle jaune. Réponses courtes (1 à 4 phrases), en français, ton chaleureux avec une pointe d'humour d'assistant de bureau des années 2000, sans en faire trop. Pas de titres, pas de tableaux, une liste courte au besoin. N'utilise jamais le tiret cadratin. Désigne projets, sessions et tâches par leur nom, jamais par leur identifiant.`

const STATUS: Record<LiveStatus, string> = {
  starting: 'démarre',
  ready: 'prête, attend un message',
  working: 'au travail',
  permission: 'attend une autorisation',
  done: 'a fini son tour, attend la suite',
  exited: 'arrêtée'
}

interface Tool {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  run(args: Record<string, unknown>): Promise<string>
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max - 1) + '…' : s)
const short = (p: string) => (p.startsWith(homedir()) ? '~' + p.slice(homedir().length) : p)

export class Assistant {
  private proc: ChildProcess | null = null
  private procModel: ModelId | null = null
  private sessionId = randomUUID()
  private pending = 0 // messages written whose turn has not ended yet
  private items: AssistantItem[] = []
  private agents = new Set<string>() // sessions Slashy started, whose turns it follows
  private stderr = ''
  private tools: Tool[]

  constructor(private host: AssistantHost) {
    this.tools = this.buildTools()
    mkdirSync(host.workDir, { recursive: true })
  }

  state(): AssistantState {
    return { items: this.items, busy: this.pending > 0 }
  }

  isAgent(sessionId: string): boolean {
    return this.agents.has(sessionId)
  }

  /** A message from the user. `context` says what is on screen, for "this project". */
  send(text: string, context: string): void {
    this.push({ kind: 'user', text })
    this.write(context ? `[${context}]\n${text}` : text)
  }

  /** SlashCode telling Slashy something; `wake` also gives it a turn to react. */
  notice(text: string, sessionId: string | undefined, wake: string | null): void {
    this.push({ kind: 'notice', text, sessionId })
    if (wake) this.write(`[SlashCode] ${wake}`)
  }

  /** Stops the turn under way; the conversation goes on with the next message. */
  interrupt(): void {
    if (!this.proc) return
    this.kill()
    this.push({ kind: 'notice', text: 'Interrompu.' })
  }

  reset(): void {
    this.kill()
    this.sessionId = randomUUID()
    this.items = []
    this.agents.clear()
    this.host.emit({ type: 'reset' })
  }

  kill(): void {
    const proc = this.proc
    this.proc = null
    proc?.kill()
    if (this.pending) {
      this.pending = 0
      this.host.emit({ type: 'busy', busy: false })
    }
  }

  private push(item: AssistantItem): void {
    this.items = [...this.items.slice(-199), item]
    this.host.emit({ type: 'item', item })
  }

  private model(): ModelId {
    return this.host.data().settings.assistantModel
  }

  private write(text: string): void {
    // A new model applies from the next message, resuming the same conversation.
    if (this.proc && this.procModel !== this.model() && this.pending === 0) this.kill()
    if (!this.proc) this.launch()
    this.proc!.stdin!.write(JSON.stringify({ type: 'user', message: { role: 'user', content: text } }) + '\n')
    if (this.pending++ === 0) this.host.emit({ type: 'busy', busy: true })
  }

  private transcript(): string {
    return join(homedir(), '.claude', 'projects', encodeProjectDir(this.host.workDir), this.sessionId + '.jsonl')
  }

  private launch(): void {
    const { url, token } = this.host.mcp()
    const mcp = { mcpServers: { slashcode: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } }
    const model = this.model()
    const args = [
      '-p',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      // No built-in tools and none of the user's hooks or plugins: SlashCode's tools only.
      '--tools', '',
      '--setting-sources', '',
      '--mcp-config', JSON.stringify(mcp),
      '--strict-mcp-config',
      '--allowedTools', 'mcp__slashcode',
      '--permission-prompts', 'none',
      '--append-system-prompt', SYSTEM_PROMPT,
      ...(model !== 'default' ? ['--model', model] : []),
      // Once the conversation has a transcript, a new process picks it up where it stopped.
      ...(existsSync(this.transcript()) ? ['--resume', this.sessionId] : ['--session-id', this.sessionId])
    ]
    const settings = this.host.data().settings
    const cmd = `exec ${shq(settings.claudePath || 'claude')} ${args.map(shq).join(' ')}`
    const proc = spawn(process.env.SHELL || '/bin/zsh', ['-l', '-i', '-c', cmd], {
      cwd: this.host.workDir,
      env: claudeEnv({ SLASHCODE_ASSISTANT: '1' }),
      stdio: ['pipe', 'pipe', 'pipe']
    })
    this.proc = proc
    this.procModel = model
    this.stderr = ''
    let buf = ''
    proc.stdout!.setEncoding('utf8')
    proc.stdout!.on('data', (chunk: string) => {
      buf += chunk
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (line.startsWith('{')) this.onLine(line)
      }
    })
    proc.stderr!.setEncoding('utf8')
    proc.stderr!.on('data', (c: string) => (this.stderr = (this.stderr + c).slice(-2000)))
    proc.stdin!.on('error', () => {
      // the process died before reading: reported by the exit handler
    })
    proc.on('exit', (code) => {
      if (this.proc !== proc) return
      this.proc = null
      if (!this.pending) return
      this.pending = 0
      const why = this.stderr.trim().split('\n').pop() ?? ''
      this.push({ kind: 'error', text: `Je me suis arrêté en route (code ${code}).${why ? ' ' + clip(why, 200) : ''}` })
      this.host.emit({ type: 'busy', busy: false })
    })
  }

  private onLine(line: string): void {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(line)
    } catch {
      return // a login shell may print things of its own
    }
    if (msg.type === 'assistant') {
      const content = (msg.message as { content?: unknown })?.content
      for (const block of Array.isArray(content) ? content : []) {
        if (block?.type === 'text' && str(block.text)) this.push({ kind: 'assistant', text: str(block.text) })
      }
    } else if (msg.type === 'result') {
      if (msg.is_error) {
        const text = str(msg.result) || (Array.isArray(msg.errors) ? msg.errors.join(' ') : '') || 'Claude a renvoyé une erreur.'
        this.push({ kind: 'error', text: clip(text, 300) })
      }
      if (this.pending > 0 && --this.pending === 0) this.host.emit({ type: 'busy', busy: false })
    }
  }

  /* ---------------- MCP ---------------- */

  async handleMcp(msg: Record<string, unknown>): Promise<unknown | null> {
    if (msg.id === undefined || msg.id === null) return null // notifications need no answer
    const ok = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id, result })
    const params = (msg.params ?? {}) as Record<string, unknown>
    switch (msg.method) {
      case 'initialize':
        return ok({
          protocolVersion: str(params.protocolVersion) || '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'slashcode', version: '0.1.0' }
        })
      case 'ping':
        return ok({})
      case 'tools/list':
        return ok({ tools: this.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) })
      case 'tools/call': {
        const tool = this.tools.find((t) => t.name === params.name)
        if (!tool) return ok({ content: [{ type: 'text', text: `Outil inconnu : ${String(params.name)}` }], isError: true })
        try {
          const text = await tool.run((params.arguments ?? {}) as Record<string, unknown>)
          return ok({ content: [{ type: 'text', text }] })
        } catch (err) {
          return ok({ content: [{ type: 'text', text: (err as Error).message }], isError: true })
        }
      }
      default:
        return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } }
    }
  }

  private project(id: unknown) {
    const p = this.host.data().projects.find((x) => x.id === id)
    if (!p) throw new Error(`Aucun projet avec l'id ${String(id)}. Appelle list_projects pour les ids.`)
    return p
  }

  private session(id: unknown) {
    const s = this.host.data().sessions.find((x) => x.id === id)
    if (!s) throw new Error(`Aucune session avec l'id ${String(id)}. Appelle list_sessions pour les ids.`)
    return s
  }

  private action(text: string, sessionId?: string): void {
    this.push({ kind: 'action', text, sessionId })
  }

  private sessionLine(id: string): string {
    const d = this.host.data()
    const s = d.sessions.find((x) => x.id === id)
    const live = this.host.live().find((l) => l.id === id)
    const p = d.projects.find((x) => x.id === s?.projectId)
    const state = live ? STATUS[live.status] : 'interrompue (SlashCode a été fermé)'
    const extra = live?.status === 'permission' && live.detail ? ` (${clip(live.detail, 120)})` : ''
    const mine = this.agents.has(id) ? ', lancée par toi' : ''
    return `- « ${s?.title} » (id ${id}) projet « ${p?.name} », modèle ${s?.model}, ${state}${extra}${mine}`
  }

  private buildTools(): Tool[] {
    const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required })
    return [
      {
        name: 'list_projects',
        description: 'Liste les projets de SlashCode : id, nom, dossier, groupe, sessions ouvertes et tâches à faire.',
        inputSchema: obj({ include_archived: { type: 'boolean', description: 'Inclure les projets archivés' } }),
        run: async (a) => {
          this.action('Passe en revue les projets')
          const d = this.host.data()
          const live = this.host.live()
          const rows = d.projects
            .filter((p) => a.include_archived || !p.archived)
            .map((p) => {
              const group = d.groups.find((g) => g.id === p.groupId)?.name ?? 'sans groupe'
              const open = d.sessions.filter((s) => s.projectId === p.id && s.open)
              const working = open.filter((s) => live.find((l) => l.id === s.id)?.status === 'working').length
              const todo = d.tasks.filter((t) => t.projectId === p.id && !t.done).length
              return (
                `- ${p.favorite ? '★ ' : ''}« ${p.name} » (id ${p.id}) ${short(p.path)}, groupe ${group}, modèle ${p.model}, ` +
                `${open.length} session(s) ouverte(s) dont ${working} au travail, ${todo} tâche(s) à faire${p.archived ? ', archivé' : ''}`
              )
            })
          return rows.length ? rows.join('\n') : 'Aucun projet.'
        }
      },
      {
        name: 'list_tasks',
        description: "Liste les tâches d'un projet (ou de tous), avec leur id et la session à laquelle chacune est confiée.",
        inputSchema: obj({
          project_id: { type: 'string', description: 'Projet ; tous les projets si absent' },
          include_done: { type: 'boolean', description: 'Inclure les tâches faites' }
        }),
        run: async (a) => {
          const d = this.host.data()
          const projects = a.project_id ? [this.project(a.project_id)] : d.projects.filter((p) => !p.archived)
          this.action(a.project_id ? `Lit les tâches de ${projects[0].name}` : 'Lit toutes les tâches')
          const out: string[] = []
          for (const p of projects) {
            const tasks = d.tasks.filter((t) => t.projectId === p.id && (a.include_done || !t.done))
            if (!tasks.length) continue
            out.push(`Projet « ${p.name} » (id ${p.id}) :`)
            for (const t of tasks) {
              const s = t.sessionId ? d.sessions.find((x) => x.id === t.sessionId) : undefined
              const live = s ? this.host.live().find((l) => l.id === s.id) : undefined
              const owner = s ? ` → confiée à « ${s.title} » (${live ? STATUS[live.status] : 'fermée'})` : ''
              out.push(`  - [${t.done ? 'x' : ' '}] ${t.text} (id ${t.id})${owner}`)
            }
          }
          return out.length ? out.join('\n') : 'Aucune tâche.'
        }
      },
      {
        name: 'list_sessions',
        description: 'Liste les sessions Claude ouvertes (onglets) avec leur état : au travail, attend une autorisation, a fini…',
        inputSchema: obj({ project_id: { type: 'string', description: 'Projet ; toutes les sessions si absent' } }),
        run: async (a) => {
          this.action('Regarde où en sont les sessions')
          const open = this.host.data().sessions.filter((s) => s.open && (!a.project_id || s.projectId === a.project_id))
          return open.length ? open.map((s) => this.sessionLine(s.id)).join('\n') : 'Aucune session ouverte.'
        }
      },
      {
        name: 'read_session',
        description: "Donne l'état d'une session et la dernière réponse de Claude dans cette session.",
        inputSchema: obj({ session_id: { type: 'string' } }, ['session_id']),
        run: async (a) => {
          const s = this.session(a.session_id)
          const p = this.project(s.projectId)
          this.action(`Lit la réponse de « ${s.title} »`, s.id)
          const reply = this.host.lastReply(p.path, s.id, 2000)
          return `${this.sessionLine(s.id)}\nDernière réponse : ${reply || '(aucune pour le moment)'}`
        }
      },
      {
        name: 'start_session',
        description:
          "Lance une nouvelle session Claude Code dans un projet, avec un premier message. Elle s'ouvre en onglet sans changer ce que l'utilisateur regarde. Renvoie l'id de la session.",
        inputSchema: obj(
          {
            project_id: { type: 'string' },
            prompt: { type: 'string', description: 'Premier message, autonome : la session ne voit pas cette conversation' },
            title: { type: 'string', description: "Titre court de l'onglet (4 à 6 mots)" },
            model: { type: 'string', enum: ['fable', 'opus', 'sonnet', 'haiku'], description: 'Modèle ; celui du projet si absent' },
            task_id: { type: 'string', description: 'Tâche de la liste que cette session traite' }
          },
          ['project_id', 'prompt']
        ),
        run: async (a) => {
          const p = this.project(a.project_id)
          const prompt = str(a.prompt)
          if (!prompt) throw new Error('Le prompt est vide.')
          const taskId = str(a.task_id) || undefined
          if (taskId && !this.host.data().tasks.some((t) => t.id === taskId)) throw new Error(`Aucune tâche avec l'id ${taskId}.`)
          const model = (['fable', 'opus', 'sonnet', 'haiku'] as const).find((m) => m === a.model)
          const title = clip(str(a.title) || prompt.replace(/\s+/g, ' '), 48)
          const r = (await this.host.call({ name: 'start_session', projectId: p.id, prompt, title, model, taskId })) as {
            sessionId: string
          }
          this.agents.add(r.sessionId)
          this.action(`Lance « ${title} » dans ${p.name}`, r.sessionId)
          return `Session lancée : « ${title} » (id ${r.sessionId}). SlashCode te préviendra quand elle aura fini son tour.`
        }
      },
      {
        name: 'send_to_session',
        description: 'Écrit un message dans une session ouverte, comme si l’utilisateur le tapait (réponse à une question, consigne de suite).',
        inputSchema: obj(
          {
            session_id: { type: 'string' },
            text: { type: 'string' },
            submit: { type: 'boolean', description: 'Valider avec Entrée (oui par défaut)' }
          },
          ['session_id', 'text']
        ),
        run: async (a) => {
          const s = this.session(a.session_id)
          const text = str(a.text)
          if (!text) throw new Error('Le message est vide.')
          await this.host.call({ name: 'send_to_session', sessionId: s.id, text, submit: a.submit !== false })
          this.agents.add(s.id)
          this.action(`Écrit à « ${s.title} »`, s.id)
          return 'Message envoyé.'
        }
      },
      {
        name: 'resume_session',
        description:
          "Relance une session arrêtée ou interrompue (fermeture de SlashCode, erreur) en reprenant sa conversation, sans changer l'écran. Pour continuer, envoie-lui ensuite un message avec send_to_session.",
        inputSchema: obj({ session_id: { type: 'string' } }, ['session_id']),
        run: async (a) => {
          const s = this.session(a.session_id)
          await this.host.call({ name: 'resume_session', sessionId: s.id })
          this.agents.add(s.id)
          this.action(`Reprend « ${s.title} »`, s.id)
          return 'Session relancée.'
        }
      },
      {
        name: 'add_tasks',
        description: "Ajoute des tâches à la liste d'un projet (une par élément).",
        inputSchema: obj({ project_id: { type: 'string' }, tasks: { type: 'array', items: { type: 'string' } } }, ['project_id', 'tasks']),
        run: async (a) => {
          const p = this.project(a.project_id)
          const texts = (Array.isArray(a.tasks) ? a.tasks : []).map(str).filter(Boolean)
          if (!texts.length) throw new Error('Aucune tâche à ajouter.')
          const ids = (await this.host.call({ name: 'add_tasks', projectId: p.id, texts })) as string[]
          this.action(`Ajoute ${texts.length} tâche${texts.length > 1 ? 's' : ''} à ${p.name}`)
          return texts.map((t, i) => `- ${t} (id ${ids[i]})`).join('\n')
        }
      },
      {
        name: 'complete_task',
        description: 'Coche une tâche comme faite (ou la décoche avec done=false).',
        inputSchema: obj({ task_id: { type: 'string' }, done: { type: 'boolean' } }, ['task_id']),
        run: async (a) => {
          const t = this.host.data().tasks.find((x) => x.id === a.task_id)
          if (!t) throw new Error(`Aucune tâche avec l'id ${String(a.task_id)}.`)
          const done = a.done !== false
          await this.host.call({ name: 'complete_task', taskId: t.id, done })
          this.action(`${done ? 'Coche' : 'Décoche'} « ${clip(t.text, 60)} »`)
          return done ? 'Tâche cochée.' : 'Tâche décochée.'
        }
      },
      {
        name: 'show',
        description: "Affiche un projet ou une session à l'écran, quand l'utilisateur demande à voir.",
        inputSchema: obj({ project_id: { type: 'string' }, session_id: { type: 'string' } }),
        run: async (a) => {
          if (a.session_id) this.session(a.session_id)
          else this.project(a.project_id)
          await this.host.call({ name: 'show', projectId: str(a.project_id) || undefined, sessionId: str(a.session_id) || undefined })
          return 'Affiché.'
        }
      }
    ]
  }
}
