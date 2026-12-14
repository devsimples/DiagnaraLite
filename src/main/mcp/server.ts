import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'
import { MOVABLE_STATUSES, SIGNATURE_STATUSES, type MovableStatus, type SignatureStatus } from '@shared/signals'
import type { SandboxIssue } from '@shared/tickets'
import type { SignatureQuery } from '../signatures/store'
import type { NewSandboxIssue } from '../tickets/sandbox-jira'

export const LITE_MCP_NAME = 'diagnara-lite'
export const SANDBOX_JIRA_MCP_NAME = 'sandbox-jira'
export const RUN_ID_HEADER = 'X-Lite-Run-Id'
const LITE_PATH = '/mcp'
const SANDBOX_JIRA_PATH = '/sandbox-jira/mcp'

export interface LinkTicketInput {
  key: string
  url?: string
  action: 'created' | 'commented'
}

export interface SetSignatureStatusInput {
  ids: string[]
  status: MovableStatus
}

export interface SetSignatureStatusResult {
  moved: { id: string; from: SignatureStatus; to: SignatureStatus }[]
  skipped: { id: string; reason: string }[]
}

export interface DeleteSignaturesInput {
  ids: string[]
}

export interface DeleteSignaturesResult {
  deleted: { id: string; service: string | null; message: string; status: SignatureStatus }[]
  skipped: { id: string; reason: string }[]
}

/** The local Jira stand-in (ADR 0008). Implemented by SandboxJira. */
export interface SandboxJiraHandlers {
  create(input: NewSandboxIssue): Promise<SandboxIssue>
  get(key: string): Promise<SandboxIssue | undefined>
  search(query: { text?: string; project?: string; includeClosed?: boolean }): Promise<SandboxIssue[]>
  comment(key: string, body: string): Promise<void>
}

/** What the Lite MCP tools call into. */
export interface LiteMcpHandlers {
  requestHuman(runId: string | undefined, question: string, context?: string): Promise<string>
  signatureSearch(runId: string | undefined, query: Omit<SignatureQuery, 'limit'>): Promise<object>
  linkTicket(runId: string | undefined, input: LinkTicketInput): Promise<string>
  setSignatureStatus(runId: string | undefined, input: SetSignatureStatusInput): Promise<SetSignatureStatusResult>
  deleteSignatures(runId: string | undefined, input: DeleteSignaturesInput): Promise<DeleteSignaturesResult>
  jira: SandboxJiraHandlers
  /** Pipeline tools of the general chat (story 004). Absent until pipelines are ready. */
  pipelines?: PipelineToolHandlers
}

/** The pipeline tools. Implemented by PipelineChatTools, which refuses them outside the general chat. */
export interface PipelineToolHandlers {
  catalog(runId: string | undefined): Promise<object>
  schema(runId: string | undefined): Promise<object>
  validate(runId: string | undefined, yaml: string): Promise<object>
  create(runId: string | undefined, yaml: string): Promise<object>
  update(runId: string | undefined, id: string, yaml: string): Promise<object>
  list(runId: string | undefined): Promise<object>
  dryRun(runId: string | undefined, id: string, lookback?: string): Promise<object>
  runNow(runId: string | undefined, id: string): Promise<object>
  pause(runId: string | undefined, ids: string[]): Promise<object>
  start(runId: string | undefined, ids: string[]): Promise<object>
}

const json = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] })
const failure = (message: string) => ({ isError: true, content: [{ type: 'text' as const, text: message }] })
export const sandboxIssueUrl = (key: string) => `sandbox://${key}`

const MAX_BODY = 1024 * 1024

/**
 * The MCP server Claude uses to talk back to Lite (ADR 0006).
 * Stateless Streamable HTTP on 127.0.0.1: one McpServer per request, bound to the run id in the header.
 */
export class LiteMcpServer {
  private http?: Server
  private base?: string

  constructor(private readonly handlers: LiteMcpHandlers) {}

