import { describe, expect, it } from 'vitest'
import { applyTemplateVariables, extractMetricQueries, templateValues } from '../src/main/reviews/dashboard'

const DASHBOARD = {
  title: 'Checkout health',
  template_variables: [
    { name: 'env', prefix: 'env', default: 'prod' },
    { name: 'tenant', prefix: 'tenant', default: '*' }
  ],
  widgets: [
    {
      definition: {
        type: 'group',
        title: 'Overview',
        widgets: [
          {
            definition: {
              type: 'timeseries',
              title: 'Errors by route',
              requests: [
                {
                  queries: [
                    { data_source: 'metrics', name: 'q1', query: 'sum:checkout.errors{$env,$tenant} by {route}.as_count()' },
                    { data_source: 'logs', name: 'q2', search: { query: 'status:error' } }
                  ]
                }
              ]
            }
          }
        ]
      }
    },
    { definition: { type: 'query_value', title: 'p95 latency', requests: [{ q: 'p95:checkout.duration{$env}' }] } },
    { definition: { type: 'note', content: 'hello' } },
    { definition: { type: 'timeseries', title: 'Same query again', requests: [{ q: 'p95:checkout.duration{$env}' }] } }
  ]
}

describe('extractMetricQueries', () => {
  it('collects metric queries from every widget, groups included, once each', () => {
    expect(extractMetricQueries(DASHBOARD)).toEqual([
      { source: 'Errors by route', query: 'sum:checkout.errors{$env,$tenant} by {route}.as_count()' },
      { source: 'p95 latency', query: 'p95:checkout.duration{$env}' }
    ])
  })

  it('returns nothing for a dashboard without widgets', () => {
    expect(extractMetricQueries({})).toEqual([])
  })
})

describe('templateValues', () => {
  it('sets the environment variable and keeps the other defaults', () => {
    expect(templateValues(DASHBOARD, 'env', 'stage')).toEqual([
      { name: 'env', prefix: 'env', value: 'stage' },
      { name: 'tenant', prefix: 'tenant', value: '*' }
    ])
  })

  it('adds the environment variable when the dashboard does not declare it', () => {
    expect(templateValues({}, 'env', 'prod')).toEqual([{ name: 'env', prefix: 'env', value: 'prod' }])
  })

  it('keeps the dashboard default when no environment is given', () => {
    expect(templateValues(DASHBOARD, 'env', null)[0]).toEqual({ name: 'env', prefix: 'env', value: 'prod' })
  })
})

describe('applyTemplateVariables', () => {
  const vars = [
    { name: 'env', prefix: 'env', value: 'prod' },
    { name: 'tenant', prefix: 'tenant', value: '*' },
    { name: 'environment', prefix: null, value: 'eu' }
  ]

  it('replaces prefixed variables and drops wildcard ones from the scope', () => {
    expect(applyTemplateVariables('sum:checkout.errors{$env,$tenant} by {route}.as_count()', vars)).toBe('sum:checkout.errors{env:prod} by {route}.as_count()')
  })

  it('leaves a wildcard scope when every filter is a wildcard', () => {
    expect(applyTemplateVariables('avg:x{$tenant}', vars)).toBe('avg:x{*}')
  })

  it('replaces .value with the bare value and does not touch longer names', () => {
    expect(applyTemplateVariables('avg:x{region:$environment,stage:$env.value}', vars)).toBe('avg:x{region:eu,stage:prod}')
  })
})
