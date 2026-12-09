import { homedir } from 'node:os'
import { ipcMain, type WebContents } from 'electron'
import type { ContextFileId } from '@shared/context'
import { AI_PROVIDERS, type AiProviderId } from '@shared/ai-provider'
import { IPC } from '@shared/ipc'
import type { StartRunInput } from '@shared/runs'
import type { PreferencesPatch } from '@shared/preferences'
import type { SignatureStatus } from '@shared/signals'
import { listSystemSounds, playSystemSound } from '../notify/system-sound'
import type { PreferencesStore } from '../preferences/store'
import type { PipelineService } from '../pipelines/service'
import type { Bootstrap } from '../app/bootstrap'
import { paths } from '../config'
import { removeLogSource, setLogSource, setMcpAvailable, setMcpTools } from '../catalog/edit'
import { LOG_SOURCE_NAME, type LogSourceInput } from '@shared/log-sources'
import { contextFileSpecs, readContextFile, saveContextFile, validateContextFile } from '../context/context-files'
import type { RunEngine, RunEventMessage } from '../runs/engine'
import type { Reviewer } from '../reviews/reviewer'

export function registerIpc(bootstrap: Bootstrap, layout: { resourcesDir: string; workspaceDir: string }, getTarget: () => WebContents | undefined): void {
  const engine = (): RunEngine => {
    if (!bootstrap.engine) throw new Error('the environment is not ready yet, see Settings')
    return bootstrap.engine
  }
  const send = (channel: string, value: unknown) => {
    const target = getTarget()
    if (target && !target.isDestroyed()) target.send(channel, value)
  }

  ipcMain.handle(IPC.system.status, () => bootstrap.status)
  ipcMain.handle(IPC.system.retry, async () => {
    await bootstrap.start()
    return bootstrap.status
  })
  ipcMain.handle(IPC.system.mcpTools, (_e, refresh: boolean) => bootstrap.mcpTools(refresh))
  // Settings > AI provider (story 003). Changes reach the renderer through system.changed.
  const providerId = (id: unknown): AiProviderId => {
    if (!AI_PROVIDERS.includes(id as AiProviderId)) throw new Error(`unknown AI provider: ${String(id)}`)
    return id as AiProviderId
  }
  ipcMain.handle(IPC.ai.check, (_e, id: unknown) => bootstrap.checkProvider(providerId(id)))
  ipcMain.handle(IPC.ai.setCommand, (_e, id: unknown, command: unknown) => bootstrap.setProviderCommand(providerId(id), String(command ?? '')))
  ipcMain.handle(IPC.ai.switchPreview, (_e, id: unknown) => bootstrap.switchPreview(providerId(id)))
  ipcMain.handle(IPC.ai.switch, (_e, id: unknown) => bootstrap.switchProvider(providerId(id)))
  bootstrap.on('changed', (status) => send(IPC.system.changed, status))

  ipcMain.handle(IPC.runs.list, () => (bootstrap.engine ? bootstrap.engine.list() : []))
  ipcMain.handle(IPC.runs.get, async (_e, id: string) => (await engine().get(id)) ?? null)
  ipcMain.handle(IPC.runs.events, (_e, id: string, afterSeq?: number) => engine().events(id, afterSeq))
  ipcMain.handle(IPC.runs.startChat, (_e, input: StartRunInput) => engine().startChat(input))
  ipcMain.handle(IPC.runs.send, (_e, id: string, text: string) => engine().send(id, text))
  ipcMain.handle(IPC.runs.interrupt, (_e, id: string) => engine().interrupt(id))
  ipcMain.handle(IPC.runs.rename, (_e, id: string, name: string) => engine().rename(id, name))
  ipcMain.handle(IPC.runs.remove, (_e, id: string) => engine().remove(id))
  ipcMain.handle(IPC.runs.removeMany, (_e, ids: string[]) => engine().removeMany(ids))
  ipcMain.handle(IPC.runs.removeFinishedBefore, (_e, days: number) => engine().removeFinishedBefore(new Date(Date.now() - days * 86_400_000)))
  ipcMain.handle(IPC.runs.allowAndResume, (_e, id: string, tool: string) => {
    if (!bootstrap.investigator) throw new Error('the environment is not ready yet, see Settings')
    return bootstrap.investigator.allowAndResume(id, tool)
  })
  const contextFiles = contextFileSpecs(paths(layout), homedir())
  const contextFile = (id: ContextFileId) => {
    const spec = contextFiles[id]
    if (!spec) throw new Error(`unknown context file: ${String(id)}`)
    return spec
  }
  ipcMain.handle(IPC.context.get, (_e, id: ContextFileId) => readContextFile(contextFile(id)))
  ipcMain.handle(IPC.context.validate, (_e, id: ContextFileId, content: string) => validateContextFile(contextFile(id), content))
  ipcMain.handle(IPC.context.save, (_e, id: ContextFileId, content: string, expectedVersion: string | null) => {
    const saved = saveContextFile(contextFile(id), content, expectedVersion)
    if (id === 'catalog') bootstrap.refreshCatalogStatus()
    return saved
  })
  // The MCP servers tab edits catalog.yaml through the same validated, conflict-checked save as the editor.
  const editCatalog = (edit: (yaml: string) => string) => {
    const spec = contextFile('catalog')
    const current = readContextFile(spec)
    saveContextFile(spec, edit(current.exists ? current.content : ''), current.version)
    bootstrap.refreshCatalogStatus()
  }
  ipcMain.handle(IPC.context.mcpAvailable, (_e, change: { name: string; available: boolean; sameAs?: string }) =>
    editCatalog((yaml) => {
      const r = setMcpAvailable(yaml, change)
      if (!r.ok) throw new Error(r.error)
      return r.yaml
    })
  )
  ipcMain.handle(IPC.context.mcpTools, (_e, key: string, tools: string[]) => editCatalog((yaml) => setMcpTools(yaml, key, tools)))
  ipcMain.handle(IPC.tickets.get, async (_e, key: string) => (bootstrap.sandboxJira ? ((await bootstrap.sandboxJira.get(key)) ?? null) : null))

  const pipelines = (): PipelineService => {
    if (!bootstrap.pipelines) throw new Error('the environment is not ready yet, see Settings')
    return bootstrap.pipelines
  }
  ipcMain.handle(IPC.pipelines.list, () => (bootstrap.pipelines ? bootstrap.pipelines.list() : []))
  ipcMain.handle(IPC.pipelines.validate, (_e, yaml: string) => pipelines().validate(yaml))
  ipcMain.handle(IPC.pipelines.create, (_e, yaml: string) => pipelines().create(yaml))
  ipcMain.handle(IPC.pipelines.update, (_e, id: string, yaml: string) => pipelines().update(id, yaml))
  ipcMain.handle(IPC.pipelines.remove, (_e, id: string) => pipelines().remove(id))
  ipcMain.handle(IPC.pipelines.rename, (_e, id: string, name: string) => pipelines().rename(id, name))
  ipcMain.handle(IPC.pipelines.activate, (_e, id: string) => pipelines().activate(id))
  ipcMain.handle(IPC.pipelines.pause, (_e, id: string) => pipelines().pause(id))
  ipcMain.handle(IPC.pipelines.runNow, (_e, id: string) => pipelines().runNow(id))
  ipcMain.handle(IPC.pipelines.ticks, (_e, id: string) => pipelines().ticks(id))
  ipcMain.handle(IPC.pipelines.catalog, () => pipelines().catalog())
  ipcMain.handle(IPC.pipelines.review, (_e, id: string) => pipelines().review(id))
  ipcMain.handle(IPC.pipelines.dryRun, (_e, id: string) => pipelines().dryRun(id))
  ipcMain.handle(IPC.signatures.list, () => (bootstrap.pipelines ? bootstrap.pipelines.listSignatures() : []))
  ipcMain.handle(IPC.signatures.samples, (_e, id: string) => pipelines().signatureSamples(id))
  ipcMain.handle(IPC.signatures.setStatus, (_e, id: string, status: SignatureStatus) => pipelines().setSignatureStatus(id, status))
  ipcMain.handle(IPC.signatures.investigate, (_e, id: string) => {
    if (!bootstrap.investigator) throw new Error('the environment is not ready yet, see Settings')
    return bootstrap.investigator.investigate(id)
  })
  ipcMain.handle(IPC.signatures.chat, (_e, id: string) => {
    if (!bootstrap.investigator) throw new Error('the environment is not ready yet, see Settings')
    return bootstrap.investigator.chat(id)
  })
  ipcMain.handle(IPC.dashboard.stats, () => bootstrap.dashboardStats())
  ipcMain.handle(IPC.reviews.list, (_e, pipelineId?: string) => (bootstrap.reviewer ? bootstrap.reviewer.list(100, pipelineId) : []))
  ipcMain.handle(IPC.reviews.get, async (_e, id: string) => (bootstrap.reviewer ? ((await bootstrap.reviewer.get(id)) ?? null) : null))
  const wireReviewer = (r: Reviewer) => r.on('reviews-changed', () => send(IPC.reviews.changed, null))
  if (bootstrap.reviewer) wireReviewer(bootstrap.reviewer)
  bootstrap.on('reviewer', wireReviewer)
  // Settings > Log sources (spec 002): the entry goes to catalog.yaml through the validated save, the keys to the encrypted store.
  ipcMain.handle(IPC.logSources.test, async (_e, name: string) => {
    const result = await pipelines().logSources.test(name)
    await bootstrap.publishLogSources()
    return result
  })
  ipcMain.handle(IPC.logSources.testInput, (_e, input: LogSourceInput) => pipelines().logSources.testInput(input))
  ipcMain.handle(IPC.logSources.save, async (_e, input: LogSourceInput, isNew: boolean) => {
    if (!LOG_SOURCE_NAME.test(input.name)) throw new Error('use lowercase letters, numbers and dashes for the name')
    if (isNew && pipelines().catalog().catalog?.logSources[input.name]) throw new Error(`a log source named '${input.name}' already exists`)
    editCatalog((yaml) => setLogSource(yaml, input.name, input.entry))
    await pipelines().logSources.storeSecrets(input.name, input.entry, input.secrets)
    await bootstrap.publishLogSources()
    // Test right away, so the row shows the real state instead of Not tested. A failed test still keeps what was saved.
    void pipelines()
      .logSources.test(input.name)
      .then(() => bootstrap.publishLogSources())
      .catch(() => undefined)
  })
  ipcMain.handle(IPC.logSources.remove, async (_e, name: string) => {
    const users = (await pipelines().pipelineSources()).filter((p) => p.connection === name).map((p) => p.name)
    if (users.length) throw new Error(`'${name}' is used by ${users.join(', ')}. Point those pipelines to another log source first.`)
    editCatalog((yaml) => removeLogSource(yaml, name))
    await pipelines().logSources.forget(name)
    await bootstrap.publishLogSources()
  })
  ipcMain.handle(IPC.logSources.signIn, async (_e, name: string) => {
    await pipelines().logSources.signIn(name)
    await bootstrap.publishLogSources()
  })

  const wirePipelines = (p: PipelineService) => {
    p.on('pipelines-changed', () => send(IPC.pipelines.changed, null))
    p.on('signatures-changed', () => send(IPC.signatures.changed, null))
  }
  if (bootstrap.pipelines) wirePipelines(bootstrap.pipelines)
  bootstrap.on('pipelines', wirePipelines)

  const wire = (e: RunEngine) => {
    e.on('run-updated', (run) => send(IPC.runs.updated, run))
    e.on('run-event', (event: RunEventMessage) => send(IPC.runs.event, event))
    e.on('run-deleted', (m: { runId: string }) => send(IPC.runs.deleted, m.runId))
    // A deleted investigation may move its signature back to New.
    e.on('run-deleted', () => send(IPC.signatures.changed, null))
    e.on('error-log', (error) => console.error('[engine]', error))
  }
  if (bootstrap.engine) wire(bootstrap.engine)
  bootstrap.on('engine', wire)
}

/** Preferences live in a local file, so these work before Docker and the database are up. */
export function registerPreferencesIpc(prefs: PreferencesStore): void {
  ipcMain.handle(IPC.preferences.get, () => prefs.get())
  // The AI provider changes only through IPC.ai, which checks running turns and swaps the engine's launcher.
  ipcMain.handle(IPC.preferences.update, (_e, patch: PreferencesPatch) => prefs.update(patch.errorSound ? { errorSound: patch.errorSound } : {}))
  ipcMain.handle(IPC.preferences.sounds, () => listSystemSounds())
  ipcMain.handle(IPC.preferences.testSound, (_e, sound: string) => {
    if (!listSystemSounds().includes(sound)) throw new Error(`unknown system sound: ${sound}`)
    playSystemSound(sound, (error) => console.error('[error-sound]', error.message))
  })
}
