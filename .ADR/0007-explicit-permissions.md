# 0007. Permissions are explicit, derived from the prompt and the catalog

- Status: Accepted
- Date: 2026-11-17, revised 2026-11-20

## Context

The engineer wants to describe permissions in plain words: "you can read apps X and Y and database AAA, and at the end create a Jira ticket".
A pipeline run happens with nobody watching, so a tool that asks for approval would just hang. The CLI only enforces permission rules, not prompt text.
Listing raw tool names per pipeline also got long: the same MCP server can have two names on one machine (`datadog` and `claude.ai Datadog`), and every pipeline repeated the same read-only lists.

## Decision

- **Each pipeline has an `access` block**, filled in by Claude in the general chat from the prompt and the catalog, and shown in plain language on the review card before activation:
  - `repos`: catalog apps the investigation may read, passed as `--add-dir`.
  - `mcp`: MCP servers available to Lite that this pipeline uses. There is no default MCP server.
  - `profiles`: extra catalog profiles. Profiles with `default: true` always apply.
  - `tools`: one-off rules for this pipeline only.
- **`catalog.yaml` defines the building blocks.** `mcp_servers.<key>` lists every local name of a server (`names`) and optionally limits its `tools`; Lite expands them to `mcp__<name>__<tool>` with Claude Code's character rules. `profiles` hold non-MCP rules like `Bash(git log:*)`. Settings > MCP servers turns Claude Code servers on and off for Lite and edits the tool lists, writing the catalog through the same validated path as the editor.
- At run time everything becomes one `--allowedTools` list with `--permission-prompts none`. Anything else is denied on the spot, and Claude is told nobody can approve it.
- Denials show in the chat with an **Allow and resume** button that adds the rule to `access.tools` and resumes the session.
- An unknown repo, MCP server or profile stops the investigation before it starts, with a clear message.

## Alternatives considered

- **Prompt only.** The CLI does not enforce prompt text.
- **`bypassPermissions`.** Allows writes and destructive commands with no record of what was expected.
- **Whole servers by default (`mcp__<server>__*`).** Would allow writes, like creating monitors, in unattended runs.
- **An approval tool (`--permission-prompt-tool`).** Blocks waiting for a human who may not be there.

## Consequences

- A typical pipeline lists no raw tools: MCP keys and default profiles cover it.
- Changing a catalog entry changes every pipeline that uses it on the next investigation.
- `claude mcp list` is not a stable API and takes tens of seconds; it runs in the background. Lite recommends `--scope user` for new MCP servers so they show up in every repo folder.
