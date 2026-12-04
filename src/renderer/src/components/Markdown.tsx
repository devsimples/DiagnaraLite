import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

// Raw HTML in the text (a log line with <b> or <script>) stays as text: there is no rehype-raw on purpose.
const PLUGINS = [remarkGfm]

// Links open in a new window, which setWindowOpenHandler in the main process hands to the system browser.
// A plain link would navigate the app window away from Lite.
const COMPONENTS: Components = {
  a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />
}

// Element styles for Claude's Markdown, in the app's light theme. Tailwind has no typography plugin here.
const STYLES = [
  'break-words leading-relaxed',
  '[&>*:first-child]:mt-0 [&>*:last-child]:mb-0',
  '[&_p]:my-2',
  '[&_h1]:mt-4 [&_h1]:mb-2 [&_h1]:text-base [&_h1]:font-semibold',
  '[&_h2]:mt-4 [&_h2]:mb-2 [&_h2]:text-[15px] [&_h2]:font-semibold',
  '[&_h3]:mt-3 [&_h3]:mb-1.5 [&_h3]:font-semibold',
  '[&_h4]:mt-3 [&_h4]:mb-1 [&_h4]:font-semibold',
  '[&_strong]:font-semibold [&_strong]:text-ink',
  '[&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5',
  '[&_li]:my-0.5 [&_li>p]:my-0 [&_li_ul]:my-0.5 [&_li_ol]:my-0.5 [&_li::marker]:text-faint',
  '[&_a]:text-accent-600 [&_a]:underline [&_a]:decoration-accent-line [&_a]:underline-offset-2 [&_a:hover]:decoration-accent',
  '[&_code]:rounded [&_code]:bg-surface-2 [&_code]:px-1 [&_code]:py-px [&_code]:font-mono [&_code]:text-[0.88em]',
  '[&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:border [&_pre]:border-line [&_pre]:bg-surface [&_pre]:px-3 [&_pre]:py-2',
  '[&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_pre_code]:text-xs',
  '[&_blockquote]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:border-accent-line [&_blockquote]:pl-3 [&_blockquote]:text-ink-soft',
  '[&_hr]:my-3 [&_hr]:border-line',
  '[&_table]:my-2 [&_table]:block [&_table]:w-fit [&_table]:max-w-full [&_table]:overflow-x-auto [&_table]:border-collapse [&_table]:text-[0.93em]',
  '[&_th]:border [&_th]:border-line [&_th]:bg-surface [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:font-semibold',
  '[&_td]:border [&_td]:border-line [&_td]:px-2 [&_td]:py-1 [&_td]:align-top',
  '[&_input[type=checkbox]]:mr-1.5 [&_input[type=checkbox]]:accent-accent',
  '[&_del]:text-muted'
].join(' ')

/** Renders Markdown written by Claude: chat replies, verdicts and review reports. */
export function Markdown({ text, className = '' }: { text: string; className?: string }) {
  return (
    <div className={`${STYLES} ${className}`}>
      <ReactMarkdown remarkPlugins={PLUGINS} components={COMPONENTS}>
        {text}
      </ReactMarkdown>
    </div>
  )
}
