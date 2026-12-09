import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Catalog } from '@shared/catalog'
import type { LogEvent, SignatureSummary } from '@shared/signals'
import type { LiteDatabase } from '../src/main/db/client'
import { Investigator } from '../src/main/investigations/investigator'
import { PipelineRepository } from '../src/main/pipelines/repo'
import { RunEngine } from '../src/main/runs/engine'
import { RunRepository } from '../src/main/runs/repo'
import { SignatureStore } from '../src/main/signatures/store'
import { FakeLauncher, type FakeProcess } from './helpers/fake-claude'
import { freshTestDatabase } from './helpers/test-db'

let db: LiteDatabase
let runs: RunRepository
let pipelines: PipelineRepository
let signatures: SignatureStore
let launcher: FakeLauncher
let engine: RunEngine
let catalog: Catalog
let investigator: Investigator
let counter = 0

beforeAll(async () => {
  db = await freshTestDatabase()
  runs = new RunRepository(db.orm)
  pipelines = new PipelineRepository(db.orm)
  signatures = new SignatureStore(db.orm)
})
afterAll(async () => db.close())

const make = (maxConcurrent = 2, rateLimitPauseMs = 60_000) => {
  investigator?.stop()
  launcher = new FakeLauncher()
  engine = new RunEngine(runs, launcher, { defaultCwd: '/app', idleCloseMs: 60_000 })
  investigator = new Investigator({ runs, engine, pipelines, signatures, catalog: () => catalog, appRoot: '/app', maxConcurrent, rateLimitPauseMs })
  investigator.start()
}

beforeEach(async () => {
  catalog = { apps: { aaa: { repo: '/dev/aaa' } }, databases: {}, ticketing: {}, mcpServers: {}, profiles: {}, logSources: {} }
  // Each test starts with an empty queue: earlier tests may leave runs queued or running.
  await db.orm.execute(`update runs set status = 'cancelled' where status in ('queued', 'running')`)
  make()
})

const pipelineYaml = (name: string, extra = '') => `
version: 1
name: ${name}
workspace: aaa
source:
  type: datadog_mcp
  query: "service:aaa status:error"
${extra}`

const investigation = `
investigation:
  prompt: Investigate this new error.
  model: haiku
  auto: true
`

const manualInvestigation = `
investigation:
  prompt: Investigate this new error.
  model: haiku
`

const newPipeline = async (extra = investigation) => (await pipelines.create(pipelineYaml(`inv-${++counter}`, extra))).id

const ev = (id: string): LogEvent => ({
  id, ts: '2026-11-18T10:00:00Z', service: 'aaa', env: 'prod', status: 'error', errorKind: 'Boom', errorMessage: `boom ${id}`, logger: null, traceId: null, stack: []
})

const newSignatures = async (pipelineId: string, n: number): Promise<SignatureSummary[]> => {
  const groups = Array.from({ length: n }, () => {
    const id = `e${++counter}`
    return { fingerprint: `fp-${id}`, normalizedMessage: `boom ${id}`, service: 'aaa', env: 'prod', errorKind: 'Boom', events: [ev(id)] }
  })
  return (await signatures.ingest(pipelineId, groups, { baseline: false })).created
}

/** A signature that was resolved and then seen again by the poll. */
const newRegression = async (pipelineId: string): Promise<SignatureSummary> => {
  const [sig] = await newSignatures(pipelineId, 1)
  await signatures.setStatus(sig!.id, 'resolved')
  const again = { fingerprint: sig!.fingerprint, normalizedMessage: sig!.normalizedMessage, service: 'aaa', env: 'prod', errorKind: 'Boom', events: [ev(`again-${sig!.id}`)] }
  const [regression] = (await signatures.ingest(pipelineId, [again], { baseline: false })).regressions
  expect(regression?.status).toBe('regression')
  return regression!
}

const verdictOutput = (verdict = 'bug') => ({
  verdict, duplicate_of_signature_id: null, severity: 'medium', title: 'Boom in aaa', summary: 's', root_cause_hypothesis: 'r',
  confidence: 0.6, evidence: [], suggested_fix: null, ticket_body_markdown: 'b', ticket: { action: 'none', key: null }
})

