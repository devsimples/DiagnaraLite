/** Files that make up the company context and can be edited in the app. */
export type ContextFileId = 'context' | 'catalog'

/** One editable context file as read from disk. */
export interface ContextFile {
  path: string
  /** False until the engineer saves it for the first time; `content` is then the example. */
  exists: boolean
  content: string
  /** Hash of the content on disk, or null when the file does not exist. Sent back on save to detect changes made meanwhile. */
  version: string | null
}

/** Why the content cannot be saved, for example a catalog.yaml field the pipelines would reject. */
export interface ContextProblem {
  path: string
  message: string
}
