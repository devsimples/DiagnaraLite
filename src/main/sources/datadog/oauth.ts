import { randomBytes } from 'node:crypto'
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'

/** Where OAuth state is kept. The Electron implementation encrypts it with safeStorage (ADR 0003). */
export interface SecretStore {
  get(key: string): Promise<string | undefined>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
}

export class MemorySecretStore implements SecretStore {
  private readonly values = new Map<string, string>()
  async get(key: string) {
    return this.values.get(key)
  }
  async set(key: string, value: string) {
    this.values.set(key, value)
  }
  async delete(key: string) {
    this.values.delete(key)
  }
}

interface Saved {
  client?: OAuthClientInformationMixed
  tokens?: OAuthTokens
  verifier?: string
}

/** Client name registered in the Datadog org. Neutral on purpose (ADR 0003). */
export const OAUTH_CLIENT_NAME = 'Log Poller'

/** OAuth client provider for the MCP SDK, persisting registration and tokens per server URL. */
export class DatadogOAuthProvider implements OAuthClientProvider {
  private lastState = ''

  constructor(
    private readonly store: SecretStore,
    private readonly opts: { serverUrl: string; redirectUrl: string; openBrowser: (url: string) => void }
  ) {}

  get redirectUrl(): string {
    return this.opts.redirectUrl
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: OAUTH_CLIENT_NAME,
      redirect_uris: [this.opts.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: 'mcp_all'
    }
  }

  /** The state sent with the last authorization request, checked by the callback server. */
  get expectedState(): string {
    return this.lastState
  }

  state(): string {
    this.lastState = randomBytes(16).toString('hex')
    return this.lastState
  }

  async clientInformation() {
    return (await this.load()).client
  }
  async saveClientInformation(client: OAuthClientInformationMixed) {
    await this.save({ client })
  }
  async tokens() {
    return (await this.load()).tokens
  }
  async saveTokens(tokens: OAuthTokens) {
    await this.save({ tokens })
  }
  async saveCodeVerifier(verifier: string) {
    await this.save({ verifier })
  }
  async codeVerifier() {
    const verifier = (await this.load()).verifier
    if (!verifier) throw new Error('no PKCE code verifier saved')
    return verifier
  }
  redirectToAuthorization(url: URL) {
    this.opts.openBrowser(url.toString())
  }
  async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery') {
    if (scope === 'all') return this.store.delete(this.key)
    const saved = await this.load()
    if (scope === 'client') delete saved.client
    if (scope === 'tokens') delete saved.tokens
    if (scope === 'verifier') delete saved.verifier
    await this.store.set(this.key, JSON.stringify(saved))
  }

  async hasTokens(): Promise<boolean> {
    return Boolean((await this.load()).tokens)
  }

  private get key() {
    return `oauth:${this.opts.serverUrl}`
  }
  private async load(): Promise<Saved> {
    const raw = await this.store.get(this.key)
    return raw ? (JSON.parse(raw) as Saved) : {}
  }
  private async save(patch: Saved) {
    await this.store.set(this.key, JSON.stringify({ ...(await this.load()), ...patch }))
  }
}
