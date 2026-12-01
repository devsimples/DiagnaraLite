import { HighlightStyle } from '@codemirror/language'
import { EditorView } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'

/** Light editor theme with the diagnara.com lilac (ADR 0010). Colors match the tokens in styles.css. */
export const liteTheme = EditorView.theme(
  {
    '&': { backgroundColor: '#ffffff', color: '#121721', fontSize: '12.5px' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', lineHeight: '1.65' },
    '.cm-content': { padding: '10px 0', caretColor: '#8143ec' },
    '.cm-line': { padding: '0 14px 0 6px' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#8143ec', borderLeftWidth: '2px' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: '#dbd4fa' },
    '.cm-activeLine': { backgroundColor: '#f7f4ff' },
    '.cm-gutters': { backgroundColor: '#f4f6f9', color: '#9599a1', borderRight: '1px solid #dfe2e7' },
    '.cm-activeLineGutter': { backgroundColor: '#f0ecff', color: '#691aca' },
    '.cm-lineNumbers .cm-gutterElement': { padding: '0 6px 0 10px', minWidth: '28px' },
    '.cm-foldGutter .cm-gutterElement': { color: '#9599a1', cursor: 'pointer' },
    '.cm-foldPlaceholder': { backgroundColor: '#f0ecff', border: '1px solid #dbd4fa', color: '#691aca', padding: '0 4px' },
    '&.cm-focused .cm-matchingBracket': { backgroundColor: '#f0ecff', outline: '1px solid #9868ff' },
    '.cm-selectionMatch': { backgroundColor: '#eef0f4' },
    '.cm-searchMatch': { backgroundColor: '#fdeac0', outline: '1px solid #de9d16' },
    '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: '#f6cf7a' },
    '.cm-panels': { backgroundColor: '#f4f6f9', color: '#414650' },
    '.cm-panels.cm-panels-top': { borderBottom: '1px solid #dfe2e7' },
    '.cm-panels.cm-panels-bottom': { borderTop: '1px solid #dfe2e7' },
    '.cm-textfield': { border: '1px solid #d0d3d9', borderRadius: '4px', backgroundColor: '#ffffff', padding: '2px 6px' },
    '.cm-button': { backgroundImage: 'none', backgroundColor: '#fcfdfe', border: '1px solid #d0d3d9', borderRadius: '4px' },
    '.cm-lintRange-error': { backgroundImage: 'none', textDecoration: 'underline wavy #e24947', textUnderlineOffset: '3px' },
    '.cm-lint-marker': { width: '0.9em', height: '0.9em' },
    '.cm-tooltip': { backgroundColor: '#fcfdfe', border: '1px solid #dfe2e7', borderRadius: '6px', boxShadow: '0 4px 12px #11161f1a' },
    '.cm-diagnostic-error': { borderLeft: '3px solid #e24947', color: '#b3302e' },
  },
  { dark: false }
)

/** Token colors: keys in lilac, strings in green, numbers and booleans in amber, comments faint. */
export const liteHighlight = HighlightStyle.define([
  // YAML
  { tag: t.definition(t.propertyName), color: '#691aca', fontWeight: '600' },
  { tag: t.string, color: '#0d7a4d' },
  { tag: t.special(t.string), color: '#9a6a06' },
  { tag: [t.number, t.bool, t.null, t.atom], color: '#b35c00' },
  { tag: [t.labelName, t.typeName], color: '#1f6fbf' },
  { tag: [t.separator, t.punctuation, t.squareBracket, t.brace], color: '#6c717b' },
  { tag: [t.meta, t.keyword], color: '#762cdd' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: '#9599a1', fontStyle: 'italic' },
  // Markdown
  { tag: t.heading1, color: '#691aca', fontWeight: '700', fontSize: '1.25em' },
  { tag: t.heading2, color: '#691aca', fontWeight: '700', fontSize: '1.12em' },
  { tag: [t.heading3, t.heading4, t.heading5, t.heading6], color: '#762cdd', fontWeight: '700' },
  { tag: t.strong, fontWeight: '700', color: '#121721' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.link, color: '#1f6fbf' },
  { tag: t.url, color: '#1f6fbf', textDecoration: 'underline' },
  { tag: t.monospace, color: '#b3302e', backgroundColor: '#f4f6f9', borderRadius: '3px' },
  { tag: t.quote, color: '#6c717b', fontStyle: 'italic' },
  { tag: t.processingInstruction, color: '#9868ff' },
  { tag: t.contentSeparator, color: '#9599a1' }
])
