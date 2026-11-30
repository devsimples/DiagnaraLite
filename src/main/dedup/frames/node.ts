import { dropLineNumbers, type FrameRules } from './types'

/** A JavaScript or TypeScript file position, a Node internal, or an async/anonymous V8 frame. */
const NODE_FRAME = /\.(?:[cm]?js|[cm]?ts|tsx|jsx)(?::\d+){1,2}\)?\s*$|\bnode:|\binternal\/|^at\s+async\s|\(index \d+\)\s*$|\(<anonymous>\)\s*$|\(native\)\s*$/

/** Everything before the first build or source folder depends on where the app was deployed. */
const DEPLOY_PATH = /(?:file:\/\/)?(?:[A-Za-z]:)?(?:[\\/][^\s()]*?)?[\\/]((?:src|dist|build|lib|out)[\\/][^\s()]*)/
/** Bundler content hashes in file names: main.3f9a1c2b.js (webpack), index-DjXCkPQh.js (Vite). */
const BUILD_HASH_CANDIDATE = /[.-]([A-Za-z0-9_]{8,})(?=\.[cm]?js\b)/g
/** A digit, or a case mix no real name has (3+ capitals), so order-handlers.js and Page-UserList.js stay. */
const looksLikeHash = (s: string) => /\d/.test(s) || ((s.match(/[A-Z]/g)?.length ?? 0) >= 3 && /[a-z]/.test(s))

const FRAMEWORK_FRAME = /[\\/]node_modules[\\/]|\bnode:|\binternal\/|\((?:<anonymous>|native)\)\s*$|\(index \d+\)\s*$/

/** Node.js, including bundled front-end code. */
export const nodeRules: FrameRules = {
  runtime: 'node',
  matches: (frame) => NODE_FRAME.test(frame.trim()),
  normalize: (frame) =>
    dropLineNumbers(frame)
      .replace(/^at\s+async\s+/, 'at ')
      .replace(BUILD_HASH_CANDIDATE, (match, name: string) => (looksLikeHash(name) ? '' : match))
      .replace(DEPLOY_PATH, '$1'),
  isFramework: (frame) => FRAMEWORK_FRAME.test(frame),
  // Node has no run-time generated classes worth skipping; bundler runtime frames come from node_modules.
  isGenerated: () => false
}
