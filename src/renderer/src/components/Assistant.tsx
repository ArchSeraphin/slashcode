import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { AssistantItem } from '@shared/types'
import { askAssistant } from '../assistant'
import { api, gotoSession, projectById, setAssistant, updateData, useStore } from '../store'
import { Icon } from './Icon'
import { useMenu } from './Menu'

const SIZE = 76
const MARGIN = 8
const TASKBAR = 30

interface Pos {
  right: number
  bottom: number
}

function loadPos(): Pos {
  try {
    const p = JSON.parse(localStorage.getItem('slashy-pos') ?? '')
    if (typeof p.right === 'number' && typeof p.bottom === 'number') return p
  } catch {
    // first launch, or storage unavailable
  }
  return { right: 18, bottom: TASKBAR + 14 }
}

function clampPos(p: Pos): Pos {
  return {
    right: Math.max(MARGIN, Math.min(p.right, window.innerWidth - SIZE - MARGIN)),
    bottom: Math.max(TASKBAR + 4, Math.min(p.bottom, window.innerHeight - SIZE - MARGIN))
  }
}

/** Slashy, SlashCode's desktop assistant: a living folder that hands tasks out to Claude sessions. */
export function Assistant() {
  const enabled = useStore((s) => s.data!.settings.assistant)
  const { open, busy, unread } = useStore((s) => s.assistant)
  const [pos, setPos] = useState(() => clampPos(loadPos()))
  const [hop, setHop] = useState(true) // says hello when it appears
  const root = useRef<HTMLDivElement>(null)
  const menu = useMenu()

  useEffect(() => {
    const onResize = () => setPos((p) => clampPos(p))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // The eyes follow the pointer, without re-rendering anything.
  useEffect(() => {
    let raf = 0
    const onMove = (e: MouseEvent) => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const el = root.current
        if (!el) return
        const r = el.getBoundingClientRect()
        const dx = e.clientX - (r.left + r.width / 2)
        const dy = e.clientY - (r.top + r.height * 0.6)
        const d = Math.hypot(dx, dy) || 1
        const k = Math.min(1, d / 160)
        el.style.setProperty('--px', `${((dx / d) * 2.6 * k).toFixed(2)}px`)
        el.style.setProperty('--py', `${((dy / d) * 2.6 * k).toFixed(2)}px`)
      })
    }
    window.addEventListener('mousemove', onMove)
    return () => {
      window.removeEventListener('mousemove', onMove)
      cancelAnimationFrame(raf)
    }
  }, [])

  useEffect(() => {
    if (!hop) return
    const t = setTimeout(() => setHop(false), 1300)
    return () => clearTimeout(t)
  }, [hop])

  if (!enabled) return null

  const toggle = () => setAssistant((a) => ({ open: !a.open, unread: false }))

  // A short press opens the balloon; a press that moves drags Slashy around.
  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return
    const start = { x: e.clientX, y: e.clientY, ...pos }
    let moved = false
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - start.x
      const dy = ev.clientY - start.y
      if (!moved && Math.hypot(dx, dy) < 4) return
      moved = true
      setPos(clampPos({ right: start.right - dx, bottom: start.bottom - dy }))
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      if (!moved) return toggle()
      setPos((p) => {
        try {
          localStorage.setItem('slashy-pos', JSON.stringify(p))
        } catch {
          // the position is only a comfort
        }
        return p
      })
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const below = pos.bottom > window.innerHeight / 2
  const left = pos.right > window.innerWidth / 2

  return (
    <div className="buddy" style={{ right: pos.right, bottom: pos.bottom }}>
      {open && <AssistantBalloon below={below} left={left} />}
      <div
        ref={root}
        className={'slashy' + (busy ? ' busy' : '') + (unread && !open ? ' unread' : '') + (hop ? ' hop' : '')}
        title={open ? '' : 'Slashy, ton assistant (glisser pour le déplacer)'}
        onPointerDown={onPointerDown}
        onContextMenu={(e) => {
          e.preventDefault()
          menu.open(e, [
            { label: open ? 'Fermer la bulle' : 'Parler à Slashy', icon: <Icon name="info" size={16} />, onClick: toggle },
            { label: 'Nouvelle conversation', icon: <Icon name="refresh" size={16} />, onClick: () => api.assistantReset() },
            { sep: true },
            {
              label: 'Masquer Slashy',
              onClick: () => {
                setAssistant({ open: false })
                updateData((d) => ({ ...d, settings: { ...d.settings, assistant: false } }))
              }
            }
          ])
        }}
      >
        <SlashyFigure />
        {unread && !open && <span className="slashy-alert">!</span>}
      </div>
      {menu.node}
    </div>
  )
}

