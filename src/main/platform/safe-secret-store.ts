import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { safeStorage } from 'electron'
import type { SecretStore } from '../sources/datadog/oauth'

/**
 * Secrets in one local file, each value encrypted with Electron safeStorage (macOS Keychain) (ADR 0003).
 * The file is written with mode 600.
 */
export class SafeSecretStore implements SecretStore {
  constructor(private readonly file: string) {}

  async get(key: string): Promise<string | undefined> {
    const value = this.read()[key]
    if (!value) return undefined
    const decrypted = await safeStorage.decryptStringAsync(Buffer.from(value, 'base64'))
    // The OS rotated the key: store the value again with the new one.
    if (decrypted.shouldReEncrypt) await this.set(key, decrypted.result)
    return decrypted.result
  }

  async set(key: string, value: string): Promise<void> {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('OS encryption is not available to store the Datadog sign-in')
    const encrypted = await safeStorage.encryptStringAsync(value)
    const all = this.read()
    all[key] = encrypted.toString('base64')
    this.write(all)
  }

  async delete(key: string): Promise<void> {
    const all = this.read()
    delete all[key]
    this.write(all)
  }

  private read(): Record<string, string> {
    if (!existsSync(this.file)) return {}
    return JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, string>
  }

  private write(all: Record<string, string>): void {
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(this.file, JSON.stringify(all, null, 2), { mode: 0o600 })
  }
}
