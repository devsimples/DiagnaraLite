import { describe, expect, it } from 'vitest'
import { nextSelection } from '../src/renderer/src/components/selection'

const order = ['a', 'b', 'c', 'd', 'e']

describe('nextSelection', () => {
  it('toggles the clicked run', () => {
    expect([...nextSelection(new Set(['a']), order, 'c', 'a', false)].sort()).toEqual(['a', 'c'])
  })

  it('with shift, selects every run between the anchor and the clicked run', () => {
    expect([...nextSelection(new Set(['b']), order, 'e', 'b', true)].sort()).toEqual(['b', 'c', 'd', 'e'])
  })
})
