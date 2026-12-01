import { useEffect, useState } from 'react'
import { Check, Copy, Loader2, Minus, RefreshCw } from 'lucide-react'
import {
  AI_PROVIDER_LABELS,
  PROVIDER_CAPABILITIES,
  type AiProviderId,
  type CapabilitySupport,
  type ProviderState,
  type ProviderStatus,
  type ProviderSwitchPreview
} from '@shared/ai-provider'
import type { SystemStatus } from '@shared/system'

const STATE_LABEL: Record<ProviderState, string> = {
  checking: 'Checking',
  ready: 'Ready',
  not_installed: 'Not installed',
  too_old: 'Too old',
  not_supported: 'Not supported yet',
  error: 'Error'
}

const STATE_TONE: Record<ProviderState, string> = {
  checking: 'border-line bg-surface text-muted',
  ready: 'border-ok/40 bg-ok/10 text-[#0f7d50]',
  not_installed: 'border-line bg-surface text-ink-soft',
  too_old: 'border-warn/40 bg-warn/10 text-[#9a6a06]',
  not_supported: 'border-line bg-surface text-ink-soft',
  error: 'border-crit/40 bg-crit/10 text-[#b3302e]'
}

const SMALL_BUTTON = 'inline-flex shrink-0 items-center gap-1.5 rounded-md border border-line bg-card px-2.5 py-1 text-xs font-medium text-ink-soft shadow-card hover:bg-surface disabled:opacity-40'

const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))

function StateChip({ state }: { state: ProviderState }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${STATE_TONE[state]}`}>
      {state === 'checking' && <Loader2 className="size-3 animate-spin" />}
      {STATE_LABEL[state]}
    </span>
  )
}

/** One command the engineer runs in a terminal, such as the installer. Lite never runs these itself. */
function CommandLine({ label, command }: { label: string; command: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="flex items-center gap-2 text-sm">
      <span className="w-16 shrink-0 text-muted">{label}</span>
      <code className="min-w-0 flex-1 truncate rounded bg-surface px-2 py-1 font-mono text-xs text-ink">{command}</code>
      <button
        className={SMALL_BUTTON}
        onClick={() => {
          void navigator.clipboard.writeText(command).then(() => {
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          })
        }}
      >
        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  )
}

function ProviderCard({ provider, active }: { provider: ProviderStatus; active: boolean }) {
  const [command, setCommand] = useState(provider.command)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => setCommand(provider.command), [provider.command])

  const act = async (work: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await work()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const saveCommand = () => {
    if (command.trim() === provider.command) return
    void act(() => window.lite.ai.setCommand(provider.id, command))
  }

  return (
    <section aria-label={provider.label} className={`rounded-lg border bg-card p-4 shadow-card ${active ? 'border-accent-line' : 'border-line'}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="font-semibold text-ink">{provider.label}</h3>
            {active && <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-700">In use</span>}
          </div>
          <div className="mt-0.5 text-sm text-muted">{provider.detail}</div>
          {provider.path && <div className="mt-1 truncate font-mono text-[11px] text-faint">{provider.path}</div>}
          {provider.defaultModel && <div className="mt-1 text-xs text-muted">Default model: {provider.defaultModel}</div>}
        </div>
        <StateChip state={provider.state} />
      </div>

      <div className="mt-3 space-y-2">
        {provider.state === 'not_installed' && <CommandLine label="Install" command={provider.installCommand} />}
        {provider.loginCommand && provider.state !== 'not_installed' && <CommandLine label="Sign in" command={provider.loginCommand} />}
        {provider.state === 'too_old' && <div className="text-sm text-muted">Update it to {provider.minimumVersion} or newer, then check again.</div>}
        <div className="flex items-center gap-2 text-sm">
          <label htmlFor={`command-${provider.id}`} className="w-16 shrink-0 text-muted">
            Command
          </label>
          <input
            id={`command-${provider.id}`}
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            onBlur={saveCommand}
            onKeyDown={(e) => {
              if (e.key === 'Enter') saveCommand()
            }}
            spellCheck={false}
            className="min-w-0 flex-1 rounded-md border border-line bg-card px-2 py-1 font-mono text-xs outline-none focus:border-accent-line focus:ring-2 focus:ring-accent-line"
          />
          <button className={SMALL_BUTTON} disabled={busy} onClick={() => void act(() => window.lite.ai.check(provider.id))}>
            <RefreshCw className={`size-3.5 ${busy ? 'animate-spin' : ''}`} /> Check again
          </button>
        </div>
        <div className="pl-[4.5rem] text-[11px] text-faint">A program name on PATH or an absolute path, without arguments.</div>
        {error && <div className="text-sm text-crit">{error}</div>}
      </div>
    </section>
  )
}

const SUPPORT_MARK: Record<CapabilitySupport, React.ReactNode> = {
  yes: <Check className="mx-auto size-4 text-ok" aria-label="Yes" />,
  limited: <span className="text-xs text-[#9a6a06]">Limited</span>,
  no: <Minus className="mx-auto size-4 text-faint" aria-label="No" />
}

