import { describe, expect, it } from 'vitest'
import { isNewChatShortcut } from '../src/renderer/src/components/shortcuts'

const key = (k: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...mods
})

describe('isNewChatShortcut', () => {
  it('matches Cmd+N', () => {
    expect(isNewChatShortcut(key('n', { metaKey: true }))).toBe(true)
  })

  it('matches Ctrl+N', () => {
    expect(isNewChatShortcut(key('n', { ctrlKey: true }))).toBe(true)
  })

  it('matches with Caps Lock on', () => {
    expect(isNewChatShortcut(key('N', { metaKey: true }))).toBe(true)
  })

  it('leaves Shift and Alt combinations alone', () => {
    expect(isNewChatShortcut(key('N', { metaKey: true, shiftKey: true }))).toBe(false)
    expect(isNewChatShortcut(key('n', { ctrlKey: true, altKey: true }))).toBe(false)
  })
})
