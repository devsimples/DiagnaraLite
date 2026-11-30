import { create } from 'zustand'

/** Unsent composer text per conversation ('new' or a run id), kept while the pages that show it unmount. */
interface DraftsState {
  drafts: Record<string, string>
  setDraft(key: string, text: string): void
}

export const useDrafts = create<DraftsState>((set) => ({
  drafts: {},
  setDraft: (key, text) =>
    set((s) => {
      const { [key]: _old, ...rest } = s.drafts
      return { drafts: text ? { ...rest, [key]: text } : rest }
    })
}))
