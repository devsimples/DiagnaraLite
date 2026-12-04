import { copyFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * Where Lite reads its bundled files and where it writes the engineer's files (ADR 0001).
 * From source both are the repository. Installed, the bundled files are read-only and replaced on every update,
 * so the engineer's files and the folder Claude Code starts in live under userData instead.
 */
export interface AppLayout {
  packaged: boolean
  /** Read-only files that ship with Lite: prompts, migrations, docker-compose.yml, examples, CLAUDE.md, icon. */
  resourcesDir: string
  /** Writable folder with CLAUDE.md, CONTEXT.md and catalog.yaml. The general chat and the Claude Code probes run here. */
  workspaceDir: string
}

export function appLayout(o: { packaged: boolean; appPath: string; resourcesPath: string; userDataDir: string; env: NodeJS.ProcessEnv }): AppLayout {
  if (!o.packaged) return { packaged: false, resourcesDir: o.appPath, workspaceDir: o.appPath }
  return {
    packaged: true,
    // electron-builder copies them here as extraResources, outside app.asar, so Docker and Claude Code can read them.
    resourcesDir: join(o.resourcesPath, 'lite'),
    workspaceDir: o.env.LITE_WORKSPACE_DIR ?? join(o.userDataDir, 'workspace')
  }
}

/** Files of the workspace that belong to Lite: CLAUDE.md and the examples it tells the chat to follow. */
const LITE_WORKSPACE_FILES = ['CLAUDE.md', 'catalog.example.yaml', 'CONTEXT.example.md']

/** Creates the workspace and refreshes the files that belong to Lite. CONTEXT.md and catalog.yaml are left alone. */
export function prepareWorkspace(layout: Pick<AppLayout, 'resourcesDir' | 'workspaceDir'>): void {
  if (resolve(layout.resourcesDir) === resolve(layout.workspaceDir)) return
  mkdirSync(layout.workspaceDir, { recursive: true })
  for (const file of LITE_WORKSPACE_FILES) copyFileSync(join(layout.resourcesDir, file), join(layout.workspaceDir, file))
}
