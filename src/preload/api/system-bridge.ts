import { ipcRenderer } from 'electron'
import { IPC, type LiteApi } from '@shared/ipc'
import type { SystemStatus } from '@shared/system'
import { subscribe } from './subscribe'

export const systemBridge = {
  status: () => ipcRenderer.invoke(IPC.system.status),
  retry: () => ipcRenderer.invoke(IPC.system.retry),
  mcpTools: (refresh) => ipcRenderer.invoke(IPC.system.mcpTools, refresh === true),
  onChanged: (cb) => subscribe<SystemStatus>(IPC.system.changed, cb)
} satisfies LiteApi['system']
