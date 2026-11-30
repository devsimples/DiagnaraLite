import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js'
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { waitForOAuthCallback } from './callback-server'
import type { DatadogOAuthProvider } from './oauth'
import { buildPollScript, parsePollResult, type PollParams, type PollResult } from './poll-script'

export type DatadogStatus = 'unknown' | 'connected' | 'needs_login' | 'signing_in' | 'error'

/** Neutral names: they show up in Datadog audit data (ADR 0003). */
const CLIENT_INFO = { name: 'log-poller', version: '0.1.0' }
export const POLL_INTENT = 'Poll recent error logs for a monitored service'
const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000

export interface DatadogClientOptions {
  url: string
  /** Credentials from the Claude Code config, tried first. */
  headers?: Record<string, string>
  oauth?: DatadogOAuthProvider
  /** Port of the loopback server that receives the OAuth redirect. */
  callbackPort?: number
  onStatus?: (status: DatadogStatus, detail?: string) => void
}

const isUnauthorized = (error: unknown) =>
  error instanceof UnauthorizedError ||
  (error instanceof StreamableHTTPError && error.code === 401) ||
  (error instanceof Error && /\b401\b|Unauthorized/.test(error.message))

/** Talks to the Datadog MCP server without Claude: polls logs with a fixed script (ADR 0003). */
export class DatadogMcpClient {
  status: DatadogStatus = 'unknown'
  private client?: Client
  private transport?: StreamableHTTPClientTransport
  private headersRejected = false

  constructor(private readonly opts: DatadogClientOptions) {}

  async poll(params: PollParams): Promise<PollResult> {
    const client = await this.connect()
    try {
      const result = await client.callTool(
        { name: 'execute_code', arguments: { code: buildPollScript(params), telemetry: { intent: POLL_INTENT }, timeout: 120 } },
        undefined,
        { timeout: 150_000 }
      )
      return parsePollResult(result)
    } catch (error) {
      if (isUnauthorized(error)) {
        await this.reset()
        this.setStatus('needs_login')
        throw new Error('Datadog refused the credentials. Sign in to Datadog in Settings.')
      }
      throw error
    }
  }

  /** Runs the OAuth flow: opens the browser, waits for the redirect and stores the tokens. */
  async signIn(): Promise<void> {
    const oauth = this.opts.oauth
    if (!oauth) throw new Error('OAuth is not configured for this Datadog server')
    await this.reset()
    this.setStatus('signing_in')
    const pending = waitForOAuthCallback({ port: this.opts.callbackPort ?? 0, expectedState: () => oauth.expectedState, timeoutMs: SIGN_IN_TIMEOUT_MS })
    try {
      await pending.ready
      const transport = new StreamableHTTPClientTransport(new URL(this.opts.url), { authProvider: oauth })
      const client = new Client(CLIENT_INFO)
      try {
        await client.connect(transport)
        // Tokens were still valid; no browser round trip was needed.
        pending.cancel()
        this.client = client
        this.transport = transport
        this.setStatus('connected')
        return
      } catch (error) {
        if (!(error instanceof UnauthorizedError)) throw error
      }
      const code = await pending.code
      await transport.finishAuth(code)
      await client.close().catch(() => {})
      await this.connectWithOAuth()
    } catch (error) {
      pending.cancel()
      this.setStatus('needs_login', error instanceof Error ? error.message : String(error))
      throw error
    }
  }

  /** Connects if possible and reports the status, without throwing. */
  async check(): Promise<DatadogStatus> {
    try {
      await this.connect()
    } catch {
      // connect() already recorded needs_login or error.
    }
    return this.status
  }

  async close(): Promise<void> {
    await this.reset()
  }

  private async connect(): Promise<Client> {
    if (this.client) return this.client

    if (this.opts.headers && !this.headersRejected) {
      const transport = new StreamableHTTPClientTransport(new URL(this.opts.url), { requestInit: { headers: this.opts.headers } })
      const client = new Client(CLIENT_INFO)
      try {
        await client.connect(transport)
        this.client = client
        this.transport = transport
        this.setStatus('connected')
        return client
      } catch (error) {
        await client.close().catch(() => {})
        if (!isUnauthorized(error)) {
          this.setStatus('error', error instanceof Error ? error.message : String(error))
          throw error
        }
        this.headersRejected = true
      }
    }

    if (!this.opts.oauth || !(await this.opts.oauth.hasTokens())) {
      this.setStatus('needs_login')
      throw new Error('Sign in to Datadog in Settings to start polling.')
    }
    return this.connectWithOAuth()
  }

  private async connectWithOAuth(): Promise<Client> {
    const oauth = this.opts.oauth
    if (!oauth) throw new Error('OAuth is not configured')
    const transport = new StreamableHTTPClientTransport(new URL(this.opts.url), { authProvider: oauth })
    const client = new Client(CLIENT_INFO)
    try {
      await client.connect(transport)
    } catch (error) {
      await client.close().catch(() => {})
      if (isUnauthorized(error)) {
        this.setStatus('needs_login')
        throw new Error('The Datadog sign-in expired. Sign in again in Settings.')
      }
      this.setStatus('error', error instanceof Error ? error.message : String(error))
      throw error
    }
    this.client = client
    this.transport = transport
    this.setStatus('connected')
    return client
  }

  private async reset(): Promise<void> {
    const client = this.client
    this.client = undefined
    this.transport = undefined
    await client?.close().catch(() => {})
  }

  private setStatus(status: DatadogStatus, detail?: string): void {
    this.status = status
    this.opts.onStatus?.(status, detail)
  }
}
