import { ipcRenderer, type IpcRendererEvent } from 'electron'
import type { Unsubscribe } from '@shared/ipc'

export function subscribe<T>(channel: string, cb: (value: T) => void): Unsubscribe {
  const listener = (_event: IpcRendererEvent, value: T) => cb(value)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}
