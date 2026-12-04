import { describe, expect, it } from 'vitest'
import { addAllowedTool, setPipelineName } from '../src/main/pipelines/edit'
import { parsePipelineYaml } from '../src/main/pipelines/schema'

const base = `version: 1
name: aaa-watch
# comments stay
source:
  type: datadog_mcp
  query: "service:aaa"
`

const tools = (yaml: string) => {
  const r = parsePipelineYaml(yaml)
  if (!r.ok) throw new Error(JSON.stringify(r.errors))
  return r.pipeline.access.tools
}

describe('addAllowedTool', () => {
  it('creates the access block when it is missing and keeps comments', () => {
    const out = addAllowedTool(base, 'mcp__sandbox-jira__get_issue')
    expect(tools(out)).toEqual(['mcp__sandbox-jira__get_issue'])
    expect(out).toContain('# comments stay')
  })

  it('appends to an existing list once', () => {
    const once = addAllowedTool(`${base}access:\n  repos: [aaa]\n  tools: ["mcp__datadog__*"]\n`, 'Write')
    expect(tools(once)).toEqual(['mcp__datadog__*', 'Write'])
    expect(tools(addAllowedTool(once, 'Write'))).toEqual(['mcp__datadog__*', 'Write'])
  })
})

describe('setPipelineName', () => {
  it('changes only the name and keeps comments', () => {
    const out = setPipelineName(base, 'bbb-watch')
    expect(out).toBe(base.replace('name: aaa-watch', 'name: bbb-watch'))
  })
})
