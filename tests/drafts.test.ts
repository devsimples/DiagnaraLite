import { beforeEach, describe, expect, it } from 'vitest'
import { useDrafts } from '../src/renderer/src/store/drafts'

describe('drafts store', () => {
  beforeEach(() => useDrafts.setState({ drafts: {} }))

  it('keeps what was typed for a conversation', () => {
    useDrafts.getState().setDraft('new', 'look at orders-service')
    expect(useDrafts.getState().drafts['new']).toBe('look at orders-service')
  })

  it('forgets a conversation whose draft was cleared', () => {
    useDrafts.getState().setDraft('run-1', 'hello')
    useDrafts.getState().setDraft('run-1', '')
    expect(useDrafts.getState().drafts).toEqual({})
  })
})
