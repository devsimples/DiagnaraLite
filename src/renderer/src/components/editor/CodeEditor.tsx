import { useEffect, useRef } from 'react'
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { yaml } from '@codemirror/lang-yaml'
import { LanguageDescription, bracketMatching, foldGutter, foldKeymap, indentOnInput, syntaxHighlighting } from '@codemirror/language'
import { type Diagnostic, lintGutter, lintKeymap, setDiagnostics } from '@codemirror/lint'
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search'
import { EditorState, type Extension } from '@codemirror/state'
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers
} from '@codemirror/view'
import { liteHighlight, liteTheme } from './theme'

export type EditorLanguage = 'yaml' | 'markdown'

export interface EditorProblem {
  from: number
  to: number
  message: string
}

/** The view, for the smoke tests: CodeMirror is not a textarea, so they read and write the text through it. */
export type EditorHost = HTMLElement & { liteView?: EditorView }

const languages: Record<EditorLanguage, () => Extension> = {
  yaml: () => yaml(),
  // Fenced ```yaml blocks in CONTEXT.md get YAML colors too.
  markdown: () => [markdown({ codeLanguages: [LanguageDescription.of({ name: 'yaml', alias: ['yml'], support: yaml() })] }), EditorView.lineWrapping]
}

/**
 * Code editor for the YAML and Markdown files the engineer edits in the app, with colors, line numbers,
 * folding, search (⌘F) and the validation problems marked on their lines.
 * `fill` makes it take the height of its parent; otherwise it grows with the text.
 */
export function CodeEditor(props: {
  value: string
  onChange: (value: string) => void
  language: EditorLanguage
  label: string
  problems?: EditorProblem[]
  fill?: boolean
}) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const onChange = useRef(props.onChange)
  onChange.current = props.onChange

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: props.value,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          foldGutter(),
          lintGutter(),
          highlightSpecialChars(),
          history(),
          drawSelection(),
          indentOnInput(),
          bracketMatching(),
          closeBrackets(),
          highlightActiveLine(),
          highlightSelectionMatches(),
          keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...lintKeymap, indentWithTab]),
          EditorState.tabSize.of(2),
          syntaxHighlighting(liteHighlight),
          liteTheme,
          languages[props.language](),
          EditorView.contentAttributes.of({ 'aria-label': props.label, spellcheck: 'false' }),
          EditorView.updateListener.of((u) => u.docChanged && onChange.current(u.state.doc.toString()))
        ]
      })
    })
    ;(host.current as EditorHost).liteView = v
    view.current = v
    return () => {
      v.destroy()
      view.current = null
    }
    // The language and label of an editor never change; the text is synced below.
  }, [])

  // Text replaced from outside, like Discard or Reload.
  useEffect(() => {
    const v = view.current
    if (v && v.state.doc.toString() !== props.value) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: props.value } })
  }, [props.value])

  useEffect(() => {
    const v = view.current
    if (!v) return
    const end = v.state.doc.length
    // Problems come from a validation of a slightly older text, so ranges are kept inside the current one.
    const diagnostics: Diagnostic[] = (props.problems ?? []).map((p) => {
      const from = Math.min(p.from, end)
      return { from, to: Math.max(from, Math.min(p.to, end)), severity: 'error', message: p.message }
    })
    v.dispatch(setDiagnostics(v.state, diagnostics))
  }, [props.problems])

  return (
    <div
      ref={host}
      className={props.fill ? 'min-h-0 flex-1 overflow-hidden [&_.cm-editor]:h-full' : '[&_.cm-content]:min-h-[22rem] [&_.cm-gutter]:min-h-[22rem]'}
    />
  )
}
