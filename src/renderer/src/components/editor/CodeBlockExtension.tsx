import { useState } from 'react'
import CodeBlock from '@tiptap/extension-code-block'
import { NodeViewWrapper, NodeViewContent, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { CopyOutlined, CheckOutlined } from '@ant-design/icons'

const LANGUAGES = [
  { value: '', label: '自动' },
  { value: 'bash', label: 'Bash / Shell' },
  { value: 'c', label: 'C / C++' },
  { value: 'python', label: 'Python' },
  { value: 'javascript', label: 'JS / TS' },
  { value: 'json', label: 'JSON' },
  { value: 'sql', label: 'SQL' },
  { value: 'yaml', label: 'YAML' },
  { value: 'text', label: '纯文本' },
]

function buildCommentDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = []

  doc.descendants((node, pos) => {
    if (node.type.name !== 'codeBlock') return

    const lang = (node.attrs.language || '').toLowerCase()
    if (lang === 'text' || lang === 'json') return

    const text = node.textContent
    if (!text) return

    const contentStart = pos + 1
    let offset = 0
    const lines = text.split('\n')

    for (const line of lines) {
      // Match shell/python/yaml `# ...` comments (at line start or preceded by whitespace)
      const hashComment = line.match(/(^|\s)(#.*)$/)
      // Match C/C++/JS `// ...` comments (excluding URLs like http:// or https://)
      const slashComment = line.match(/(^|\s)(\/\/.*)$/)

      let matchStart = -1
      if (hashComment && hashComment.index !== undefined) {
        const leadingSpaceLen = hashComment[1].length
        matchStart = hashComment.index + leadingSpaceLen
      }
      if (slashComment && slashComment.index !== undefined) {
        const leadingSpaceLen = slashComment[1].length
        const slashIdx = slashComment.index + leadingSpaceLen
        if (matchStart === -1 || slashIdx < matchStart) {
          matchStart = slashIdx
        }
      }

      if (matchStart !== -1) {
        const from = contentStart + offset + matchStart
        const to = contentStart + offset + line.length
        if (to > from) {
          decorations.push(Decoration.inline(from, to, { class: 'code-comment' }))
        }
      }

      offset += line.length + 1
    }
  })

  return DecorationSet.create(doc, decorations)
}

function CodeBlockNodeView({ node, updateAttributes }: NodeViewProps) {
  const [copied, setCopied] = useState(false)
  const language = node.attrs.language || ''

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(node.textContent)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // Fallback copy via temporary textarea
      const textarea = document.createElement('textarea')
      textarea.value = node.textContent
      textarea.style.position = 'fixed'
      textarea.style.opacity = '0'
      document.body.appendChild(textarea)
      textarea.select()
      document.execCommand('copy')
      document.body.removeChild(textarea)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    }
  }

  return (
    <NodeViewWrapper className="noteworks-code-block" spellCheck={false}>
      <div className="noteworks-code-block-toolbar" contentEditable={false}>
        <select
          className="noteworks-code-lang"
          value={language}
          onChange={(event) => updateAttributes({ language: event.target.value || null })}
          title="选择代码语言"
        >
          {LANGUAGES.map((item) => (
            <option key={item.value || 'auto'} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={`noteworks-code-copy${copied ? ' copied' : ''}`}
          onClick={handleCopy}
          title="复制代码"
        >
          {copied ? <CheckOutlined /> : <CopyOutlined />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre spellCheck={false}>
        <NodeViewContent as="code" spellCheck={false} />
      </pre>
    </NodeViewWrapper>
  )
}

const codeHighlightKey = new PluginKey('noteworksCodeHighlight')

export const CustomCodeBlock = CodeBlock.extend({
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockNodeView)
  },

  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      Tab: () => {
        if (!this.editor.isActive('codeBlock')) return false
        return this.editor.commands.insertContent('  ')
      },
    }
  },

  addProseMirrorPlugins() {
    const parentPlugins = this.parent?.() ?? []
    const highlightPlugin = new Plugin({
      key: codeHighlightKey,
      state: {
        init: (_config, state) => buildCommentDecorations(state.doc),
        apply: (tr, oldSet) => (tr.docChanged ? buildCommentDecorations(tr.doc) : oldSet),
      },
      props: {
        decorations(state) {
          return codeHighlightKey.getState(state)
        },
      },
    })
    return [...parentPlugins, highlightPlugin]
  },
})