  async start(port: number): Promise<{ url: string }> {
    const http = createServer((req, res) => void this.handle(req, res))
    await new Promise<void>((resolve, reject) => {
      http.once('error', reject)
      http.listen(port, '127.0.0.1', () => resolve())
    })
    this.http = http
    this.base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`
    return { url: `${this.base}${LITE_PATH}` }
  }

  async stop(): Promise<void> {
    const http = this.http
    if (!http) return
    this.http = undefined
    http.closeAllConnections()
    await new Promise<void>((resolve) => http.close(() => resolve()))
  }

  /** Claude Code `--mcp-config` content for one session: the Lite tools and the sandbox Jira. */
  configFor(runId?: string): object {
    if (!this.base) throw new Error('Lite MCP server not started')
    const headers = runId ? { [RUN_ID_HEADER]: runId } : {}
    return {
      mcpServers: {
        [LITE_MCP_NAME]: { type: 'http', url: `${this.base}${LITE_PATH}`, headers },
        [SANDBOX_JIRA_MCP_NAME]: { type: 'http', url: `${this.base}${SANDBOX_JIRA_PATH}`, headers }
      }
    }
  }

  private buildServer(runId: string | undefined): McpServer {
    const server = new McpServer({ name: LITE_MCP_NAME, version: '0.1.0' })
    server.registerTool(
      'request_human',
      {
        title: 'Ask the engineer',
        description:
          'Use when the investigation is blocked by missing context, access or a decision only the engineer can make. ' +
          'Records the question and notifies the engineer. After calling it, end your turn with a short summary of what you know; ' +
          'the answer arrives as a new message in this same session.',
        inputSchema: {
          question: z.string().min(1).describe('A specific question for the engineer'),
          context: z.string().optional().describe('What was already tried and why it is blocked')
        }
      },
      async ({ question, context }) => {
        const text = await this.handlers.requestHuman(runId, question, context)
        return { content: [{ type: 'text', text }] }
      }
    )
    server.registerTool(
      'signature_search',
      {
        title: 'Search known errors',
        description:
          'Searches the errors already seen by this tool, with their status, verdict title and linked ticket. ' +
          'Use it before creating a ticket, to find out whether the same problem was already reported, ' +
          'and to find the cards to move with signature_set_status. All given filters must match.',
        inputSchema: {
          text: z.string().optional().describe('Words from the error message or error kind'),
          service: z.string().optional().describe('Service name, as in the logs'),
          statuses: z.array(z.enum(SIGNATURE_STATUSES)).optional().describe('Only cards in these statuses'),
          ticket: z.string().optional().describe('Only cards linked to this ticket key, such as CHK-12')
        }
      },
      async (query) => json(await this.handlers.signatureSearch(runId, query))
    )
    server.registerTool(
      'link_ticket',
      {
        title: 'Link the ticket to this error',
        description:
          'Call right after creating or commenting on a ticket for the error under investigation. ' +
          'Records the ticket key so the same error is not reported twice.',
        inputSchema: {
          key: z.string().min(1).describe('Ticket key, such as CHK-12'),
          url: z.string().optional().describe('Ticket URL, when known'),
          action: z.enum(['created', 'commented']).describe('Whether this run created the ticket or commented on an existing one')
        }
      },
      async (input) => {
        try {
          return { content: [{ type: 'text', text: await this.handlers.linkTicket(runId, input) }] }
        } catch (error) {
          return failure(error instanceof Error ? error.message : String(error))
        }
      }
    )
    server.registerTool(
      'signature_set_status',
      {
        title: 'Move cards on the error board',
        description:
          'Moves one or more cards of the error board to another status, when the engineer asks for it in the chat. ' +
          'Find the cards with signature_search first. Board columns: New (new), Triaged (triaged) and ' +
          'Closed (resolved, ignored, not_a_bug, duplicate); "done", "completed" or "closed" means resolved unless the engineer says otherwise. ' +
          'Cards with an open investigation are skipped. Only works in the engineer chat, not inside an investigation.',
        inputSchema: {
          ids: z.array(z.string().min(1)).min(1).max(100).describe('Signature ids, as returned by signature_search'),
          status: z.enum(MOVABLE_STATUSES)
        }
      },
      async (input) => {
        try {
          return json(await this.handlers.setSignatureStatus(runId, input))
        } catch (error) {
          return failure(error instanceof Error ? error.message : String(error))
        }
      }
    )
    server.registerTool(
      'signature_delete',
      {
        title: 'Delete cards from the error board',
        description:
          'Deletes one or more cards of the error board for good, with their occurrence history, when the engineer explicitly asks to delete them in the chat. ' +
          'It cannot be undone: to only clear the board, prefer signature_set_status with ignored or resolved. ' +
          'Find the cards with signature_search, show the list and get the engineer\'s confirmation before calling it. ' +
          'Past investigation runs are kept, without the card. If the same error happens again, the poll shows it as a new card. ' +
          'Cards with an open investigation are skipped. Only works in the engineer chat, not inside an investigation.',
        inputSchema: {
          ids: z.array(z.string().min(1)).min(1).max(100).describe('Signature ids, as returned by signature_search')
        }
      },
      async (input) => {
        try {
          return json(await this.handlers.deleteSignatures(runId, input))
        } catch (error) {
          return failure(error instanceof Error ? error.message : String(error))
        }
      }
    )
    this.registerPipelineTools(server, runId)
    return server
  }

  /**
   * Create, test, list, pause and start pipelines from the general chat (story 004).
   * None of them activates a draft: the engineer does, in the review card. pipeline_start only resumes a pipeline that ran before.
   */
  private registerPipelineTools(server: McpServer, runId: string | undefined): void {
    const handlers = this.handlers.pipelines
    if (!handlers) return
    const run = async (work: () => Promise<object>) => {
      try {
        return json(await work())
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error))
      }
    }
    const yaml = z.string().min(1).describe('The full pipeline YAML')
    const id = z.string().min(1).describe('Pipeline id, from pipeline_create or pipeline_list')
    server.registerTool(
      'catalog_get',
      {
        title: 'Read the catalog',
        description:
          'Apps, databases, MCP servers available to investigations, access profiles and log sources, with the state of each log source. ' +
          'Use it before writing a pipeline: source.connection must be one of its log sources. It never contains keys.'
      },
      () => run(() => handlers.catalog(runId))
    )
    server.registerTool(
      'pipeline_schema',
      {
        title: 'Pipeline YAML format',
        description:
          'JSON Schemas and commented examples of both pipeline kinds: log pipelines (poll a query) and review pipelines (kind: review, a scheduled review of a dashboard).'
      },
      () => run(() => handlers.schema(runId))
    )
    server.registerTool(
      'pipeline_validate',
      { title: 'Validate a pipeline', description: 'Checks the YAML and its log source against the catalog, without saving.', inputSchema: { yaml } },
      (input) => run(() => handlers.validate(runId, input.yaml))
    )
    server.registerTool(
      'pipeline_create',
      {
        title: 'Create a pipeline draft',
        description:
          'Validates and saves the pipeline as a draft. A review card appears in the chat, where the engineer tests it and clicks Activate. ' +
          'Nothing is saved when the YAML is invalid.',
        inputSchema: { yaml }
      },
      (input) => run(() => handlers.create(runId, input.yaml))
    )
    server.registerTool(
      'pipeline_update',
      {
        title: 'Update a pipeline',
        description: 'Replaces the YAML of a pipeline. An active pipeline is paused first; the engineer reactivates it in the review card.',
        inputSchema: { id, yaml }
      },
      (input) => run(() => handlers.update(runId, input.id, input.yaml))
    )
    server.registerTool(
      'pipeline_list',
      { title: 'List pipelines', description: 'Pipelines with kind, status, log source, query or schedule, last tick and next run. `active` only means switched on: `running` is true while a poll or review is in progress, and `openRuns` counts its investigations still open.' },
      () => run(() => handlers.list(runId))
    )
    server.registerTool(
      'pipeline_dry_run',
      {
        title: 'Test a pipeline without investigating',
        description:
          'Reads the pipeline window from its log source and groups errors like the poll does, without saving anything and without opening investigations. ' +
          'Returns events read, how many errors would be new or are already known, and up to five examples. ' +
          'For a review pipeline it runs the pre-check instead: the metric series that changed since the last review and whether a review would open. No Claude session.',
        inputSchema: { id, lookback: z.string().optional().describe('Log pipelines only: window to read, like 30m or 6h, at most 24h. Defaults to the pipeline lookback') }
      },
      (input) => run(() => handlers.dryRun(runId, input.id, input.lookback))
    )
    server.registerTool(
      'pipeline_run_now',
      {
        title: 'Run an active pipeline now',
        description: 'Starts a tick of an active log pipeline right away. For an active review pipeline it starts a review, which may open a Claude session and spend plan quota.',
        inputSchema: { id }
      },
      (input) => run(() => handlers.runNow(runId, input.id))
    )
    const ids = z.array(z.string().min(1)).min(1).max(100).describe('Pipeline ids, from pipeline_list')
    server.registerTool(
      'pipeline_pause',
      {
        title: 'Pause pipelines',
        description:
          'Pauses one or more active pipelines when the engineer asks for it in the chat ("pause", "disable", "stop"). ' +
          'A paused pipeline stops polling or reviewing and opens no investigations; nothing is deleted and pipeline_start resumes it. ' +
          'For "all", pass every active id from pipeline_list. Returns what was paused and what was skipped, with the reason.',
        inputSchema: { ids }
      },
      (input) => run(() => handlers.pause(runId, input.ids))
    )
    server.registerTool(
      'pipeline_start',
      {
        title: 'Start paused pipelines',
        description:
          'Starts again one or more paused pipelines, or pipelines in error, when the engineer asks for it in the chat ("start", "enable", "resume"), ' +
          'with the same checks as the Activate button. A log pipeline polls right away; a review waits for its schedule. ' +
          'Drafts are skipped: the engineer activates a draft in its review card. Returns what was started and what was skipped, with the reason.',
        inputSchema: { ids }
      },
      (input) => run(() => handlers.start(runId, input.ids))
    )
  }

  /** Jira-like tools backed by the local database (ADR 0008). */
  private buildSandboxJira(): McpServer {
    const jira = this.handlers.jira
    const server = new McpServer({ name: SANDBOX_JIRA_MCP_NAME, version: '0.1.0' })
    const withUrl = (issue: SandboxIssue) => ({ ...issue, url: sandboxIssueUrl(issue.key) })
    server.registerTool(
      'search_issues',
      {
        title: 'Search issues',
        description: 'Searches issues in the issue tracker of this environment by words in the summary or description. Returns open issues unless includeClosed is true.',
        inputSchema: {
          text: z.string().optional(),
          project: z.string().optional().describe('Project key, such as CHK'),
          includeClosed: z.boolean().optional()
        }
      },
      async (query) => json({ issues: (await jira.search(query)).map(withUrl) })
    )
    server.registerTool(
      'get_issue',
      { title: 'Get an issue', description: 'Returns an issue with its comments.', inputSchema: { key: z.string().min(1) } },
      async ({ key }) => {
        const issue = await jira.get(key)
        return issue ? json(withUrl(issue)) : failure(`issue ${key} does not exist`)
      }
    )
    server.registerTool(
      'create_issue',
      {
        title: 'Create an issue',
        description: 'Creates an issue in the issue tracker of this environment and returns its key.',
        inputSchema: {
          project: z.string().min(1).describe('Project key, such as CHK'),
          type: z.string().default('Bug').describe('Issue type, such as Bug or Task'),
          summary: z.string().min(1),
          description: z.string().min(1).describe('Markdown body'),
          labels: z.array(z.string()).optional()
        }
      },
      async (input) => json(withUrl(await jira.create(input)))
    )
    server.registerTool(
      'add_comment',
      { title: 'Comment on an issue', description: 'Adds a comment to an existing issue.', inputSchema: { key: z.string().min(1), body: z.string().min(1) } },
      async ({ key, body }) => {
        try {
          await jira.comment(key, body)
          return json({ key, url: sandboxIssueUrl(key.toUpperCase()), commented: true })
        } catch (error) {
          return failure(error instanceof Error ? error.message : String(error))
        }
      }
    )
    return server
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = req.url?.split('?')[0]
    if (path !== LITE_PATH && path !== SANDBOX_JIRA_PATH) {
      res.writeHead(404).end()
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end()
      return
    }
    try {
      const body = await readJson(req)
      const header = req.headers[RUN_ID_HEADER.toLowerCase()]
      const runId = Array.isArray(header) ? header[0] : header
      const server = path === SANDBOX_JIRA_PATH ? this.buildSandboxJira() : this.buildServer(runId || undefined)
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
      res.on('close', () => {
        void transport.close()
        void server.close()
      })
      await server.connect(transport)
      await transport.handleRequest(req, res, body)
    } catch (error) {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: String(error) }, id: null }))
      }
    }
  }
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY) throw new Error('request body too large')
    chunks.push(chunk as Buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  return text ? JSON.parse(text) : undefined
}
