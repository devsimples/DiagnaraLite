import { accessSync, constants, statSync } from 'node:fs'
import { posix, win32 } from 'node:path'

const WINDOWS_EXTENSIONS = ['.COM', '.EXE', '.BAT', '.CMD']

function isExecutableFile(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false
    if (process.platform !== 'win32') accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Looks `command` up on the PATH of `env`, like `which` on macOS and Linux and `where` on Windows.
 * Returns the full path of the first match, or undefined.
 */
export function findOnPath(
  command: string,
  env: NodeJS.ProcessEnv,
  o: { platform?: NodeJS.Platform; isExecutable?: (file: string) => boolean } = {}
): string | undefined {
  const platform = o.platform ?? process.platform
  const isExecutable = o.isExecutable ?? isExecutableFile
  const windows = platform === 'win32'
  // Windows keeps the variable as "Path"; Node only makes it case-insensitive for process.env itself.
  const pathValue = windows ? Object.entries(env).find(([k]) => k.toUpperCase() === 'PATH')?.[1] : env.PATH
  const dirs = (pathValue ?? '').split(windows ? ';' : ':').filter(Boolean)
  const join = windows ? win32.join : posix.join
  const names = windows && !win32.extname(command) ? (env.PATHEXT?.split(';').filter(Boolean) ?? WINDOWS_EXTENSIONS).map((ext) => command + ext) : [command]
  for (const dir of dirs) {
    for (const name of names) {
      const file = join(dir, name)
      if (isExecutable(file)) return file
    }
  }
  return undefined
}

/**
 * Finds the program a provider command names: a path (absolute, or relative to `cwd` when it has a folder in it)
 * or a bare name looked up on the PATH. On Windows a path without an extension also tries PATHEXT.
 */
export function findProgram(
  command: string,
  env: NodeJS.ProcessEnv,
  o: { platform?: NodeJS.Platform; cwd?: string; isExecutable?: (file: string) => boolean } = {}
): string | undefined {
  const platform = o.platform ?? process.platform
  const isExecutable = o.isExecutable ?? isExecutableFile
  const windows = platform === 'win32'
  const path = windows ? win32 : posix
  const hasFolder = windows ? /[\\/]/.test(command) : command.includes('/')
  if (!hasFolder) return findOnPath(command, env, { platform, isExecutable })
  const file = path.resolve(o.cwd ?? process.cwd(), command)
  const candidates = windows && !win32.extname(file) ? [file, ...(env.PATHEXT?.split(';').filter(Boolean) ?? WINDOWS_EXTENSIONS).map((ext) => file + ext)] : [file]
  return candidates.find((f) => isExecutable(f))
}
