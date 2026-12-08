import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { makeApi, type Transport } from '@shared/api'

const ipc: Transport = {
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
  send: (channel, ...args) => ipcRenderer.send(channel, ...args),
  on(channel, cb) {
    const listener = (_e: Electron.IpcRendererEvent, ...args: unknown[]) => cb(...args)
    ipcRenderer.on(channel, listener)
    return () => ipcRenderer.removeListener(channel, listener)
  }
}

const api = makeApi(ipc, (file) => webUtils.getPathForFile(file))

export type { Api } from '@shared/api'

contextBridge.exposeInMainWorld('api', api)
