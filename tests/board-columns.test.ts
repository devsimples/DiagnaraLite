import { describe, expect, it } from 'vitest'
import { BOARD_COLUMNS } from '@shared/signals'

describe('BOARD_COLUMNS', () => {
  it('shows ticketed cards in Closed, without a Ticketed column', () => {
    expect(BOARD_COLUMNS.map((c) => c.title)).toEqual(['New', 'Investigating', 'Triaged', 'Closed'])
    expect(BOARD_COLUMNS.find((c) => c.title === 'Closed')?.statuses).toContain('ticketed')
  })
})
