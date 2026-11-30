import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const APP_NAME = 'Diagnara Lite'
const BUNDLE_ID = 'com.diagnara.lite'

/**
 * Copies Electron.app into "<targetDir>/Diagnara Lite.app" with the name and bundle id of Lite, so the Dock and the
 * menu bar show "Diagnara Lite" instead of "Electron". Lite runs unpackaged, and macOS reads that name from the bundle,
 * not from the running app. Returns the path of the executable.
 */
export function brandElectronApp({ source, targetDir }) {
  const app = join(targetDir, `${APP_NAME}.app`)
  const exec = join(app, 'Contents/MacOS/Electron')
  if (existsSync(exec) && readPlist(app, 'CFBundleVersion') === readPlist(source, 'CFBundleVersion')) return exec
  rmSync(app, { recursive: true, force: true })
  mkdirSync(targetDir, { recursive: true })
  execFileSync('cp', ['-R', source, app])
  const plist = join(app, 'Contents/Info.plist')
  for (const [key, value] of [['CFBundleName', APP_NAME], ['CFBundleDisplayName', APP_NAME], ['CFBundleIdentifier', BUNDLE_ID]]) {
    execFileSync('plutil', ['-replace', key, '-string', value, plist])
  }
  // Editing Info.plist breaks the ad-hoc signature, and macOS kills unsigned apps on Apple Silicon.
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'pipe' })
  return exec
}

function readPlist(app, key) {
  return execFileSync('plutil', ['-extract', key, 'raw', join(app, 'Contents/Info.plist')], { encoding: 'utf8' }).trim()
}

// node scripts/electron-app.mjs <electron-vite args>: runs electron-vite with the branded bundle on macOS.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const appDir = join(dirname(fileURLToPath(import.meta.url)), '..')
  const env = { ...process.env }
  if (process.platform === 'darwin' && !env.ELECTRON_EXEC_PATH) {
    env.ELECTRON_EXEC_PATH = brandElectronApp({
      source: join(appDir, 'node_modules/electron/dist/Electron.app'),
      targetDir: join(appDir, 'node_modules/.cache/diagnara-lite')
    })
  }
  const child = spawn(join(appDir, 'node_modules/.bin/electron-vite'), process.argv.slice(2), { stdio: 'inherit', env })
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
}
