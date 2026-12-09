import { ipcRenderer } from 'electron'
import { IPC, type LiteApi } from '@shared/ipc'
import { subscribe } from './subscribe'

export const pipelinesBridge = {
  list: () => ipcRenderer.invoke(IPC.pipelines.list),
  validate: (yaml) => ipcRenderer.invoke(IPC.pipelines.validate, yaml),
  create: (yaml) => ipcRenderer.invoke(IPC.pipelines.create, yaml),
  update: (id, yaml) => ipcRenderer.invoke(IPC.pipelines.update, id, yaml),
  remove: (id) => ipcRenderer.invoke(IPC.pipelines.remove, id),
  rename: (id, name) => ipcRenderer.invoke(IPC.pipelines.rename, id, name),
  activate: (id) => ipcRenderer.invoke(IPC.pipelines.activate, id),
  pause: (id) => ipcRenderer.invoke(IPC.pipelines.pause, id),
  runNow: (id) => ipcRenderer.invoke(IPC.pipelines.runNow, id),
  ticks: (id) => ipcRenderer.invoke(IPC.pipelines.ticks, id),
  catalog: () => ipcRenderer.invoke(IPC.pipelines.catalog),
  review: (id) => ipcRenderer.invoke(IPC.pipelines.review, id),
  dryRun: (id) => ipcRenderer.invoke(IPC.pipelines.dryRun, id),
  onChanged: (cb) => subscribe<void>(IPC.pipelines.changed, () => cb())
} satisfies LiteApi['pipelines']

export const signaturesBridge = {
  list: () => ipcRenderer.invoke(IPC.signatures.list),
  samples: (id) => ipcRenderer.invoke(IPC.signatures.samples, id),
  setStatus: (id, status) => ipcRenderer.invoke(IPC.signatures.setStatus, id, status),
  investigate: (id) => ipcRenderer.invoke(IPC.signatures.investigate, id),
  chat: (id) => ipcRenderer.invoke(IPC.signatures.chat, id),
  onChanged: (cb) => subscribe<void>(IPC.signatures.changed, () => cb())
} satisfies LiteApi['signatures']

export const ticketsBridge = {
  get: (key) => ipcRenderer.invoke(IPC.tickets.get, key)
} satisfies LiteApi['tickets']

export const logSourcesBridge = {
  test: (name) => ipcRenderer.invoke(IPC.logSources.test, name),
  testInput: (input) => ipcRenderer.invoke(IPC.logSources.testInput, input),
  save: (input, isNew) => ipcRenderer.invoke(IPC.logSources.save, input, isNew),
  remove: (name) => ipcRenderer.invoke(IPC.logSources.remove, name),
  signIn: (name) => ipcRenderer.invoke(IPC.logSources.signIn, name)
} satisfies LiteApi['logSources']
