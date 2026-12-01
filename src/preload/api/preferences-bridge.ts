import { ipcRenderer } from 'electron'
import { IPC, type LiteApi } from '@shared/ipc'

export const preferencesBridge = {
  get: () => ipcRenderer.invoke(IPC.preferences.get),
  update: (patch) => ipcRenderer.invoke(IPC.preferences.update, patch),
  sounds: () => ipcRenderer.invoke(IPC.preferences.sounds),
  testSound: (sound) => ipcRenderer.invoke(IPC.preferences.testSound, sound)
} satisfies LiteApi['preferences']
