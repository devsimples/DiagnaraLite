import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface PendingCallback {
  /** Resolves once the loopback server listens. */
  ready: Promise<{ port: number }>
  /** Resolves with the authorization code, or rejects on error, wrong state or timeout. */
  code: Promise<string>
  cancel(): void
}

const PAGE = (title: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head>` +
  `<body style="font-family:-apple-system,sans-serif;background:#f8fafc;color:#121721;display:grid;place-items:center;height:100vh;margin:0">` +
  `<div style="text-align:center"><h2 style="color:#8143ec">${title}</h2><p>${body}</p></div></body></html>`

/** One-shot loopback HTTP server that receives the OAuth redirect on 127.0.0.1 (ADR 0003). */
export function waitForOAuthCallback(opts: { port: number; expectedState: string | (() => string); timeoutMs: number }): PendingCallback {
  const expected = () => (typeof opts.expectedState === 'function' ? opts.expectedState() : opts.expectedState)
  let settle!: { resolve: (code: string) => void; reject: (error: Error) => void }
  const code = new Promise<string>((resolve, reject) => {
    settle = { resolve, reject }
  })
  code.catch(() => {})

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (url.pathname !== '/oauth/callback') {
      res.writeHead(404).end()
      return
    }
    const error = url.searchParams.get('error')
    const state = url.searchParams.get('state')
    const value = url.searchParams.get('code')
    if (!state || state !== expected()) {
      res.writeHead(400, { 'Content-Type': 'text/html' }).end(PAGE('Sign-in failed', 'The response did not match this sign-in attempt. Try again from the app.'))
      finish(new Error('OAuth state mismatch'))
    } else if (error) {
      res.writeHead(400, { 'Content-Type': 'text/html' }).end(PAGE('Sign-in failed', 'You can close this window and try again from the app.'))
      finish(new Error(`OAuth error: ${error}`))
    } else if (!value) {
      res.writeHead(400, { 'Content-Type': 'text/html' }).end(PAGE('Sign-in failed', 'No authorization code was received.'))
      finish(new Error('OAuth callback without code'))
    } else {
      res.writeHead(200, { 'Content-Type': 'text/html' }).end(PAGE('Signed in', 'You can close this window and go back to the app.'))
      finish(undefined, value)
    }
  })

  const timer = setTimeout(() => finish(new Error('sign-in timed out')), opts.timeoutMs)
  function finish(error?: Error, value?: string) {
    clearTimeout(timer)
    server.close()
    server.closeAllConnections()
    if (error) settle.reject(error)
    else settle.resolve(value as string)
  }

  const ready = new Promise<{ port: number }>((resolve, reject) => {
    server.once('error', reject)
    server.listen(opts.port, '127.0.0.1', () => resolve({ port: (server.address() as AddressInfo).port }))
  })

  return { ready, code, cancel: () => finish(new Error('sign-in cancelled')) }
}
