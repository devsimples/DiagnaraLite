import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { LiteDatabase } from '../src/main/db/client'
import { RunEngine } from '../src/main/runs/engine'
import { RunRepository } from '../src/main/runs/repo'
import { FakeLauncher } from './helpers/fake-claude'
import { freshTestDatabase } from './helpers/test-db'

let db: LiteDatabase
let repo: RunRepository
let launcher: FakeLauncher
let engine: RunEngine

beforeAll(async () => {
  db = await freshTestDatabase()
  repo = new RunRepository(db.orm)
})
afterAll(async () => db.close())
beforeEach(() => {
  launcher = new FakeLauncher()
  engine = new RunEngine(repo, launcher, { defaultCwd: '/tmp', idleCloseMs: 60_000 })
})

const result = (extra: object = {}) => ({ type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0.02, num_turns: 2, ...extra })

describe('RunEngine', () => {
  it('renames a run, trimming the name, and tells the UI', async () => {
    const run = await engine.startChat({ prompt: 'x', name: 'chat · old' })
    const updates: string[] = []
    engine.on('run-updated', (r: { name: string }) => updates.push(r.name))
    await engine.rename(run.id, '  checkout errors  ')
    expect((await repo.get(run.id))?.name).toBe('checkout errors')
    expect(updates).toEqual(['checkout errors'])
  })

  it('refuses an empty name and keeps the old one', async () => {
    const run = await engine.startChat({ prompt: 'x', name: 'chat · keep' })
    await expect(engine.rename(run.id, '   ')).rejects.toThrow('the name cannot be empty')
    expect((await repo.get(run.id))?.name).toBe('chat · keep')
  })

  it('starts a chat run with a Lite-chosen session id and name, and sends the prompt', async () => {
    const run = await engine.startChat({ prompt: 'olá', name: 'chat · teste' })
    const p = launcher.last
    expect(p.spec).toMatchObject({ mode: 'start', sessionId: run.id, name: 'chat · teste', cwd: '/tmp' })
    expect(p.sent).toEqual(['olá'])
    expect((await repo.get(run.id))?.status).toBe('running')
  })

  it('stores every event in order and completes on a successful result', async () => {
    const run = await engine.startChat({ prompt: 'x' })
    const p = launcher.last
    p.emit({ type: 'system', subtype: 'init', model: 'm', cwd: '/tmp', claude_code_version: '2', mcp_servers: [] })
    p.emit({ type: 'assistant', message: { content: [{ type: 'text', text: 'oi' }] } })
    p.emit(result())
    await engine.settle()
    const events = await repo.events(run.id)
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3])
    expect(await repo.get(run.id)).toMatchObject({ status: 'completed', costUsd: 0.02, turns: 2 })
    expect(await repo.isSessionCreated(run.id)).toBe(true)
  })

  it('writes to the live process when the user sends a message', async () => {
    const run = await engine.startChat({ prompt: 'x' })
    const p = launcher.last
    p.emit(result())
    await engine.settle()
    await engine.send(run.id, 'mais uma')
    expect(launcher.launched).toHaveLength(1)
    expect(p.sent).toEqual(['x', 'mais uma'])
    expect((await repo.get(run.id))?.status).toBe('running')
  })

  it('resumes the same session when the process is gone', async () => {
    const run = await engine.startChat({ prompt: 'x' })
    const first = launcher.last
    first.emit({ type: 'system', subtype: 'init', model: 'm', cwd: '/tmp', claude_code_version: '2', mcp_servers: [] })
    first.emit(result())
    first.exit(0)
    await engine.settle()
    await engine.send(run.id, 'continua')
    const second = launcher.last
    expect(launcher.launched).toHaveLength(2)
    expect(second.spec).toMatchObject({ mode: 'resume', sessionId: run.id })
    expect(second.sent).toEqual(['continua'])
    second.emit({ type: 'user', message: { content: 'continua' } })
    await engine.settle()
    expect((await repo.events(run.id)).at(-1)?.seq).toBe(3)
  })

  it('starts a chat with the chosen model and effort, and resumes with the same ones', async () => {
    const run = await engine.startChat({ prompt: 'x', model: 'sonnet', effort: 'low' })
    const first = launcher.last
    expect(first.spec).toMatchObject({ model: 'sonnet', effort: 'low' })
    first.emit({ type: 'system', subtype: 'init', model: 'claude-sonnet-5-5', cwd: '/tmp', claude_code_version: '2', mcp_servers: [] })
    first.emit(result())
    first.exit(0)
    await engine.settle()
    await engine.send(run.id, 'continua')
    expect(launcher.last.spec).toMatchObject({ mode: 'resume', model: 'sonnet', effort: 'low' })
  })

  it('records the model Claude Code resolved for the session', async () => {
    const run = await engine.startChat({ prompt: 'x', model: 'sonnet' })
    launcher.last.emit({ type: 'system', subtype: 'init', model: 'claude-sonnet-5-5', cwd: '/tmp', claude_code_version: '2', mcp_servers: [] })
    await engine.settle()
    expect((await repo.get(run.id))?.model).toBe('claude-sonnet-5-5')
  })

  it('reports the effort the run was started with, or null for the Claude Code default', async () => {
    const chosen = await engine.startChat({ prompt: 'x', effort: 'xhigh' })
    const fallback = await engine.startChat({ prompt: 'y' })
    expect((await repo.get(chosen.id))?.effort).toBe('xhigh')
    expect((await repo.get(fallback.id))?.effort).toBeNull()
  })

  it('marks the run failed when the process exits without a result', async () => {
    const run = await engine.startChat({ prompt: 'x' })
    launcher.last.exit(1, null, 'boom')
    await engine.settle()
    expect(await repo.get(run.id)).toMatchObject({ status: 'failed', error: expect.stringContaining('boom') })
  })

  it('marks the run cancelled when the user interrupted it', async () => {
    const run = await engine.startChat({ prompt: 'x' })
    await engine.interrupt(run.id)
    expect(launcher.last.interrupted).toBe(true)
    launcher.last.exit(130)
    await engine.settle()
    expect((await repo.get(run.id))?.status).toBe('cancelled')
  })

  it('keeps a completed status when the process exits after the result', async () => {
    const run = await engine.startChat({ prompt: 'x' })
    launcher.last.emit(result())
    launcher.last.exit(0)
    await engine.settle()
    expect(await repo.get(run.id)).toMatchObject({ status: 'completed', live: false })
  })

  it('closes stdin after the idle time so the process can exit', async () => {
    engine = new RunEngine(repo, launcher, { defaultCwd: '/tmp', idleCloseMs: 20 })
    await engine.startChat({ prompt: 'x' })
    launcher.last.emit({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
    await new Promise((r) => setTimeout(r, 60))
    expect(launcher.last.inputEnded).toBe(true)
  })

  it('resumes in a new process a message sent after the idle time closed stdin but before the process exited', async () => {
    engine = new RunEngine(repo, launcher, { defaultCwd: '/tmp', idleCloseMs: 10 })
    const run = await engine.startChat({ prompt: 'x' })
    const first = launcher.last
    first.emit({ type: 'system', subtype: 'init', model: 'm', cwd: '/tmp', claude_code_version: '2', mcp_servers: [] })
    first.emit(result())
    first.emit({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
    await new Promise((r) => setTimeout(r, 40))
    expect(first.inputEnded).toBe(true)

    const sending = engine.send(run.id, 'still there?')
    first.exit(0)
    await sending
    await engine.settle()

    expect(first.sent).toEqual(['x'])
    expect(launcher.launched).toHaveLength(2)
    expect(launcher.last.spec).toMatchObject({ mode: 'resume', sessionId: run.id })
    expect(launcher.last.sent).toEqual(['still there?'])
    expect(await repo.get(run.id)).toMatchObject({ status: 'running', error: null })
  })

  it('leaves a run that was mid-turn on quit for the next start to mark interrupted, not failed', async () => {
    const run = await engine.startChat({ prompt: 'x' })
    engine.shutdown()
    await engine.settle()
    expect(await repo.get(run.id)).toMatchObject({ status: 'running', error: null })
    await repo.interruptOrphans()
    expect(await repo.get(run.id)).toMatchObject({ status: 'interrupted', error: null })
  })

  it('reports liveness in run summaries and emits updates', async () => {
    const updates: string[] = []
    engine.on('run-updated', (r: { status: string }) => updates.push(r.status))
    const run = await engine.startChat({ prompt: 'x' })
    expect((await engine.get(run.id))?.live).toBe(true)
    launcher.last.emit(result())
    launcher.last.exit(0)
    await engine.settle()
    expect((await engine.get(run.id))?.live).toBe(false)
    expect(updates).toContain('running')
    expect(updates).toContain('completed')
  })
})

describe('RunEngine human requests', () => {
  it('waits for the engineer after request_human and records the answer on the next message', async () => {
    const run = await engine.startChat({ prompt: 'investigue' })
    const message = await engine.requestHuman(run.id, 'Qual ambiente devo olhar?')
    expect(message).toMatch(/end your turn/i)
    launcher.last.emit(result())
    await engine.settle()
    expect((await repo.get(run.id))?.status).toBe('waiting_human')
    expect(await repo.pendingHumanRequest(run.id)).toMatchObject({ question: 'Qual ambiente devo olhar?', answer: null })

    await engine.send(run.id, 'prod')
    expect((await repo.get(run.id))?.status).toBe('running')
    expect(await repo.pendingHumanRequest(run.id)).toBeUndefined()
    expect(launcher.last.sent.at(-1)).toBe('prod')
  })

  it('tells who is asking, so the notification names the provider', async () => {
    const asked: unknown[] = []
    engine.on('human-requested', (m) => asked.push(m))
    const run = await engine.startChat({ prompt: 'investigue' })
    await engine.requestHuman(run.id, 'Qual ambiente?')
    expect(asked).toEqual([{ runId: run.id, question: 'Qual ambiente?', provider: 'claude-code' }])
  })

  it('rejects request_human for a run without a live process', async () => {
    await expect(engine.requestHuman('00000000-0000-0000-0000-000000000000', 'x')).rejects.toThrow(/not running/)
  })

  it('adds per-run session extras such as the Lite MCP config', async () => {
    engine = new RunEngine(repo, launcher, { defaultCwd: '/tmp', idleCloseMs: 60_000, sessionExtras: (id) => ({ mcpConfigPaths: [`/cfg/${id}.json`], allowedTools: ['mcp__diagnara-lite__*'] }) })
    const run = await engine.startChat({ prompt: 'x' })
    expect(launcher.last.spec).toMatchObject({ mcpConfigPaths: [`/cfg/${run.id}.json`], allowedTools: ['mcp__diagnara-lite__*'] })
  })
})

describe('RunEngine messages', () => {
  it('describes a crashed process in English', async () => {
    const run = await engine.startChat({ prompt: 'x' })
    launcher.last.exit(1, null, 'boom')
    await engine.settle()
    expect((await repo.get(run.id))?.error).toBe('Claude Code exited with code 1: boom')
  })
})

describe('RunEngine investigations', () => {
  const queued = async (id = randomUUID()) => {
    await repo.create({ id, name: 'aaa-watch · 2026-11-18 10:00', kind: 'investigation', cwd: '/dev/aaa', status: 'queued' })
    return id
  }
  const investigationSpec = { allowedTools: ['mcp__datadog__*'], addDirs: ['/dev/bbb'], jsonSchema: { type: 'object' }, permissionMode: 'manual' as const, permissionPromptsNone: true }

  it('starts a queued run with the pipeline flags plus the per-run extras', async () => {
    engine = new RunEngine(repo, launcher, { defaultCwd: '/tmp', idleCloseMs: 60_000, sessionExtras: () => ({ allowedTools: ['mcp__diagnara-lite__*'] }) })
    const id = await queued()
    await engine.startQueued(id, { spec: investigationSpec, prompt: 'investigate' })
    expect(launcher.last.spec).toMatchObject({
      mode: 'start',
      sessionId: id,
      cwd: '/dev/aaa',
      name: 'aaa-watch · 2026-11-18 10:00',
      allowedTools: ['mcp__diagnara-lite__*', 'mcp__datadog__*'],
      addDirs: ['/dev/bbb'],
      permissionMode: 'manual'
    })
    expect(launcher.last.sent).toEqual(['investigate'])
    expect((await repo.get(id))?.status).toBe('running')
  })

  it('resumes an investigation with the same flags and still requires the verdict', async () => {
    const id = await queued()
    await engine.startQueued(id, { spec: investigationSpec, prompt: 'investigate' })
    launcher.last.emit({ type: 'system', subtype: 'init', model: 'm', cwd: '/dev/aaa', claude_code_version: '2', mcp_servers: [] })
    launcher.last.emit(result())
    launcher.last.exit(0)
    await engine.settle()
    expect((await repo.get(id))?.status).toBe('needs_attention')

    await engine.send(id, 'try again')
    expect(launcher.last.spec).toMatchObject({ mode: 'resume', sessionId: id, cwd: '/dev/aaa', allowedTools: ['mcp__datadog__*'], permissionPromptsNone: true })
    launcher.last.emit(result({ structured_output: { verdict: 'bug' } }))
    await engine.settle()
    expect((await repo.get(id))?.status).toBe('completed')
  })

  it('fails a queued run that could not be launched', async () => {
    const id = await queued()
    await engine.failQueued(id, "access.repos: 'bbb' is not in catalog.yaml")
    expect(await repo.get(id)).toMatchObject({ status: 'failed', error: "access.repos: 'bbb' is not in catalog.yaml" })
    expect(launcher.launched).toHaveLength(0)
  })

  it('cancels a run that is still in the queue', async () => {
    const id = await queued()
    await engine.interrupt(id)
    expect((await repo.get(id))?.status).toBe('cancelled')
  })

  it('reports rate limit events', async () => {
    const seen: string[] = []
    engine.on('rate-limit', (r: { status: string }) => seen.push(r.status))
    await engine.startChat({ prompt: 'x' })
    launcher.last.emit({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour' } })
    expect(seen).toEqual(['rejected'])
  })

  it('reports the MCP servers a session started with', async () => {
    const seen: unknown[] = []
    engine.on('session-mcp', (m: unknown) => seen.push(m))
    const run = await engine.startChat({ prompt: 'x' })
    launcher.last.emit({ type: 'system', subtype: 'init', model: 'm', cwd: '/', claude_code_version: '2', mcp_servers: [{ name: 'datadog', status: 'needs-auth' }] })
    expect(seen).toEqual([{ runId: run.id, servers: [{ name: 'datadog', status: 'needs-auth' }] }])
  })
})

describe('RunEngine permissions and checks', () => {
  const queued = async () => {
    const id = randomUUID()
    await repo.create({ id, name: 'p · t', kind: 'investigation', cwd: '/dev/aaa', status: 'queued' })
    return id
  }

  it('lists the permission denials of the last result', async () => {
    const id = await queued()
    await engine.startQueued(id, { spec: {}, prompt: 'go' })
    launcher.last.emit(result({ permission_denials: [{ tool_name: 'Write', tool_use_id: 't1', tool_input: { file_path: '/x' } }] }))
    await engine.settle()
    expect((await engine.get(id))?.permissionDenials).toEqual([{ toolName: 'Write', input: { file_path: '/x' } }])
  })

  it('restarts an idle process so new flags apply, then resumes the session', async () => {
    const id = await queued()
    await engine.startQueued(id, { spec: { allowedTools: ['A'] }, prompt: 'go' })
    const first = launcher.last
    first.emit({ type: 'system', subtype: 'init', model: 'm', cwd: '/dev/aaa', claude_code_version: '2', mcp_servers: [] })
    first.emit(result())
    await engine.settle()
    await repo.update(id, { launchSpec: { allowedTools: ['A', 'B'] } })

    await engine.resumeWithNewFlags(id, 'B is allowed now')
    expect(launcher.launched).toHaveLength(2)
    expect(launcher.last.spec).toMatchObject({ mode: 'resume', allowedTools: ['A', 'B'] })
    expect(launcher.last.sent).toEqual(['B is allowed now'])
  })

  it('refuses to restart while a turn is running', async () => {
    const id = await queued()
    await engine.startQueued(id, { spec: {}, prompt: 'go' })
    await expect(engine.resumeWithNewFlags(id, 'x')).rejects.toThrow(/wait for the current turn/)
  })

  it('moves a completed run to needs_attention with the reason', async () => {
    const id = await queued()
    await engine.startQueued(id, { spec: {}, prompt: 'go' })
    launcher.last.emit(result())
    await engine.settle()
    await engine.flagNeedsAttention(id, 'the verdict reports a ticket but link_ticket was not called')
    expect(await repo.get(id)).toMatchObject({ status: 'needs_attention', error: 'the verdict reports a ticket but link_ticket was not called' })
  })
})

describe('RunEngine deleting runs', () => {
  it('deletes a finished run with its events and reports it', async () => {
    const deleted: string[] = []
    engine.on('run-deleted', (m: { runId: string }) => deleted.push(m.runId))
    const run = await engine.startChat({ prompt: 'x' })
    launcher.last.emit(result())
    launcher.last.exit(0)
    await engine.settle()
    await engine.remove(run.id)
    expect(await repo.get(run.id)).toBeUndefined()
    expect(await repo.events(run.id)).toEqual([])
    expect(deleted).toEqual([run.id])
  })

  it('stops an idle process before deleting', async () => {
    const run = await engine.startChat({ prompt: 'x' })
    launcher.last.emit(result())
    await engine.settle()
    await engine.remove(run.id)
    expect(await repo.get(run.id)).toBeUndefined()
    expect((await engine.get(run.id))).toBeUndefined()
  })

  it('refuses to delete a run in the middle of a turn', async () => {
    const run = await engine.startChat({ prompt: 'x' })
    await expect(engine.remove(run.id)).rejects.toThrow(/stop the run/)
  })

  it('deletes finished runs older than a date and keeps the rest', async () => {
    const old = await engine.startChat({ prompt: 'old' })
    launcher.last.emit(result())
    launcher.last.exit(0)
    const open = await engine.startChat({ prompt: 'still running' })
    await engine.settle()
    await repo.update(old.id, { endedAt: new Date('2026-01-01T00:00:00Z') })
    await repo.update(open.id, { startedAt: new Date('2026-01-01T00:00:00Z') })

    const removed = await engine.removeFinishedBefore(new Date('2026-06-01T00:00:00Z'))
    expect(removed).toBeGreaterThanOrEqual(1)
    expect(await repo.get(old.id)).toBeUndefined()
    expect(await repo.get(open.id)).toBeDefined()
  })

  it('deletes the selected runs, skips the ones in the middle of a turn and reports both', async () => {
    const deleted: string[] = []
    engine.on('run-deleted', (m: { runId: string }) => deleted.push(m.runId))
    const a = await engine.startChat({ prompt: 'a' })
    launcher.last.emit(result())
    launcher.last.exit(0)
    const b = await engine.startChat({ prompt: 'b' })
    launcher.last.emit(result())
    const busy = await engine.startChat({ prompt: 'still running' })
    await engine.settle()

    const outcome = await engine.removeMany([a.id, b.id, busy.id])
    expect(outcome).toEqual({ removed: 2, skipped: 1 })
    expect(await repo.get(a.id)).toBeUndefined()
    expect(await repo.get(b.id)).toBeUndefined()
    expect(await repo.get(busy.id)).toBeDefined()
    expect(deleted.sort()).toEqual([a.id, b.id].sort())
  })

  it('does not count runs that were already gone', async () => {
    expect(await engine.removeMany([randomUUID()])).toEqual({ removed: 0, skipped: 0 })
  })
})

describe('RunEngine session extras', () => {
  it('passes the run cwd to the session extras', async () => {
    const seen: string[] = []
    engine = new RunEngine(repo, launcher, { defaultCwd: '/tmp', idleCloseMs: 60_000, sessionExtras: (_id, cwd) => (seen.push(cwd), {}) })
    await engine.startChat({ prompt: 'x', cwd: '/dev/orders-service' })
    expect(seen).toEqual(['/dev/orders-service'])
  })
})

describe('RunEngine AI provider (story 003)', () => {
  it('records the active provider on a new chat', async () => {
    const run = await engine.startChat({ prompt: 'x' })
    expect((await repo.get(run.id))?.provider).toBe('claude-code')
  })

  it('refuses a new chat while the active provider is not ready, without creating a run', async () => {
    await engine.setProvider({ id: 'copilot', notReady: 'GitHub Copilot is not installed. See Settings, AI provider.' })
    const before = (await repo.list(1000)).length
    await expect(engine.startChat({ prompt: 'x' })).rejects.toThrow('GitHub Copilot is not installed. See Settings, AI provider.')
    expect(await repo.list(1000)).toHaveLength(before)
  })

  it('keeps a run of the other provider read-only', async () => {
    const run = await engine.startChat({ prompt: 'x' })
    launcher.last.emit(result())
    launcher.last.exit(0)
    await engine.settle()
    const copilot = new FakeLauncher()
    await engine.setProvider({ id: 'copilot', launcher: copilot })
    await expect(engine.send(run.id, 'continua')).rejects.toThrow('Started with Claude Code. Switch to Claude Code in Settings, AI provider, to continue it.')
    expect(copilot.launched).toHaveLength(0)
    expect(launcher.launched).toHaveLength(1)
    expect((await repo.get(run.id))?.status).toBe('completed')
  })

  it('refuses to switch provider while a turn is running, and names the run', async () => {
    await engine.startChat({ prompt: 'x', name: 'chat · busy' })
    await expect(engine.setProvider({ id: 'copilot', launcher: new FakeLauncher() })).rejects.toThrow('Stop the runs in progress before switching: chat · busy')
    const next = await engine.startChat({ prompt: 'y' })
    expect(next.provider).toBe('claude-code')
  })

  it('stops the idle processes of the old provider when switching', async () => {
    const run = await engine.startChat({ prompt: 'x' })
    launcher.last.emit(result())
    await engine.settle()
    expect((await engine.get(run.id))?.live).toBe(true)
    await engine.setProvider({ id: 'copilot', launcher: new FakeLauncher() })
    expect((await engine.get(run.id))?.live).toBe(false)
    expect((await repo.get(run.id))?.status).toBe('completed')
  })

  it('keeps idle processes when the same provider is checked again', async () => {
    const run = await engine.startChat({ prompt: 'x' })
    launcher.last.emit(result())
    await engine.settle()
    await engine.setProvider({ id: 'claude-code', launcher: new FakeLauncher() })
    expect((await engine.get(run.id))?.live).toBe(true)
  })

  it('gives a queued investigation the provider that is active when it leaves the queue', async () => {
    const id = randomUUID()
    await repo.create({ id, name: 'inv', kind: 'investigation', cwd: '/tmp', status: 'queued' })
    const copilot = new FakeLauncher()
    await engine.setProvider({ id: 'copilot', launcher: copilot })
    await engine.startQueued(id, { spec: {}, prompt: 'investigate' })
    expect((await repo.get(id))?.provider).toBe('copilot')
    expect(copilot.launched).toHaveLength(1)
  })
})