function SlashyFigure() {
  return (
    <svg viewBox="0 0 80 80" width={SIZE} height={SIZE} aria-hidden="true">
      <defs>
        <linearGradient id="slashy-front" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffeaa3" />
          <stop offset=".5" stopColor="#f7c84c" />
          <stop offset="1" stopColor="#e2a523" />
        </linearGradient>
        <linearGradient id="slashy-slash" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#4a9bff" />
          <stop offset="1" stopColor="#0b4fd6" />
        </linearGradient>
      </defs>
      <ellipse className="slashy-shadow" cx="40" cy="75" rx="22" ry="3.5" />
      <g className="slashy-body">
        <path
          d="M12 17h18c2 0 3 .6 4 1.8l4 4.7h28c2.8 0 4.5 1.8 4.5 4.5v38c0 2.8-1.8 4.5-4.5 4.5H12c-2.8 0-4.5-1.8-4.5-4.5V21.5c0-2.8 1.8-4.5 4.5-4.5z"
          fill="#e9b13a"
          stroke="#9a6a0e"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <g className="slashy-papers">
          <rect x="17" y="21" width="40" height="26" rx="1.5" fill="#fff" stroke="#a9a9a0" transform="rotate(-6 37 34)" />
          <rect x="22" y="23" width="40" height="24" rx="1.5" fill="#fbfbf6" stroke="#a9a9a0" />
          <path d="M27 29h24M27 33h28M27 37h18" stroke="#9cb4e4" strokeWidth="1.6" strokeLinecap="round" />
        </g>
        <g className="slashy-flap">
          <path
            d="M7 33.5c0-1.7 1.3-3 3-3h60c1.7 0 3 1.3 3 3l-2.6 33c-.2 2.3-2 4-4.3 4H13.9c-2.3 0-4.1-1.7-4.3-4z"
            fill="url(#slashy-front)"
            stroke="#9a6a0e"
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <path d="M10 34.5h60" stroke="#fff4c8" strokeWidth="1.8" strokeLinecap="round" opacity=".9" />
          <g className="slashy-brows">
            <path d="M24 39.5q6-4 12 0" />
            <path d="M44 39.5q6-4 12 0" />
          </g>
          <g className="slashy-eyes">
            <ellipse cx="30" cy="48" rx="6.2" ry="7" fill="#fff" stroke="#6b4a0a" strokeWidth="1.5" />
            <ellipse cx="50" cy="48" rx="6.2" ry="7" fill="#fff" stroke="#6b4a0a" strokeWidth="1.5" />
            <g className="slashy-pupils">
              <circle cx="30.5" cy="49" r="3" fill="#1b1b1b" />
              <circle cx="50.5" cy="49" r="3" fill="#1b1b1b" />
              <circle cx="31.6" cy="47.8" r=".9" fill="#fff" />
              <circle cx="51.6" cy="47.8" r=".9" fill="#fff" />
            </g>
          </g>
          <path className="slashy-mouth" d="M36 60q4 3.4 8 0" />
          <path d="M60 52h5.5l-7.5 14.5h-5.5z" fill="url(#slashy-slash)" stroke="#0a3aa8" strokeWidth="1.4" strokeLinejoin="round" />
        </g>
      </g>
    </svg>
  )
}

