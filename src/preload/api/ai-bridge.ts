import { ipcRenderer } from 'electron'
import { IPC, type LiteApi } from '@shared/ipc'

export const aiBridge = {
  check: (id) => ipcRenderer.invoke(IPC.ai.check, id),
  setCommand: (id, command) => ipcRenderer.invoke(IPC.ai.setCommand, id, command),
  switchPreview: (id) => ipcRenderer.invoke(IPC.ai.switchPreview, id),
  switch: (id) => ipcRenderer.invoke(IPC.ai.switch, id)
} satisfies LiteApi['ai']
