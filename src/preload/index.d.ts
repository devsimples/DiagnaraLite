import type { LiteApi } from '../shared/ipc'

declare global {
  interface Window {
    lite: LiteApi
  }
}
