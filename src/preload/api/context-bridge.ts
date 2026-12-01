import { ipcRenderer } from 'electron'
import { IPC, type LiteApi } from '@shared/ipc'

export const companyContextBridge = {
  get: (id) => ipcRenderer.invoke(IPC.context.get, id),
  validate: (id, content) => ipcRenderer.invoke(IPC.context.validate, id, content),
  save: (id, content, expectedVersion) => ipcRenderer.invoke(IPC.context.save, id, content, expectedVersion),
  setMcpAvailable: (change) => ipcRenderer.invoke(IPC.context.mcpAvailable, change),
  setMcpTools: (key, tools) => ipcRenderer.invoke(IPC.context.mcpTools, key, tools)
} satisfies LiteApi['context']
