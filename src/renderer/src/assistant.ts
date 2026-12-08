import type { AssistantCall, AssistantEvent } from '@shared/types'
import {
  addTasks,
  api,
  getState,
  gotoSession,
  newSession,
  openProject,
  patchTask,
  projectById,
  resumeInPlace,
  setAssistant,
  typeInto
} from './store'
import { launchSoon } from './terminals'

export function onAssistantEvent(e: AssistantEvent): void {
  switch (e.type) {
    case 'reset':
      return setAssistant({ items: [], busy: false, unread: false })
    case 'busy':
      return setAssistant({ busy: e.busy })
    case 'item':
      return setAssistant((a) => ({
        items: [...a.items, e.item],
        unread: a.unread || (!a.open && (e.item.kind === 'assistant' || e.item.kind === 'notice' || e.item.kind === 'error'))
      }))
  }
}

/** Makes a change the assistant asked for; the main process answers its tool call with the result. */
function run(call: AssistantCall): unknown {
  switch (call.name) {
    case 'start_session': {
      if (!projectById(call.projectId)) throw new Error('Projet introuvable.')
      const sessionId = newSession(call.projectId, { prompt: call.prompt, title: call.title, model: call.model, background: true })
      if (call.taskId) patchTask(call.taskId, { sessionId })
      return { sessionId }
    }
    case 'send_to_session':
      if (!typeInto(call.sessionId, call.text, call.submit)) throw new Error("Cette session n'est pas lancée.")
      return null
    case 'resume_session': {
      const live = getState().live[call.sessionId]
      if (live && live.status !== 'exited') throw new Error('Cette session tourne déjà.')
      resumeInPlace(call.sessionId, true)
      // Its terminal is already mounted, maybe off screen: start it without waiting to be shown.
      launchSoon(call.sessionId)
      return null
    }
    case 'add_tasks':
      return addTasks(call.projectId, call.texts).map((t) => t.id)
    case 'complete_task':
      patchTask(call.taskId, { done: call.done, doneAt: call.done ? Date.now() : null })
      return null
    case 'show':
      if (call.sessionId) gotoSession(call.sessionId)
      else if (call.projectId) openProject(call.projectId)
      return null
  }
}

export function onAssistantCall(id: number, call: AssistantCall): void {
  try {
    api.assistantReply(id, true, run(call))
  } catch (err) {
    api.assistantReply(id, false, (err as Error).message)
  }
}

/** Sends a message to Slashy, with what is on screen so "this project" makes sense. */
export function askAssistant(text: string): void {
  const clean = text.trim()
  if (!clean) return
  const { ui } = getState()
  const p = ui.view === 'project' ? projectById(ui.projectId) : undefined
  const context = p ? `L'utilisateur regarde le projet « ${p.name} » (id ${p.id})` : "L'utilisateur est sur le Poste de travail"
  api.assistantSend(clean, context)
}
