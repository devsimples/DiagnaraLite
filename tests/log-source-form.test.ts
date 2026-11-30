import { describe, expect, it } from 'vitest'
import type { LogSourceView } from '@shared/log-sources'
import { emptyForm, formFromView, formToInput, suggestName } from '../src/renderer/src/components/log-source-form'

describe('suggestName', () => {
  it('uses the provider and the site or region, adding a number when the name is taken', () => {
    expect(suggestName({ ...emptyForm('datadog'), site: 'EU1' }, [])).toBe('datadog-eu1')
    expect(suggestName({ ...emptyForm('newrelic'), region: 'US' }, ['newrelic-us'])).toBe('newrelic-us-2')
    expect(suggestName({ ...emptyForm('datadog'), site: 'US1-FED' }, [])).toBe('datadog-us1-fed')
  })
})

describe('formToInput', () => {
  it('builds a Datadog API-key source with both keys', () => {
    const form = { ...emptyForm('datadog'), name: 'datadog-prod', site: 'US3' as const, secrets: { api_key: ' a1 ', app_key: 'b2' } }
    expect(formToInput(form, { isNew: true, keyHints: {} })).toEqual({
      ok: true,
      input: { name: 'datadog-prod', entry: { provider: 'datadog', auth: 'api_keys', site: 'US3' }, secrets: { api_key: 'a1', app_key: 'b2' } }
    })
  })

  it('asks for every key of a new source, but keeps stored keys when editing', () => {
    const form = { ...emptyForm('datadog'), name: 'dd', secrets: { api_key: 'a1' } }
    expect(formToInput(form, { isNew: true, keyHints: {} })).toEqual({ ok: false, error: 'Enter the Application key.' })
    expect(formToInput(form, { isNew: false, keyHints: { api_key: '1111', app_key: '2222' } }).ok).toBe(true)
  })

  it('builds a New Relic source and checks the account ID', () => {
    const form = { ...emptyForm('newrelic'), name: 'nr', region: 'EU' as const, accountId: '42', description: 'Prod', secrets: { user_key: 'k' } }
    expect(formToInput(form, { isNew: true, keyHints: {} })).toEqual({
      ok: true,
      input: { name: 'nr', entry: { provider: 'newrelic', region: 'EU', accountId: 42, description: 'Prod' }, secrets: { user_key: 'k' } }
    })
    expect(formToInput({ ...form, accountId: '4x' }, { isNew: true, keyHints: {} })).toEqual({ ok: false, error: 'The Account ID is a number.' })
  })

  it('builds a Datadog MCP sign-in source without keys', () => {
    const form = { ...emptyForm('datadog'), name: 'dd-mcp', auth: 'mcp_oauth' as const, mcpServer: 'datadog' }
    expect(formToInput(form, { isNew: true, keyHints: {} })).toEqual({
      ok: true,
      input: { name: 'dd-mcp', entry: { provider: 'datadog', auth: 'mcp_oauth', mcpServer: 'datadog' }, secrets: {} }
    })
  })

  it('rejects names pipelines cannot use', () => {
    expect(formToInput({ ...emptyForm('datadog'), name: 'Prod DD' }, { isNew: true, keyHints: {} })).toEqual({
      ok: false,
      error: 'Use lowercase letters, numbers and dashes for the name.'
    })
  })
})

describe('formFromView', () => {
  it('fills the form from a saved source, without any key', () => {
    const view: LogSourceView = {
      name: 'nr',
      entry: { provider: 'newrelic', region: 'JP', accountId: 7 },
      state: 'connected',
      pipelines: [],
      implicit: false,
      keyHints: { user_key: '9999' }
    }
    expect(formFromView(view)).toMatchObject({ provider: 'newrelic', name: 'nr', region: 'JP', accountId: '7', secrets: {} })
  })
})