const ACTION_ICON: Record<'action' | 'notice', 'run' | 'bell'> = { action: 'run', notice: 'bell' }

function AssistantBalloon({ below, left }: { below: boolean; left: boolean }) {
  const { items, busy } = useStore((s) => s.assistant)
  const project = useStore((s) => (s.ui.view === 'project' ? projectById(s.ui.projectId) : undefined))
  const todo = useStore((s) => (project ? s.data!.tasks.filter((t) => t.projectId === project.id && !t.done).length : 0))
  const [text, setText] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    input.current?.focus()
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setAssistant({ open: false })
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useLayoutEffect(() => {
    const el = list.current
    if (el) el.scrollTop = el.scrollHeight
  }, [items.length, busy])

  const send = (t = text) => {
    if (!t.trim()) return
    askAssistant(t)
    setText('')
    input.current?.focus()
  }

  // A suggestion ending with "…" is a start to complete, the others are sent as they are.
  const suggest = (s: string) => {
    if (!s.endsWith('…')) return send(s)
    setText(s.slice(0, -1))
    input.current?.focus()
  }

  const suggestions = [
    ...(project && todo ? [`Répartis les tâches de ${project.name} entre des sessions`] : []),
    'Où en sont mes sessions ?',
    'Qu’est-ce qui attend une réponse de ma part ?',
    ...(project ? [`Ajoute une tâche à ${project.name} : …`] : [])
  ]

  return (
    <div className={'buddy-balloon' + (below ? ' below' : '') + (left ? ' left' : '')} onPointerDown={(e) => e.stopPropagation()}>
      <div className="bhead">
        <Icon name="logo" size={16} />
        Slashy
        <span className="grow" />
        <button className="bb-btn" title="Nouvelle conversation" onClick={() => api.assistantReset()}>
          <Icon name="refresh" size={13} />
        </button>
        <button className="x" title="Fermer (Échap)" onClick={() => setAssistant({ open: false })}>
          ×
        </button>
      </div>
      <div className="bb-list selectable" ref={list}>
        {items.length === 0 && (
          <div className="bb-hello">
            <p>On dirait que tu jongles avec plusieurs projets. Je peux t’aider ?</p>
            <p className="bb-sub">
              Je lis tes projets, tes tâches et tes sessions, et je confie le travail à de nouvelles sessions Claude
              que je suis jusqu’au bout.
            </p>
          </div>
        )}
        {items.map((it, i) => (
          <Line key={i} item={it} />
        ))}
        {busy && (
          <div className="bb-thinking">
            Slashy réfléchit<span className="dots" />
            <button className="bb-link" onClick={() => api.assistantInterrupt()}>
              Arrêter
            </button>
          </div>
        )}
        {!busy && items.length === 0 && (
          <div className="bb-options">
            {suggestions.map((s) => (
              <button key={s} className="bb-option" onClick={() => suggest(s)}>
                <span className="bullet" />
                {s}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="bb-input">
        <textarea
          ref={input}
          rows={2}
          value={text}
          placeholder="Demande-moi quelque chose…"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              send()
            }
          }}
        />
        <button className="btn default" disabled={!text.trim()} onClick={() => send()}>
          Envoyer
        </button>
      </div>
    </div>
  )
}

function Line({ item }: { item: AssistantItem }) {
  switch (item.kind) {
    case 'user':
      return <div className="bb-user">{item.text}</div>
    case 'assistant':
      return <div className="bb-text">{item.text}</div>
    case 'error':
      return (
        <div className="bb-error">
          <Icon name="fail" size={13} /> {item.text}
        </div>
      )
    case 'action':
    case 'notice': {
      const sid = item.sessionId
      return (
        <div
          className={'bb-' + item.kind + (sid ? ' link' : '')}
          title={sid ? 'Afficher la session' : undefined}
          onClick={sid ? () => gotoSession(sid) : undefined}
        >
          <Icon name={ACTION_ICON[item.kind]} size={13} />
          {item.text}
        </div>
      )
    }
  }
}
