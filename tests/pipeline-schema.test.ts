import { describe, expect, it } from 'vitest'
import { parseDuration, parsePipelineYaml } from '../src/main/pipelines/schema'

const VALID = `
version: 1
name: aaa-after-deploy
description: Watch AAA after the deploy
source:
  type: datadog_mcp
  server: datadog
  query: "service:aaa env:prod status:error"
  interval: 2m
  lookback: 10m
baseline:
  since: "2026-11-17T18:00:00-03:00"
  window: 24h
dedup:
  fields: [service, env, error_kind]
  stack_frames: 3
investigation:
  prompt: Investigate this new error.
  model: opus
  max_turns: 40
limits:
  max_new_signatures_per_tick: 5
`

describe('parseDuration', () => {
  it('reads seconds, minutes, hours and days', () => {
    expect(parseDuration('30s')).toBe(30_000)
    expect(parseDuration('2m')).toBe(120_000)
    expect(parseDuration('24h')).toBe(86_400_000)
    expect(parseDuration('7d')).toBe(604_800_000)
  })
  it('rejects anything else', () => {
    expect(parseDuration('2 minutes')).toBeUndefined()
    expect(parseDuration('m2')).toBeUndefined()
  })
})

describe('parsePipelineYaml', () => {
  it('accepts a valid pipeline and resolves durations', () => {
    const r = parsePipelineYaml(VALID)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.pipeline.name).toBe('aaa-after-deploy')
    expect(r.pipeline.source).toMatchObject({ connection: 'mcp:datadog', implicitMcpServer: 'datadog', intervalMs: 120_000, lookbackMs: 600_000 })
    expect(r.pipeline.baseline).toEqual({ since: '2026-11-17T21:00:00.000Z', windowMs: 86_400_000 })
    expect(r.pipeline.dedup).toEqual({ fields: ['service', 'env', 'error_kind'], stackFrames: 3 })
    expect(r.pipeline.limits.maxNewSignaturesPerTick).toBe(5)
    expect(r.pipeline.investigation?.prompt).toBe('Investigate this new error.')
    expect(r.pipeline.investigation?.auto).toBe(false)
  })

  it('starts investigations on its own only when investigation.auto is true', () => {
    const r = parsePipelineYaml(VALID.replace('  max_turns: 40\n', '  max_turns: 40\n  auto: true\n'))
    expect(r.ok && r.pipeline.investigation?.auto).toBe(true)
  })

  it('applies defaults for the optional parts', () => {
    const r = parsePipelineYaml(`
version: 1
name: minimal
source:
  type: datadog_mcp
  query: "status:error"
`)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.pipeline.source).toMatchObject({ implicitMcpServer: 'datadog', intervalMs: 120_000, lookbackMs: 600_000 })
    expect(r.pipeline.dedup).toEqual({ fields: ['service', 'env', 'error_kind'], stackFrames: 3 })
    expect(r.pipeline.baseline).toBeUndefined()
    expect(r.pipeline.limits.maxNewSignaturesPerTick).toBe(5)
    expect(r.pipeline.access).toEqual({ repos: [], mcp: [], profiles: [], tools: [] })
  })

  it('reads the access profiles the pipeline picks', () => {
    const r = parsePipelineYaml(`${VALID}\naccess:\n  profiles: [tickets]\n`)
    expect(r.ok && r.pipeline.access.profiles).toEqual(['tickets'])
  })

  it('reports errors with their path', () => {
    const r = parsePipelineYaml(`
version: 1
name: Bad Name
source:
  type: datadog_mcp
  query: ""
  interval: 5s
`)
    expect(r.ok).toBe(false)
    if (r.ok) return
    const paths = r.errors.map((e) => e.path)
    expect(paths).toContain('name')
    expect(paths).toContain('source.query')
    expect(paths).toContain('source.interval')
  })

  it('reports YAML syntax errors', () => {
    const r = parsePipelineYaml('name: [unclosed')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors[0]?.path).toBe('(yaml)')
  })
})
