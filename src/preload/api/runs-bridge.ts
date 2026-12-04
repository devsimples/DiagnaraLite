import { ipcRenderer } from 'electron'
import { IPC, type LiteApi, type LiveRunEvent } from '@shared/ipc'
import type { RunSummary } from '@shared/runs'
import { subscribe } from './subscribe'

export const runsBridge = {
  list: () => ipcRenderer.invoke(IPC.runs.list),
  get: (id) => ipcRenderer.invoke(IPC.runs.get, id),
  events: (id, afterSeq) => ipcRenderer.invoke(IPC.runs.events, id, afterSeq),
  startChat: (input) => ipcRenderer.invoke(IPC.runs.startChat, input),
  send: (id, text) => ipcRenderer.invoke(IPC.runs.send, id, text),
  interrupt: (id) => ipcRenderer.invoke(IPC.runs.interrupt, id),
  rename: (id, name) => ipcRenderer.invoke(IPC.runs.rename, id, name),
  allowAndResume: (id, tool) => ipcRenderer.invoke(IPC.runs.allowAndResume, id, tool),
  remove: (id) => ipcRenderer.invoke(IPC.runs.remove, id),
  removeFinishedBefore: (days) => ipcRenderer.invoke(IPC.runs.removeFinishedBefore, days),
  removeMany: (ids) => ipcRenderer.invoke(IPC.runs.removeMany, ids),
  onDeleted: (cb) => subscribe<string>(IPC.runs.deleted, cb),
  onUpdated: (cb) => subscribe<RunSummary>(IPC.runs.updated, cb),
  onEvent: (cb) => subscribe<LiveRunEvent>(IPC.runs.event, cb),
  onFocus: (cb) => subscribe<string>(IPC.runs.focus, cb)
} satisfies LiteApi['runs']
