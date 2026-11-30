import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
// @ts-expect-error plain ESM script without types
import { APP_NAME, brandElectronApp } from '../scripts/electron-app.mjs'

const appRoot = resolve(__dirname, '..')
const source = join(appRoot, 'node_modules/electron/dist/Electron.app')
const work = mkdtempSync(join(tmpdir(), 'electron-app-'))
afterAll(() => rmSync(work, { recursive: true, force: true }))

const plist = (app: string, key: string) =>
  execFileSync('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, join(app, 'Contents/Info.plist')], { encoding: 'utf8' }).trim()

describe.runIf(process.platform === 'darwin')('branded Electron app', () => {
  it('copies Electron into a signed bundle the Dock shows as Diagnara Lite', () => {
    const exec = brandElectronApp({ source, targetDir: work })

    const app = join(work, `${APP_NAME}.app`)
    expect(exec).toBe(join(app, 'Contents/MacOS/Electron'))
    expect(plist(app, 'CFBundleName')).toBe('Diagnara Lite')
    expect(plist(app, 'CFBundleDisplayName')).toBe('Diagnara Lite')
    expect(plist(app, 'CFBundleIdentifier')).not.toBe(plist(source, 'CFBundleIdentifier'))
    // A broken signature makes macOS kill the app on Apple Silicon.
    expect(() => execFileSync('codesign', ['--verify', '--deep', app], { stdio: 'pipe' })).not.toThrow()
  })

  it('reuses the bundle while Electron has not changed', () => {
    const plistFile = join(work, `${APP_NAME}.app`, 'Contents/Info.plist')
    const before = statSync(plistFile).mtimeMs

    brandElectronApp({ source, targetDir: work })

    expect(statSync(plistFile).mtimeMs).toBe(before)
  })
})