function CapabilityTable({ providers }: { providers: ProviderStatus[] }) {
  return (
    <div>
      <h2 className="mb-2 text-sm font-medium text-muted">What works with each provider</h2>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-muted">
            <th className="py-1.5 font-medium" />
            {providers.map((p) => (
              <th key={p.id} className="w-40 py-1.5 text-center font-medium">
                {p.label}
                {p.state === 'not_supported' && <div className="font-normal text-faint">planned</div>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="[&_td]:border-t [&_td]:border-line [&_td]:py-1.5">
          {PROVIDER_CAPABILITIES.map((c) => (
            <tr key={c.key}>
              <td>{c.label}</td>
              {providers.map((p) => (
                <td key={p.id} className="text-center" title={c.note?.[p.id]}>
                  {SUPPORT_MARK[c.support[p.id]]}
                  {c.note?.[p.id] && <div className="text-[11px] text-faint">{c.note[p.id]}</div>}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Confirms a switch, with what it changes. With a turn running it can only be cancelled. */
function SwitchDialog({ preview, onCancel, onDone }: { preview: ProviderSwitchPreview; onCancel: () => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const label = AI_PROVIDER_LABELS[preview.provider]
  const blocked = preview.running.length > 0
  const confirm = async () => {
    setBusy(true)
    setError(null)
    try {
      await window.lite.ai.switch(preview.provider)
      onDone()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div role="dialog" aria-modal="true" aria-label={`Switch to ${label}`} className="fixed inset-0 z-50 flex items-center justify-center bg-ink/30 p-6">
      <div className="w-full max-w-lg space-y-3 rounded-xl border border-line bg-card p-5 shadow-card">
        <h2 className="text-lg font-semibold">Switch to {label}?</h2>
        {blocked ? (
          <div className="text-sm text-ink-soft">
            Stop the runs in progress before switching:
            <ul className="mt-1 list-disc pl-5">
              {preview.running.map((name) => (
                <li key={name}>{name}</li>
              ))}
            </ul>
          </div>
        ) : (
          <>
            <p className="text-sm text-ink-soft">
              Lite will use {label} for every chat and investigation. Runs started with another provider can be read, not continued, until you switch back.
            </p>
            {preview.queued > 0 && (
              <p className="text-sm text-ink-soft">
                {preview.queued === 1 ? '1 queued investigation' : `${preview.queued} queued investigations`} will start with {label}.
              </p>
            )}
            {preview.notReady && (
              <p className="rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-sm text-[#9a6a06]">
                {/* The dialog is already in Settings, so the pointer back to it is dropped. */}
                {preview.notReady.replace(/ See Settings, AI provider\.$/, '')} Nothing starts until it is ready.
              </p>
            )}
            {preview.warnings.length > 0 && (
              <div className="text-sm text-ink-soft">
                Active pipelines with options {label} ignores:
                <ul className="mt-1 list-disc pl-5 font-mono text-xs">
                  {preview.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
        {error && <div className="text-sm text-crit">{error}</div>}
        <div className="flex justify-end gap-2 pt-1">
          <button onClick={onCancel} disabled={busy} className="rounded-md border border-line bg-card px-3 py-1.5 text-sm text-ink-soft hover:bg-surface">
            Cancel
          </button>
          {!blocked && (
            <button onClick={() => void confirm()} disabled={busy} className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white shadow-card hover:bg-accent-600 disabled:opacity-60">
              {busy ? 'Switching…' : 'Switch'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

/** Settings > AI provider (story 003): which tool Lite runs chats and investigations with. One at a time. */
export function AiProviderSection({ status }: { status: SystemStatus }) {
  const [preview, setPreview] = useState<ProviderSwitchPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const active = status.ai.provider

  const choose = async (id: AiProviderId) => {
    if (id === active) return
    setError(null)
    try {
      setPreview(await window.lite.ai.switchPreview(id))
    } catch (e) {
      setError(errorText(e))
    }
  }

  return (
    <div className="max-w-3xl space-y-6">
      <p className="text-sm text-muted">
        Lite uses one AI provider for every chat and investigation. Runs started with the other provider can be read, not continued. Pipelines read logs without AI, so they keep running whichever you choose.
      </p>

      <fieldset>
        <legend className="mb-2 text-sm font-medium text-muted">Provider</legend>
        <div className="space-y-1.5">
          {status.providers.map((p) => {
            const disabled = !p.selectable && p.id !== active
            return (
              <label
                key={p.id}
                title={disabled ? p.detail : undefined}
                className={`flex items-center gap-3 rounded-md px-2 py-1.5 ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:bg-surface'}`}
              >
                <input type="radio" name="ai-provider" checked={p.id === active} disabled={disabled} onChange={() => void choose(p.id)} className="size-4 accent-accent" />
                <span className="font-medium text-ink">{p.label}</span>
                <StateChip state={p.state} />
              </label>
            )
          })}
        </div>
        {error && <div className="mt-2 text-sm text-crit">{error}</div>}
      </fieldset>

      <div className="space-y-3">
        {status.providers.map((p) => (
          <ProviderCard key={p.id} provider={p} active={p.id === active} />
        ))}
      </div>

      <CapabilityTable providers={status.providers} />

      {preview && <SwitchDialog preview={preview} onCancel={() => setPreview(null)} onDone={() => setPreview(null)} />}
    </div>
  )
}
