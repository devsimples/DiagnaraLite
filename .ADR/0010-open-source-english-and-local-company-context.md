# 0010. Open source, in English, with company context kept local

- Status: Accepted
- Date: 2026-11-17, revised 2026-11-30

## Context

Diagnara Lite started as a private tool, used in production on a real company's services, so the working copy has company-specific context next to the generic code.
It is now published as open source under the Apache License 2.0.

## Decision

- **Language.** Everything committed is in English: interface, notifications, errors, instructions sent to Claude, MCP tool metadata, code and documentation. Claude still answers in whatever language the engineer writes.
- **Theme.** Light, with the diagnara.com palette. Tokens live in `src/renderer/src/styles.css`:

| Token | Color | Use |
| --- | --- | --- |
| `accent` | `#8143ec` | Primary buttons, links, focus |
| `accent-600` | `#762cdd` | Primary button hover |
| `accent-bright` | `#9868ff` | Activity indicators |
| `accent-soft` | `#f0ecff` | Selected items and highlights |
| `accent-line` | `#dbd4fa` | Borders of highlighted elements |
| `paper` | `#f8fafc` | Window background |
| `surface` | `#f4f6f9` | Side panels |
| `white` | `#fcfdfe` | Cards and fields |
| `border` | `#dfe2e7` | Borders |
| `ink` | `#121721` | Main text |
| `muted` | `#6c717b` | Secondary text |
| `ok` | `#15ad6e` | Success |
| `warn` | `#de9d16` | Attention, waiting for the engineer |
| `crit` | `#e24947` | Failure |

- **Company context stays local.** Everything about a specific company lives in two git-ignored files, edited on the **Company context** screen: `CONTEXT.md` (applications, services, queries, known noise, tools, local rules) and `catalog.yaml` (repository paths, log sources, MCP servers, profiles). `CONTEXT.example.md` and `catalog.example.yaml` are the committed templates.
- **Generic fixtures.** Tests and examples use made-up names (`orders-api`, `com.example.shop`, `Acme`), never real company names, log samples, IDs or paths.
- **Outbound content.** The session prompt asks for tickets and messages written plainly, as the engineer would, without tool signatures. Stricter company rules, like never mentioning the tool, go in the engineer's own `CONTEXT.md`.

## Alternatives considered

- **Publish the working copy as is.** Would leak company names, service names and log samples.
- **A private fork with the company context.** Two trees to keep in sync; the git-ignored files already separate them.

## Consequences

- Before every commit, check that no company data entered code, tests or docs.
- Contributors get the same behavior out of the box; company rules are opt-in through `CONTEXT.md`.
- System fonts are used; the diagnara.com fonts are not bundled.
