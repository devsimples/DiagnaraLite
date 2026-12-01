import { ipcRenderer } from 'electron'
import { IPC, type LiteApi } from '@shared/ipc'
import { subscribe } from './subscribe'

export const reviewsBridge = {
  list: (pipelineId) => ipcRenderer.invoke(IPC.reviews.list, pipelineId),
  get: (id) => ipcRenderer.invoke(IPC.reviews.get, id),
  onChanged: (cb) => subscribe(IPC.reviews.changed, () => cb())
} satisfies LiteApi['reviews']
