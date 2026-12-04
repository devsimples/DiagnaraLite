import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Markdown } from '../src/renderer/src/components/Markdown'

const html = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }))

describe('Markdown', () => {
  it('renders bold, inline code and lists instead of the raw marks', () => {
    const out = html('**Result:** 47 logs, status `not_a_bug`.\n\n- first\n- second')
    expect(out).toMatch(/<strong[^>]*>Result:<\/strong>/)
    expect(out).toMatch(/<code[^>]*>not_a_bug<\/code>/)
    expect(out).toMatch(/<ul[^>]*>[\s\S]*<li[^>]*>first<\/li>[\s\S]*<li[^>]*>second<\/li>/)
    expect(out).not.toContain('**')
    expect(out).not.toContain('`')
  })

  it('renders GitHub tables', () => {
    const out = html('| error | count |\n| --- | --- |\n| AccessDenied | 4 |')
    expect(out).toMatch(/<td[^>]*>AccessDenied<\/td>/)
  })

  it('opens links in a new window, which the main process hands to the system browser', () => {
    const out = html('[Datadog](https://app.datadoghq.com/logs)')
    expect(out).toMatch(/<a [^>]*href="https:\/\/app.datadoghq.com\/logs"[^>]*>Datadog<\/a>/)
    expect(out).toMatch(/<a [^>]*target="_blank"/)
    expect(out).toMatch(/<a [^>]*rel="noreferrer"/)
  })

  it('shows raw HTML quoted from logs as text, never as markup', () => {
    const out = html('error near <script>alert(1)</script> in <b>body</b>')
    expect(out).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(out).toContain('&lt;b&gt;body&lt;/b&gt;')
    expect(out).not.toContain('<script')
    expect(out).not.toContain('<b>')
  })
})
