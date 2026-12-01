/** A ticket in the local sandbox Jira (ADR 0008). */
export interface SandboxIssue {
  key: string
  project: string
  type: string
  summary: string
  description: string
  status: string
  labels: string[]
  createdAt: string
  comments: { body: string; createdAt: string }[]
}
