import { describe, expect, it } from 'vitest'
import { rangeOfPath } from '../src/renderer/src/components/editor/yaml-ranges'

const text = `apps:
  orders-service:
    datadog_service: orders-api
  inventory-service:
    repo: ~/dev/inventory-service
dedup:
  fields: [service, env]
`

const slice = (r: { from: number; to: number } | null) => (r ? text.slice(r.from, r.to) : null)

describe('rangeOfPath', () => {
  it('points at the value of a field that exists', () => {
    expect(slice(rangeOfPath(text, 'apps.inventory-service.repo'))).toBe('~/dev/inventory-service')
  })

  it('points at an item of a list by its index', () => {
    expect(slice(rangeOfPath(text, 'dedup.fields.1'))).toBe('env')
  })

  it('points at the key of the closest parent when the field is missing', () => {
    expect(slice(rangeOfPath(text, 'apps.orders-service.repo'))).toBe('orders-service')
  })

  it('points at the first line when the problem is in the whole document', () => {
    expect(slice(rangeOfPath(text, '(root)'))).toBe('apps:')
  })

  it('points at the first line when a top-level field is missing', () => {
    expect(slice(rangeOfPath(text, 'source.query'))).toBe('apps:')
  })

  it('points at the syntax error when the text does not parse', () => {
    const broken = 'apps:\n  orders-service:\n    repo: x\n  bad\nlimits: 1\n'
    const r = rangeOfPath(broken, '(yaml)')
    expect(r && broken.slice(r.from, r.to)).toBe('bad')
  })
})
