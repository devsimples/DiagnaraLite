import { ipcRenderer } from 'electron'
import { IPC, type LiteApi } from '@shared/ipc'

export const dashboardBridge = {
  stats: () => ipcRenderer.invoke(IPC.dashboard.stats)
} satisfies LiteApi['dashboard']
