import { execFile } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import { findProgram } from './find-program'

const run = promisify(execFile)

/** Claude Code version that has every flag Lite relies on (`--permission-prompts` is the newest). */
export const MIN_CLAUDE_VERSION = '2.1.259'

export function extractMarked(output: string): string | undefined {
  const match = /__LITE_BEGIN__([\s\S]*?)__LITE_END__/.exec(output)
  return match?.[1]
}

export function parseClaudeVersion(output: string): string | undefined {
  return /(\d+\.\d+\.\d+)/.exec(output)?.[1]
}

export function isVersionAtLeast(version: string, minimum: string): boolean {
  const a = version.split('.').map(Number)
  const b = minimum.split('.').map(Number)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    if (x !== y) return x > y
  }
  return true
}

/**
 * Apps opened from Finder or a desktop launcher get a minimal PATH. Ask the user's login shell for the real one,
 * so `claude`, `docker` and the stdio MCP servers they start can be found. Windows apps already get the user's PATH.
 */
export async function loginShellEnv(o: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {}): Promise<NodeJS.ProcessEnv> {
  const platform = o.platform ?? process.platform
  const inherited = o.env ?? process.env
  if (platform === 'win32') return { ...inherited }
  const shell = inherited.SHELL ?? (platform === 'darwin' ? '/bin/zsh' : '/bin/sh')
  try {
    // `env` prints PATH joined by colons in every shell; fish's own `$PATH` would be joined by spaces.
    const { stdout } = await run(shell, ['-ilc', 'echo __LITE_BEGIN__; env; echo __LITE_END__'], { timeout: 10_000 })
    const path = pathFromEnv(stdout)
    if (path) return { ...inherited, PATH: path }
  } catch {
    // Fall back to the inherited environment.
  }
  return { ...inherited }
}

/** The PATH line of `env` output printed between the markers. */
export function pathFromEnv(output: string): string | undefined {
  const block = /__LITE_BEGIN__([\s\S]*?)__LITE_END__/.exec(output)?.[1]
  return block?.split('\n').find((line) => line.startsWith('PATH='))?.slice('PATH='.length)
}

/** What looking for an AI provider's program found. */
export type Detection = { kind: 'found'; path: string; version: string } | { kind: 'missing'; detail: string } | { kind: 'error'; detail: string }

const firstLine = (error: unknown) => (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? ''

/** Finds `command` (a name on PATH or an absolute path) and reads its `--version`. Never throws. */
export async function detectProgram(
  command: string,
  env: NodeJS.ProcessEnv,
  o: { platform?: NodeJS.Platform; isExecutable?: (file: string) => boolean } = {}
): Promise<Detection> {
  const platform = o.platform ?? process.platform
  const path = findProgram(command, env, o) ?? ''
  if (!path) {
    const isPath = isAbsolute(command) || command.includes('/') || (platform === 'win32' && command.includes('\\'))
    return { kind: 'missing', detail: isPath ? `${command} does not exist` : `'${command}' was not found in PATH` }
  }
  // Node refuses to start .cmd and .bat files without a shell, and npm installs CLIs on Windows as .cmd scripts.
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(path)) {
    return { kind: 'error', detail: `${path} is a .cmd script, which Lite cannot start yet. Install the program with its native installer, so a .exe is on the PATH.` }
  }
  try {
    const { stdout } = await run(path, ['--version'], { env, timeout: 15_000 })
    const version = parseClaudeVersion(stdout)
    if (!version) return { kind: 'error', detail: `unrecognized version from ${path}: ${stdout.trim()}` }
    return { kind: 'found', path, version }
  } catch (error) {
    return { kind: 'error', detail: `${path} --version failed: ${firstLine(error)}` }
  }
}

export async function dockerServerVersion(env: NodeJS.ProcessEnv): Promise<string> {
  const { stdout } = await run('docker', ['info', '--format', '{{.ServerVersion}}'], { env, timeout: 15_000 })
  return stdout.trim()
}

export async function composeUp(composeFile: string, env: NodeJS.ProcessEnv): Promise<void> {
  await run('docker', ['compose', '-f', composeFile, 'up', '-d', '--wait'], { env, timeout: 180_000 })
}

/** Output of `claude mcp list` in `cwd`. Slow: Claude Code health-checks every server. */
export async function listMcpServers(claudePath: string, env: NodeJS.ProcessEnv, cwd: string): Promise<string> {
  const { stdout, stderr } = await run(claudePath, ['mcp', 'list'], { env, cwd, timeout: 180_000 })
  return `${stdout}\n${stderr}`
}
