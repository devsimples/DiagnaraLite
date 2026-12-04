import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { appLayout, prepareWorkspace } from '../src/main/app/layout'
import { paths } from '../src/main/config'

const repo = resolve(__dirname, '..')

describe('appLayout', () => {
  it('uses the source folder for everything when running from source', () => {
    expect(appLayout({ packaged: false, appPath: '/src/lite', resourcesPath: '/ignored', userDataDir: '/data', env: {} })).toEqual({
      packaged: false,
      resourcesDir: '/src/lite',
      workspaceDir: '/src/lite'
    })
  })

  it('reads bundled files from the resources folder and writes to a workspace under userData when installed', () => {
    expect(appLayout({ packaged: true, appPath: '/App/app.asar', resourcesPath: '/App/Resources', userDataDir: '/data', env: {} })).toEqual({
      packaged: true,
      resourcesDir: join('/App/Resources', 'lite'),
      workspaceDir: join('/data', 'workspace')
    })
  })

  it('lets LITE_WORKSPACE_DIR move the workspace', () => {
    const layout = appLayout({ packaged: true, appPath: '/a', resourcesPath: '/r', userDataDir: '/data', env: { LITE_WORKSPACE_DIR: '/elsewhere' } })
    expect(layout.workspaceDir).toBe('/elsewhere')
  })
})

describe('paths', () => {
  const layout = { resourcesDir: '/res', workspaceDir: '/work' }

  it('reads bundled, read-only files from the resources folder', () => {
    const p = paths(layout, {})
    expect(p.composeFile).toBe(join('/res', 'docker-compose.yml'))
    expect(p.migrations).toBe(join('/res', 'drizzle'))
    expect(p.sessionRules).toBe(join('/res', 'prompts', 'lite-session.md'))
    expect(p.icon).toBe(join('/res', 'resources', 'icon.png'))
    expect(p.catalog.example).toBe(join('/res', 'catalog.example.yaml'))
    expect(p.companyContext.example).toBe(join('/res', 'CONTEXT.example.md'))
  })

  it('keeps the engineer files in the workspace', () => {
    const p = paths(layout, {})
    expect(p.appRoot).toBe('/work')
    expect(p.catalog.file).toBe(join('/work', 'catalog.yaml'))
    expect(p.companyContext.file).toBe(join('/work', 'CONTEXT.md'))
  })

  it('lets LITE_CATALOG_FILE and LITE_CONTEXT_FILE override the engineer files', () => {
    const p = paths(layout, { LITE_CATALOG_FILE: '/x/catalog.yaml', LITE_CONTEXT_FILE: '/x/CONTEXT.md' })
    expect(p.catalog.file).toBe('/x/catalog.yaml')
    expect(p.companyContext.file).toBe('/x/CONTEXT.md')
  })

  it('points at files that ship with the source', () => {
    const p = paths({ resourcesDir: repo, workspaceDir: repo }, {})
    for (const file of [p.composeFile, p.migrations, p.sessionRules, p.icon, p.catalog.example, p.companyContext.example, p.claudeMd]) {
      expect(existsSync(file), file).toBe(true)
    }
  })
})

describe('prepareWorkspace', () => {
  const setup = () => {
    const root = mkdtempSync(join(tmpdir(), 'lite-layout-'))
    const resourcesDir = join(root, 'res')
    mkdirSync(resourcesDir)
    writeFileSync(join(resourcesDir, 'CLAUDE.md'), '# Lite v2\n@CONTEXT.md\n')
    writeFileSync(join(resourcesDir, 'catalog.example.yaml'), 'apps: {}\n')
    writeFileSync(join(resourcesDir, 'CONTEXT.example.md'), '# Company context\n')
    return { resourcesDir, workspaceDir: join(root, 'work') }
  }

  it('creates the workspace and copies CLAUDE.md, so the chat started there finds it', () => {
    const layout = setup()
    prepareWorkspace(layout)
    expect(readFileSync(join(layout.workspaceDir, 'CLAUDE.md'), 'utf8')).toBe('# Lite v2\n@CONTEXT.md\n')
  })

  it('copies the examples CLAUDE.md points to, so the chat can follow them', () => {
    const layout = setup()
    prepareWorkspace(layout)
    expect(readFileSync(join(layout.workspaceDir, 'catalog.example.yaml'), 'utf8')).toBe('apps: {}\n')
    expect(readFileSync(join(layout.workspaceDir, 'CONTEXT.example.md'), 'utf8')).toBe('# Company context\n')
  })

  it('replaces an older CLAUDE.md but never touches the engineer files', () => {
    const layout = setup()
    mkdirSync(layout.workspaceDir)
    writeFileSync(join(layout.workspaceDir, 'CLAUDE.md'), '# Lite v1\n')
    writeFileSync(join(layout.workspaceDir, 'CONTEXT.md'), '# Acme\n')
    prepareWorkspace(layout)
    expect(readFileSync(join(layout.workspaceDir, 'CLAUDE.md'), 'utf8')).toBe('# Lite v2\n@CONTEXT.md\n')
    expect(readFileSync(join(layout.workspaceDir, 'CONTEXT.md'), 'utf8')).toBe('# Acme\n')
  })

  it('does nothing when running from source, where both folders are the same', () => {
    const layout = setup()
    prepareWorkspace({ resourcesDir: layout.resourcesDir, workspaceDir: layout.resourcesDir })
    expect(readFileSync(join(layout.resourcesDir, 'CLAUDE.md'), 'utf8')).toBe('# Lite v2\n@CONTEXT.md\n')
  })
})
