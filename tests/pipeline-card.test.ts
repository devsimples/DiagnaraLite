import { describe, expect, it } from 'vitest'
import { reviewedPipelineId } from '../src/renderer/src/components/chat/pipeline-card'

const ok = (id: string) => ({ toolUseId: 't', text: JSON.stringify({ id, name: 'aaa', status: 'draft' }), isError: false })

describe('reviewedPipelineId', () => {
  it('takes the pipeline id from a successful pipeline_create or pipeline_update', () => {
    expect(reviewedPipelineId('mcp__diagnara-lite__pipeline_create', ok('p1'))).toBe('p1')
    expect(reviewedPipelineId('mcp__diagnara-lite__pipeline_update', ok('p2'))).toBe('p2')
  })

  it('shows no card for other tools, failed calls, calls still running or results that are not JSON', () => {
    expect(reviewedPipelineId('mcp__diagnara-lite__pipeline_dry_run', ok('p1'))).toBeUndefined()
    expect(reviewedPipelineId('mcp__diagnara-lite__pipeline_create', { ...ok('p1'), isError: true })).toBeUndefined()
    expect(reviewedPipelineId('mcp__diagnara-lite__pipeline_create', undefined)).toBeUndefined()
    expect(reviewedPipelineId('mcp__diagnara-lite__pipeline_create', { text: 'oops', isError: false })).toBeUndefined()
  })
})
