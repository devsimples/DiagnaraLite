import { dropLineNumbers, type FrameRules } from './types'

/** Any other runtime: only line numbers are dropped until it gets rules of its own. */
export const genericRules: FrameRules = {
  runtime: 'generic',
  matches: () => true,
  normalize: dropLineNumbers,
  isFramework: () => false,
  isGenerated: () => false
}