const finish = (p: FakeProcess, structured?: object) => {
  p.emit({ type: 'result', subtype: 'success', is_error: false, result: 'done', ...(structured ? { structured_output: structured } : {}) })
  p.exit(0)
}

const settle = async () => {
  for (let i = 0; i < 3; i++) {
    await engine.settle()
    await investigator.settle()
  }
}

describe('Investigator', () => {
  it('queues new signatures and starts an investigation for each, in the workspace repo', async () => {
    const pipelineId = await newPipeline()
    const [sig] = await newSignatures(pipelineId, 1)
    await investigator.enqueue(pipelineId, [sig!])
    await settle()

    expect(launcher.launched).toHaveLength(1)
    expect(launcher.last.spec).toMatchObject({ mode: 'start', cwd: '/dev/aaa', model: 'haiku', permissionPromptsNone: true })
    expect(launcher.last.sent[0]).toContain('Investigate this new error.')
    const run = await runs.latestForSignature(sig!.id)
    expect(run).toMatchObject({ kind: 'investigation', status: 'running', pipelineId, signatureId: sig!.id })
    expect(run?.name).toMatch(/^inv-\d+ · \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    expect((await signatures.get(sig!.id))?.status).toBe('investigating')
  })

  it('only shows new errors when investigation.auto is not set, and investigates them when the engineer asks', async () => {
    const pipelineId = await newPipeline(manualInvestigation)
    const [sig] = await newSignatures(pipelineId, 1)
    expect(await investigator.enqueue(pipelineId, [sig!])).toEqual([])
    await settle()
    expect(launcher.launched).toHaveLength(0)
    expect((await signatures.get(sig!.id))?.status).toBe('new')

    await investigator.investigate(sig!.id)
    await settle()
    expect(launcher.launched).toHaveLength(1)
    expect((await signatures.get(sig!.id))?.status).toBe('investigating')
  })

  it('does nothing for pipelines without an investigation block', async () => {
    const pipelineId = await newPipeline('')
    const sigs = await newSignatures(pipelineId, 1)
    await investigator.enqueue(pipelineId, sigs)
    await settle()
    expect(launcher.launched).toHaveLength(0)
    expect((await signatures.get(sigs[0]!.id))?.status).toBe('new')
  })

  it('stores the verdict on the signature when the run completes', async () => {
    const verdicts: string[] = []
    investigator.on('verdict', (v: { verdict: { verdict: string } }) => verdicts.push(v.verdict.verdict))
    const pipelineId = await newPipeline()
    const [sig] = await newSignatures(pipelineId, 1)
    await investigator.enqueue(pipelineId, [sig!])
    await settle()
    finish(launcher.last, verdictOutput())
    await settle()

    expect(await signatures.get(sig!.id)).toMatchObject({ status: 'triaged', verdict: { verdict: 'bug', title: 'Boom in aaa' } })
    expect(verdicts).toEqual(['bug'])
  })

  it('puts the signature back to new when the run fails', async () => {
    const pipelineId = await newPipeline()
    const [sig] = await newSignatures(pipelineId, 1)
    await investigator.enqueue(pipelineId, [sig!])
    await settle()
    launcher.last.exit(1, null, 'boom')
    await settle()
    expect((await signatures.get(sig!.id))?.status).toBe('new')
  })

  it('tells the investigation that a regression came back after being resolved', async () => {
    const pipelineId = await newPipeline()
    const regression = await newRegression(pipelineId)
    await investigator.enqueue(pipelineId, [regression])
    await settle()
    expect(launcher.last.sent[0]).toContain('## Error that came back after being marked resolved')
  })

  it('keeps a regression marked as one when its investigation fails', async () => {
    const pipelineId = await newPipeline()
    const regression = await newRegression(pipelineId)
    await investigator.enqueue(pipelineId, [regression])
    await settle()
    launcher.last.exit(1, null, 'boom')
    await settle()
    expect((await signatures.get(regression.id))?.status).toBe('regression')
  })

  it('runs at most maxConcurrent investigations and starts the next when one finishes', async () => {
    make(1)
    const pipelineId = await newPipeline()
    const sigs = await newSignatures(pipelineId, 2)
    await investigator.enqueue(pipelineId, sigs)
    await settle()
    expect(launcher.launched).toHaveLength(1)
    expect((await runs.latestForSignature(sigs[1]!.id))?.status).toBe('queued')

    finish(launcher.last, verdictOutput())
    await settle()
    expect(launcher.launched).toHaveLength(2)
    expect((await runs.latestForSignature(sigs[1]!.id))?.status).toBe('running')
  })

  it('gives lower priority to signatures beyond the per-tick limit', async () => {
    make(1)
    const pipelineId = await newPipeline(`${investigation}limits:\n  max_new_signatures_per_tick: 1\n`)
    const first = await newSignatures(pipelineId, 3)
    await investigator.enqueue(pipelineId, first)
    const later = await newSignatures(pipelineId, 1)
    await investigator.enqueue(pipelineId, later)
    await settle()

    finish(launcher.last, verdictOutput())
    await settle()
    // The signature from the second tick was within its own limit, so it goes before the overflow of the first tick.
    expect((await runs.latestForSignature(later[0]!.id))?.status).toBe('running')
    expect((await runs.latestForSignature(first[1]!.id))?.status).toBe('queued')
  })

  it('does not queue a signature that already has an open investigation', async () => {
    make(1)
    const pipelineId = await newPipeline()
    const sigs = await newSignatures(pipelineId, 1)
    await investigator.enqueue(pipelineId, sigs)
    await investigator.enqueue(pipelineId, sigs)
    await investigator.investigate(sigs[0]!.id)
    await settle()
    expect(launcher.launched).toHaveLength(1)
  })

  it('fails the run with the reason when the catalog lacks the workspace', async () => {
    catalog = { apps: {}, databases: {}, ticketing: {}, mcpServers: {}, profiles: {}, logSources: {} }
    const pipelineId = await newPipeline()
    const [sig] = await newSignatures(pipelineId, 1)
    await investigator.enqueue(pipelineId, [sig!])
    await settle()
    expect(launcher.launched).toHaveLength(0)
    expect(await runs.latestForSignature(sig!.id)).toMatchObject({ status: 'failed', error: "workspace: 'aaa' is not in catalog.yaml" })
    expect((await signatures.get(sig!.id))?.status).toBe('new')
  })

  it('opens one investigation when the engineer clicks Investigate twice at once', async () => {
    const pipelineId = await newPipeline(manualInvestigation)
    const [sig] = await newSignatures(pipelineId, 1)
    const [first, second] = await Promise.all([investigator.investigate(sig!.id), investigator.investigate(sig!.id)])
    await settle()
    expect(second).toBe(first)
    expect(launcher.launched).toHaveLength(1)
  })

  it('investigates a signature on demand', async () => {
    const pipelineId = await newPipeline()
    const [sig] = await newSignatures(pipelineId, 1)
    await investigator.investigate(sig!.id)
    await settle()
    expect(launcher.launched).toHaveLength(1)
    expect((await runs.latestForSignature(sig!.id))?.status).toBe('running')
  })

  it('opens a guided chat about a card without taking it from the investigation queue', async () => {
    const pipelineId = await newPipeline(manualInvestigation)
    const [sig] = await newSignatures(pipelineId, 1)
    const run = await investigator.chat(sig!.id)
    await settle()

    expect(run).toMatchObject({ kind: 'general_chat', signatureId: null, cwd: '/app', name: `chat · ${sig!.normalizedMessage}` })
    expect(launcher.last.spec).toMatchObject({ mode: 'start', cwd: '/app' })
    expect(launcher.last.sent[0]).toContain('step by step')
    expect(launcher.last.sent[0]).toContain(`- Card id: ${sig!.id}`)
    expect(launcher.last.sent[0]).toMatch(/- Pipeline: inv-\d+/)
    expect(launcher.last.sent[0]).toContain(`boom ${sig!.normalizedMessage.split(' ')[1]}`)
    expect((await signatures.get(sig!.id))?.status).toBe('new')
  })

  it('pauses the queue while the usage limit is reached', async () => {
    make(2, 60_000)
    const pipelineId = await newPipeline()
    const sigs = await newSignatures(pipelineId, 1)
    await investigator.enqueue(pipelineId, sigs)
    await settle()
    launcher.last.emit({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour' } })
    const more = await newSignatures(pipelineId, 1)
    await investigator.enqueue(pipelineId, more)
    await settle()
    expect(launcher.launched).toHaveLength(1)
    expect((await runs.latestForSignature(more[0]!.id))?.status).toBe('queued')
  })

  it('keeps investigations queued while no AI provider is ready, and starts them once one is', async () => {
    await engine.setProvider({ id: 'claude-code', notReady: 'Claude Code is not installed. See Settings, AI provider.' })
    const pipelineId = await newPipeline()
    const [sig] = await newSignatures(pipelineId, 1)
    await investigator.enqueue(pipelineId, [sig!])
    await settle()
    expect((await runs.latestForSignature(sig!.id))?.status).toBe('queued')
    expect((await signatures.get(sig!.id))?.status).toBe('investigating')

    await engine.setProvider({ id: 'claude-code', launcher })
    await settle()
    expect(launcher.launched).toHaveLength(1)
    expect((await runs.latestForSignature(sig!.id))?.status).toBe('running')
  })

  it('on start, picks up queued runs and frees signatures whose run was interrupted', async () => {
    const pipelineId = await newPipeline()
    const [waiting, orphan] = await newSignatures(pipelineId, 2)
    investigator.stop()
    // Queued before the app closed.
    await investigator.enqueue(pipelineId, [waiting!])
    // Was running when the app closed.
    await investigator.enqueue(pipelineId, [orphan!])
    await db.orm.execute(`update runs set status = 'interrupted' where signature_id = '${orphan!.id}'`)
    expect(launcher.launched).toHaveLength(0)

    make()
    await settle()
    expect((await runs.latestForSignature(waiting!.id))?.status).toBe('running')
    expect((await signatures.get(orphan!.id))?.status).toBe('new')
  })
})

describe('Investigator tickets and permissions', () => {
  const started = async () => {
    const pipelineId = await newPipeline()
    const [sig] = await newSignatures(pipelineId, 1)
    await investigator.enqueue(pipelineId, [sig!])
    await settle()
    const run = (await runs.latestForSignature(sig!.id))!
    return { pipelineId, sig: sig!, run, process: launcher.last }
  }
  const withTicket = (action: string, key: string | null) => ({ ...verdictOutput(), ticket: { action, key } })

  it('link_ticket records the ticket on the run and moves the signature to ticketed', async () => {
    const { sig, run } = await started()
    const reply = await investigator.linkTicket(run.id, { key: 'CHK-1', action: 'created' })
    expect(reply).toMatch(/CHK-1/)
    expect(await signatures.get(sig.id)).toMatchObject({ status: 'ticketed', jiraKey: 'CHK-1' })
    expect((await runs.get(run.id))?.linkedTicketKey).toBe('CHK-1')
  })

  it('refuses link_ticket from a session that is not investigating an error', async () => {
    await expect(investigator.linkTicket(undefined, { key: 'CHK-1', action: 'created' })).rejects.toThrow(/not investigating an error/)
  })

  it('keeps the signature ticketed when the verdict arrives after link_ticket', async () => {
    const { sig, run, process } = await started()
    await investigator.linkTicket(run.id, { key: 'CHK-2', action: 'created' })
    finish(process, withTicket('created', 'CHK-2'))
    await settle()
    expect((await signatures.get(sig.id))?.status).toBe('ticketed')
    expect((await runs.get(run.id))?.status).toBe('completed')
  })

  it('flags the run when the verdict reports a ticket that was never linked', async () => {
    const { sig, run, process } = await started()
    finish(process, withTicket('created', 'CHK-3'))
    await settle()
    expect(await runs.get(run.id)).toMatchObject({ status: 'needs_attention', error: expect.stringMatching(/link_ticket/) })
    expect((await signatures.get(sig.id))?.status).toBe('triaged')
  })

  it('signature_search lists known errors with their tickets and marks the one under investigation', async () => {
    const { sig, run } = await started()
    await investigator.linkTicket(run.id, { key: 'CHK-4', action: 'created' })
    const found = (await investigator.signatureSearch(run.id, { text: sig.normalizedMessage })) as { signatures: { id: string; ticket: string | null; current: boolean }[] }
    expect(found.signatures).toContainEqual(expect.objectContaining({ id: sig.id, ticket: 'CHK-4', current: true }))
  })

  it('signature_set_status moves cards from the engineer chat and reports each one', async () => {
    const pipelineId = await newPipeline(manualInvestigation)
    const [a, b] = await newSignatures(pipelineId, 2)
    let changed = 0
    investigator.on('signatures-changed', () => changed++)

    const result = await investigator.setSignatureStatus(undefined, { ids: [a!.id, b!.id], status: 'resolved' })

    expect(result).toEqual({
      moved: [
        { id: a!.id, from: 'new', to: 'resolved' },
        { id: b!.id, from: 'new', to: 'resolved' }
      ],
      skipped: []
    })
    expect((await signatures.get(a!.id))?.status).toBe('resolved')
    expect(changed).toBe(1)
  })

  it('signature_set_status skips cards that are missing, being investigated or already there', async () => {
    const { sig } = await started()
    const pipelineId = await newPipeline(manualInvestigation)
    const [other] = await newSignatures(pipelineId, 1)
    await signatures.setStatus(other!.id, 'ignored')

    const result = await investigator.setSignatureStatus(undefined, { ids: [sig.id, other!.id, 'missing-id'], status: 'ignored' })

    expect(result).toEqual({
      moved: [],
      skipped: [
        { id: sig.id, reason: expect.stringMatching(/investigation/) },
        { id: other!.id, reason: 'already ignored' },
        { id: 'missing-id', reason: 'not found' }
      ]
    })
    expect((await signatures.get(sig.id))?.status).toBe('investigating')
  })

  it('refuses signature_set_status from an investigation session', async () => {
    const { run } = await started()
    const pipelineId = await newPipeline(manualInvestigation)
    const [other] = await newSignatures(pipelineId, 1)
    await expect(investigator.setSignatureStatus(run.id, { ids: [other!.id], status: 'resolved' })).rejects.toThrow(/engineer chat/)
    expect((await signatures.get(other!.id))?.status).toBe('new')
  })

  it('signature_delete removes cards and their hits from the engineer chat, keeping past runs', async () => {
    const { sig, run, process } = await started()
    finish(process, verdictOutput())
    await settle()
    const pipelineId = await newPipeline(manualInvestigation)
    const [other] = await newSignatures(pipelineId, 1)
    let changed = 0
    investigator.on('signatures-changed', () => changed++)

    const result = await investigator.deleteSignatures(undefined, { ids: [sig.id, other!.id] })

    expect(result).toEqual({
      deleted: [
        { id: sig.id, service: 'aaa', message: sig.normalizedMessage, status: 'triaged' },
        { id: other!.id, service: 'aaa', message: other!.normalizedMessage, status: 'new' }
      ],
      skipped: []
    })
    expect(await signatures.get(sig.id)).toBeUndefined()
    expect(await signatures.get(other!.id)).toBeUndefined()
    const hits = await db.orm.execute(`select count(*)::int as n from signature_hits where signature_id in ('${sig.id}', '${other!.id}')`)
    expect(hits.rows[0]).toEqual({ n: 0 })
    expect(await runs.get(run.id)).toMatchObject({ status: 'completed', signatureId: null })
    expect(changed).toBe(1)
  })

  it('signature_delete skips cards that are missing or being investigated', async () => {
    const { sig } = await started()

    const result = await investigator.deleteSignatures(undefined, { ids: [sig.id, 'missing-id'] })

    expect(result).toEqual({
      deleted: [],
      skipped: [
        { id: sig.id, reason: expect.stringMatching(/investigation/) },
        { id: 'missing-id', reason: 'not found' }
      ]
    })
    expect((await signatures.get(sig.id))?.status).toBe('investigating')
  })

  it('signature_delete skips a card the engineer sent to investigation a moment before', async () => {
    const pipelineId = await newPipeline(manualInvestigation)
    const [sig] = await newSignatures(pipelineId, 1)

    const investigating = investigator.investigate(sig!.id)
    const result = await investigator.deleteSignatures(undefined, { ids: [sig!.id] })

    expect(result.deleted).toEqual([])
    expect(result.skipped).toEqual([{ id: sig!.id, reason: expect.stringMatching(/investigation/) }])
    await expect(investigating).resolves.toEqual(expect.any(String))
  })

  it('refuses signature_delete from an investigation session', async () => {
    const { run } = await started()
    const pipelineId = await newPipeline(manualInvestigation)
    const [other] = await newSignatures(pipelineId, 1)
    await expect(investigator.deleteSignatures(run.id, { ids: [other!.id] })).rejects.toThrow(/engineer chat/)
    expect((await signatures.get(other!.id))?.status).toBe('new')
  })

  it('Allow and resume adds the tool to the pipeline and the run, then resumes the session', async () => {
    const { pipelineId, run, process } = await started()
    process.emit({ type: 'system', subtype: 'init', model: 'm', cwd: '/dev/aaa', claude_code_version: '2', mcp_servers: [] })
    finish(process, verdictOutput())
    await settle()

    await investigator.allowAndResume(run.id, 'mcp__sandbox-jira__get_issue')
    expect((await pipelines.definition(pipelineId)).access.tools).toContain('mcp__sandbox-jira__get_issue')
    expect(launcher.last.spec).toMatchObject({ mode: 'resume', sessionId: run.id })
    expect(launcher.last.spec.allowedTools).toContain('mcp__sandbox-jira__get_issue')
    expect(launcher.last.sent[0]).toMatch(/mcp__sandbox-jira__get_issue/)
  })

  it('refuses Allow and resume on a run of the other provider, leaving the pipeline as it was', async () => {
    const { pipelineId, run, process } = await started()
    finish(process, verdictOutput())
    await settle()
    await engine.setProvider({ id: 'copilot', launcher: new FakeLauncher() })

    await expect(investigator.allowAndResume(run.id, 'mcp__sandbox-jira__get_issue')).rejects.toThrow(/Started with Claude Code/)
    expect((await pipelines.definition(pipelineId)).access.tools).not.toContain('mcp__sandbox-jira__get_issue')
  })
})

describe('Investigator queue and the engineer', () => {
  it('starts the next investigation when the running one waits for the engineer', async () => {
    make(1)
    const pipelineId = await newPipeline()
    const sigs = await newSignatures(pipelineId, 2)
    await investigator.enqueue(pipelineId, sigs)
    await settle()
    const first = (await runs.latestForSignature(sigs[0]!.id))!
    await engine.requestHuman(first.id, 'Can you allow get_issue?')
    launcher.last.emit({ type: 'result', subtype: 'success', is_error: false, result: 'waiting' })
    await settle()
    expect((await runs.get(first.id))?.status).toBe('waiting_human')
    expect((await runs.latestForSignature(sigs[1]!.id))?.status).toBe('running')
  })
})

describe('Investigator and deleted runs', () => {
  it('puts the signature back to new when its open investigation is deleted', async () => {
    make(1)
    const pipelineId = await newPipeline()
    const sigs = await newSignatures(pipelineId, 2)
    await investigator.enqueue(pipelineId, sigs)
    await settle()
    const waiting = (await runs.latestForSignature(sigs[1]!.id))!
    expect(waiting.status).toBe('queued')
    await engine.remove(waiting.id)
    await settle()
    expect((await signatures.get(sigs[1]!.id))?.status).toBe('new')
  })
})
