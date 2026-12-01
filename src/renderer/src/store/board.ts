import { create } from 'zustand'
import { DEFAULT_BOARD_VIEW, type BoardView } from '../components/board-view'

/** Sort and filters of the error board. Kept outside the page so they survive switching pages. */
interface BoardViewState {
  view: BoardView
  update(patch: Partial<BoardView>): void
  reset(): void
}

export const useBoardView = create<BoardViewState>((set) => ({
  view: DEFAULT_BOARD_VIEW,
  update: (patch) => set((s) => ({ view: { ...s.view, ...patch } })),
  reset: () => set({ view: DEFAULT_BOARD_VIEW })
}))
