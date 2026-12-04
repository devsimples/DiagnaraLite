import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { paths } from '../src/main/config'

const appRoot = resolve(__dirname, '..')
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

describe('app icon', () => {
  it('points at a PNG shipped in resources/', () => {
    const icon = paths({ resourcesDir: appRoot, workspaceDir: appRoot }).icon
    expect(icon).toBe(resolve(appRoot, 'resources/icon.png'))
    expect(existsSync(icon)).toBe(true)
    expect(readFileSync(icon).subarray(0, 8)).toEqual(PNG_SIGNATURE)
  })
})
