/** The part of a KeyboardEvent the shortcut reads; kept DOM-free so tests run in node. */
export type KeyCombo = { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }

/** Cmd+N on macOS, Ctrl+N elsewhere: opens a new chat from any page. */
export function isNewChatShortcut(e: KeyCombo): boolean {
  return (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n'
}
