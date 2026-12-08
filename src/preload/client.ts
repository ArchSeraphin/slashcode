import { contextBridge, ipcRenderer } from 'electron'
import { LOCAL_CHANNELS } from '@shared/api'

/**
 * Preload of the client window: the page comes from the Mac that runs the sessions, and only
 * the local channels (window, microphone, native notifications, menu) reach this Mac.
 */
function allowed(channel: string): boolean {
  if (!LOCAL_CHANNELS.has(channel)) throw new Error(`Canal local inconnu : ${channel}`)
  return true
}

contextBridge.exposeInMainWorld('slashLocal', {
  invoke: (channel: string, ...args: unknown[]) => (allowed(channel), ipcRenderer.invoke(channel, ...args)),
  send: (channel: string, ...args: unknown[]) => {
    if (allowed(channel)) ipcRenderer.send(channel, ...args)
  },
  on(channel: string, cb: (...args: unknown[]) => void) {
    allowed(channel)
    const listener = (_e: Electron.IpcRendererEvent, ...args: unknown[]) => cb(...args)
    ipcRenderer.on(channel, listener)
    return () => ipcRenderer.removeListener(channel, listener)
  }
})
