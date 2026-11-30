import { describe, expect, it } from 'vitest'
import { profileViews } from '../src/main/access/profiles'

describe('profileViews', () => {
  it('lists each profile with the server names its tools are allowed under', () => {
    const views = profileViews({
      apps: {},
      logSources: {},
      databases: {},
      ticketing: {},
      mcpServers: { datadog: { names: ['datadog', 'claude.ai Datadog'] } },
      profiles: {
        'datadog-read': { server: 'datadog', tools: ['search_datadog_logs'], skills: [], default: true },
        'git-history': { tools: ['Bash(git log:*)'], skills: [], default: true }
      }
    })
    expect(views).toEqual([
      { name: 'datadog-read', server: 'datadog', serverNames: ['datadog', 'claude.ai Datadog'], tools: ['search_datadog_logs'], skills: [], default: true },
      { name: 'git-history', serverNames: [], tools: ['Bash(git log:*)'], skills: [], default: true }
    ])
  })
})
