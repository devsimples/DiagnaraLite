import { join } from 'node:path'
import { homedir } from 'node:os'
import { app, BrowserWindow, dialog, nativeImage, powerMonitor, shell } from 'electron'
import { Bootstrap } from './app/bootstrap'
import { appLayout, prepareWorkspace } from './app/layout'
import { paths } from './config'
import { IPC } from '@shared/ipc'
import type { SignatureSummary } from '@shared/signals'
import { registerIpc, registerPreferencesIpc } from './ipc/register'
import { ErrorSoundAlert } from './notify/error-sound'
import { wireAlertNotifications, wireNotifications, wireVerdictNotifications } from './notify/notifier'
import { playSystemSound } from './notify/system-sound'
import type { Investigator } from './investigations/investigator'
import type { PipelineService } from './pipelines/service'
import { SafeSecretStore } from './platform/safe-secret-store'
import { PreferencesStore } from './preferences/store'
import type { RunEngine } from './runs/engine'

// One data folder for every way Lite runs (from source or installed, on any OS), whatever name the installer gives the app.
app.setPath('userData', join(app.getPath('appData'), 'diagnara-lite'))

const layout = appLayout({
  packaged: app.isPackaged,
  appPath: app.getAppPath(),
  resourcesPath: process.resourcesPath,
  userDataDir: app.getPath('userData'),
  env: process.env
})

let mainWindow: BrowserWindow | undefined

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    icon: paths(layout).icon,
    width: 1320,
    height: 860,
    minWidth: 960,
    minHeight: 600,
    title: 'Diagnara Lite',
    backgroundColor: '#f8fafc',
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true
    }
  })
  win.once('ready-to-show', () => win.show())
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) void win.loadURL(devUrl)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
  return win
}

void app.whenReady().then(() => {
  try {
    prepareWorkspace(layout)
  } catch (error) {
    // Keep starting: Settings and the Company context screen show what is missing, and the engineer can fix the folder.
    const detail = error instanceof Error ? error.message : String(error)
    console.error('[workspace]', detail)
    dialog.showErrorBox('Diagnara Lite could not prepare its workspace', `${layout.workspaceDir}\n\n${detail}`)
  }
  // From source the bundle is Electron's, so without this the dock shows the default Electron icon.
  app.dock?.setIcon(nativeImage.createFromPath(paths(layout).icon))
  // Read before Bootstrap, which takes the AI provider from it (story 003).
  const preferences = new PreferencesStore(process.env.LITE_PREFERENCES_FILE ?? join(app.getPath('userData'), 'preferences.json'))
  const bootstrap = new Bootstrap(layout, app.getPath('userData'), {
    // Smoke tests use a throwaway file, so test keys never land next to the engineer's real ones.
    secrets: new SafeSecretStore(process.env.LITE_SECRETS_FILE ?? join(app.getPath('userData'), 'secrets.json')),
    openBrowser: (url) => void shell.openExternal(url),
    homeDir: homedir(),
    preferences
  })
  powerMonitor.on('resume', () => bootstrap.pipelines?.notifyWake())
  bootstrap.on('log', (line: string) => console.log('[bootstrap]', line))
  registerIpc(bootstrap, layout, () => mainWindow?.webContents)
  registerPreferencesIpc(preferences)
  // Every pipeline plays a sound for errors Lite has never seen, unless it is turned off in Settings.
  const errorSound = new ErrorSoundAlert({
    preferences: () => preferences.get().errorSound,
    play: (sound) => playSystemSound(sound, (error) => console.error('[error-sound]', error.message)),
    now: () => Date.now()
  })
  bootstrap.on('pipelines', (pipelines: PipelineService) =>
    pipelines.on('new-signatures', (r: { created: SignatureSummary[]; regressions: SignatureSummary[] }) => errorSound.onTick(r))
  )
  bootstrap.on('engine', (engine: RunEngine) =>
    wireNotifications(engine, () => mainWindow, (runId) => mainWindow?.webContents.send(IPC.runs.focus, runId))
  )
  bootstrap.on('investigator', (investigator: Investigator) =>
    wireVerdictNotifications(investigator, () => mainWindow, (runId) => mainWindow?.webContents.send(IPC.runs.focus, runId))
  )
  wireAlertNotifications(bootstrap, () => mainWindow)
  mainWindow = createWindow()
  void bootstrap.start()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow()
  })

  let closing = false
  app.on('before-quit', (event) => {
    if (closing) return
    closing = true
    event.preventDefault()
    void bootstrap.close().finally(() => app.quit())
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
