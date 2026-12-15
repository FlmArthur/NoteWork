import { app, BrowserWindow } from 'electron'
import fs from 'fs'
import path from 'path'
import {
  AlignmentType,
  BorderStyle,
  Document as DocxDocument,
  ExternalHyperlink,
  HeadingLevel,
  ImageRun,
  Packer,
  Paragraph,
  ParagraphChild,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  UnderlineType,
  WidthType,
} from 'docx'

export type DocumentExportFormat = 'docx' | 'pdf' | 'md' | 'html' | 'txt'

export interface TiptapMark {
  type: string
  attrs?: Record<string, any>
}

export interface TiptapNode {
  type: string
  attrs?: Record<string, any>
  marks?: TiptapMark[]
  text?: string
  content?: TiptapNode[]
}

export function sanitizeFileName(name: string): string {
  const cleaned = (name || '')
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '')
  return cleaned || '未命名文档'
}

export function parseTiptapDoc(content: string | null | undefined, plainText = ''): TiptapNode {
  if (content) {
    try {
      const parsed = JSON.parse(content) as TiptapNode
      if (parsed && parsed.type === 'doc') {
        return parsed
      }
    } catch {
      // Fallback to plainText below
    }
  }

  const lines = (plainText || '').split(/\r?\n/)
  return {
    type: 'doc',
    content: lines.map((line) => ({
      type: 'paragraph',
      content: line ? [{ type: 'text', text: line }] : [],
    })),
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}

function sanitizeUrl(url: string, allowDataImage = false): string {
  const trimmed = (url || '').trim()
  if (!trimmed) return ''
  if (/^(https?:|mailto:|file:)/i.test(trimmed)) return trimmed
  if (allowDataImage && /^data:image\/(png|jpe?g|gif|webp|bmp|svg\+xml);base64,/i.test(trimmed)) {
    return trimmed
  }
  return ''
}

function normalizeHexColor(color?: string): string | undefined {
  if (!color || typeof color !== 'string') return undefined
  const trimmed = color.trim()
  const hexMatch = trimmed.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (hexMatch) {
    const raw = hexMatch[1]
    if (raw.length === 3) {
      return raw.split('').map((c) => c + c).join('').toUpperCase()
    }
    return raw.toUpperCase()
  }
  const rgbMatch = trimmed.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i)
  if (rgbMatch) {
    const toHex = (n: string) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0')
    return `${toHex(rgbMatch[1])}${toHex(rgbMatch[2])}${toHex(rgbMatch[3])}`.toUpperCase()
  }
  return undefined
}

function parseFontSizeHalfPoints(fontSize?: string): number | undefined {
  if (!fontSize || typeof fontSize !== 'string') return undefined
  const pxMatch = fontSize.trim().match(/^(\d+(?:\.\d+)?)px$/i)
  if (pxMatch) {
    const pt = Number(pxMatch[1]) * 0.75
    return Math.round(pt * 2)
  }
  const ptMatch = fontSize.trim().match(/^(\d+(?:\.\d+)?)pt$/i)
  if (ptMatch) {
    return Math.round(Number(ptMatch[1]) * 2)
  }
  return undefined
}

function getAlignmentStyle(attrs?: Record<string, any>): string {
  const align = attrs?.textAlign
  if (align === 'center' || align === 'right' || align === 'justify') {
    return ` style="text-align:${align};"`
  }
  return ''
}

function renderMarksHtml(text: string, marks?: TiptapMark[]): string {
  let html = escapeHtml(text)
  if (!marks || marks.length === 0) return html

  for (const mark of marks) {
    switch (mark.type) {
      case 'bold':
        html = `<strong>${html}</strong>`
        break
      case 'italic':
        html = `<em>${html}</em>`
        break
      case 'underline':
        html = `<u>${html}</u>`
        break
      case 'strike':
        html = `<s>${html}</s>`
        break
      case 'code':
        html = `<code>${html}</code>`
        break
      case 'highlight': {
        const bg = normalizeHexColor(mark.attrs?.color)
        html = `<mark${bg ? ` style="background-color:#${bg};"` : ''}>${html}</mark>`
        break
      }
      case 'textStyle': {
        const styles: string[] = []
        const color = normalizeHexColor(mark.attrs?.color)
        if (color) styles.push(`color:#${color}`)
        if (typeof mark.attrs?.fontSize === 'string' && /^\d+(?:\.\d+)?(px|pt|em|rem)$/.test(mark.attrs.fontSize.trim())) {
          styles.push(`font-size:${mark.attrs.fontSize.trim()}`)
        }
        if (styles.length > 0) {
          html = `<span style="${styles.join(';')}">${html}</span>`
        }
        break
      }
      case 'link': {
        const href = sanitizeUrl(mark.attrs?.href)
        if (href) {
          html = `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${html}</a>`
        }
        break
      }
      default:
        break
    }
  }
  return html
}

function renderCodeBlockHtml(text: string, language?: string): string {
  const lang = (language || '').toLowerCase()
  if (lang === 'text' || lang === 'json') {
    return escapeHtml(text)
  }

  return text
    .split('\n')
    .map((line) => {
      const hashComment = line.match(/(^|\s)(#.*)$/)
      const slashComment = line.match(/(^|\s)(\/\/.*)$/)
      let matchStart = -1
      if (hashComment && hashComment.index !== undefined) {
        matchStart = hashComment.index + hashComment[1].length
      }
      if (slashComment && slashComment.index !== undefined) {
        const slashIdx = slashComment.index + slashComment[1].length
        if (matchStart === -1 || slashIdx < matchStart) {
          matchStart = slashIdx
        }
      }
      if (matchStart === -1) return escapeHtml(line)
      const before = escapeHtml(line.slice(0, matchStart))
      const comment = escapeHtml(line.slice(matchStart))
      return `${before}<span class="code-comment">${comment}</span>`
    })
    .join('\n')
}

function renderNodeHtml(node: TiptapNode): string {
  const childrenHtml = (node.content || []).map(renderNodeHtml).join('')

  switch (node.type) {
    case 'doc':
      return childrenHtml
    case 'text':
      return renderMarksHtml(node.text || '', node.marks)
    case 'hardBreak':
      return '<br />'
    case 'paragraph':
      return `<p${getAlignmentStyle(node.attrs)}>${childrenHtml || '<br />'}</p>`
    case 'heading': {
      const level = Math.min(4, Math.max(1, Number(node.attrs?.level) || 1))
      return `<h${level}${getAlignmentStyle(node.attrs)}>${childrenHtml}</h${level}>`
    }
    case 'bulletList':
      return `<ul>${childrenHtml}</ul>`
    case 'orderedList': {
      const start = node.attrs?.start && node.attrs.start !== 1 ? ` start="${Number(node.attrs.start)}"` : ''
      return `<ol${start}>${childrenHtml}</ol>`
    }
    case 'listItem':
      return `<li>${childrenHtml}</li>`
    case 'blockquote':
      return `<blockquote>${childrenHtml}</blockquote>`
    case 'codeBlock': {
      const text = (node.content || []).map((c) => c.text || '').join('')
      return `<pre><code>${renderCodeBlockHtml(text, node.attrs?.language)}</code></pre>`
    }
    case 'horizontalRule':
      return '<hr />'
    case 'image': {
      const src = sanitizeUrl(node.attrs?.src, true)
      if (!src) return ''
      const alt = escapeHtml(node.attrs?.alt || '')
      return `<img src="${escapeHtml(src)}" alt="${alt}" />`
    }
    case 'table':
      return `<table><tbody>${childrenHtml}</tbody></table>`
    case 'tableRow':
      return `<tr>${childrenHtml}</tr>`
    case 'tableHeader':
    case 'tableCell': {
      const tag = node.type === 'tableHeader' ? 'th' : 'td'
      const attrs: string[] = []
      if (node.attrs?.colspan && Number(node.attrs.colspan) > 1) attrs.push(`colspan="${Number(node.attrs.colspan)}"`)
      if (node.attrs?.rowspan && Number(node.attrs.rowspan) > 1) attrs.push(`rowspan="${Number(node.attrs.rowspan)}"`)
      return `<${tag}${attrs.length ? ` ${attrs.join(' ')}` : ''}>${childrenHtml || '<br />'}</${tag}>`
    }
    default:
      return childrenHtml
  }
}

export function generateDocumentHtml(title: string, content: string | null | undefined, plainText = ''): string {
  const doc = parseTiptapDoc(content, plainText)
  const bodyHtml = renderNodeHtml(doc)
  const safeTitle = escapeHtml(title || '未命名文档')

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${safeTitle}</title>
  <style>
    :root {
      --color-primary: #2f63e9;
      --color-primary-soft: #e8edfb;
      --color-surface: #fffefa;
      --color-surface-soft: #f8f5ef;
      --color-border: #ddd8ce;
      --color-text: #18212f;
      --color-text-muted: #68717f;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 32px 20px 56px;
      background: #f4f1ea;
      color: var(--color-text);
      font-family: 'Segoe UI Variable Text', 'Microsoft YaHei UI', 'Microsoft YaHei', sans-serif;
      font-size: 15px;
      line-height: 1.8;
    }
    .doc-container {
      max-width: 820px;
      margin: 0 auto;
      padding: 40px 52px;
      background: var(--color-surface);
      border: 1px solid var(--color-border);
      border-radius: 12px;
      box-shadow: 0 12px 36px rgba(24, 33, 47, 0.06);
    }
    .doc-title {
      font-family: Georgia, 'STSong', 'SimSun', serif;
      font-size: 30px;
      font-weight: 700;
      line-height: 1.3;
      margin: 0 0 24px;
      padding-bottom: 14px;
      border-bottom: 2px solid var(--color-border);
    }
    .doc-body h1 {
      font-family: Georgia, 'STSong', 'SimSun', serif;
      font-size: 26px;
      font-weight: 700;
      margin: 18px 0 10px;
      padding-bottom: 6px;
      border-bottom: 1px solid var(--color-border);
    }
    .doc-body h2 { font-size: 22px; font-weight: 600; margin: 14px 0 8px; }
    .doc-body h3 { font-size: 18px; font-weight: 600; margin: 12px 0 6px; }
    .doc-body h4 { font-size: 16px; font-weight: 600; margin: 10px 0 4px; }
    .doc-body p { margin: 6px 0; min-height: 1.4em; }
    .doc-body ul, .doc-body ol { padding-left: 24px; margin: 8px 0; }
    .doc-body li { margin: 4px 0; }
    .doc-body blockquote {
      border-left: 3px solid var(--color-primary);
      color: var(--color-text-muted);
      margin: 12px 0;
      background: var(--color-primary-soft);
      padding: 8px 16px;
      border-radius: 0 4px 4px 0;
    }
    .doc-body code {
      background: #edf0f7;
      border-radius: 3px;
      padding: 2px 6px;
      font-family: 'Consolas', 'Courier New', monospace;
      font-size: 0.9em;
      color: #1d4ed8;
    }
    .doc-body pre {
      background: #f5f6f8;
      color: #1f2329;
      border: 1px solid #eceef2;
      border-radius: 8px;
      padding: 18px 22px;
      font-family: 'Cascadia Mono', 'JetBrains Mono', 'Consolas', 'Courier New', monospace;
      font-size: 14px;
      line-height: 1.75;
      margin: 14px 0;
      overflow-x: auto;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .doc-body pre code { background: none; color: inherit; padding: 0; font-size: inherit; }
    .doc-body pre .code-comment { color: #8490a0; }
    .doc-body img { max-width: 100%; height: auto; margin: 12px 0; border-radius: 4px; }
    .doc-body table { border-collapse: collapse; width: 100%; margin: 12px 0; }
    .doc-body th, .doc-body td { border: 1px solid #ddd; padding: 8px 12px; text-align: left; }
    .doc-body th { background: var(--color-surface-soft); font-weight: 600; }
    .doc-body a { color: var(--color-primary); text-decoration: underline; }
    .doc-body hr { border: none; border-top: 2px solid #e8e8e8; margin: 20px 0; }
    .doc-body mark { padding: 1px 2px; border-radius: 2px; }
    @media print {
      body { background: #fff; padding: 0; }
      .doc-container {
        max-width: 100%;
        border: none;
        border-radius: 0;
        box-shadow: none;
        padding: 0;
      }
      pre, blockquote, table { break-inside: avoid; }
    }
  </style>
</head>
<body>
  <article class="doc-container">
    <h1 class="doc-title">${safeTitle}</h1>
    <div class="doc-body">${bodyHtml}</div>
  </article>
</body>
</html>`
}

function renderInlineMarkdown(nodes?: TiptapNode[]): string {
  if (!nodes) return ''
  return nodes
    .map((node) => {
      if (node.type === 'hardBreak') return '  \n'
      if (node.type === 'image') {
        const src = node.attrs?.src || ''
        const alt = node.attrs?.alt || ''
        return src ? `![${alt}](${src})` : ''
      }
      if (node.type === 'text') {
        let out = node.text || ''
        const marks = node.marks || []
        const hasCode = marks.some((m) => m.type === 'code')
        if (hasCode) {
          out = `\`${out.replace(/`/g, '\\`')}\``
        }
        for (const mark of marks) {
          switch (mark.type) {
            case 'bold':
              out = `**${out}**`
              break
            case 'italic':
              out = `*${out}*`
              break
            case 'strike':
              out = `~~${out}~~`
              break
            case 'underline':
              out = `<u>${out}</u>`
              break
            case 'link': {
              const href = mark.attrs?.href
              if (href) out = `[${out}](${href})`
              break
            }
            default:
              break
          }
        }
        return out
      }
      return renderInlineMarkdown(node.content)
    })
    .join('')
}

function renderBlocksMarkdown(nodes: TiptapNode[] = [], indent = ''): string {
  const blocks: string[] = []

  for (const node of nodes) {
    switch (node.type) {
      case 'heading': {
        const level = Math.min(4, Math.max(1, Number(node.attrs?.level) || 1))
        blocks.push(`${'#'.repeat(level)} ${renderInlineMarkdown(node.content)}`)
        break
      }
      case 'paragraph': {
        blocks.push(renderInlineMarkdown(node.content))
        break
      }
      case 'bulletList': {
        const lines: string[] = []
        for (const item of node.content || []) {
          lines.push(renderListItemMarkdown(item, indent, '- '))
        }
        blocks.push(lines.join('\n'))
        break
      }
      case 'orderedList': {
        const start = Number(node.attrs?.start) || 1
        const lines: string[] = []
        ;(node.content || []).forEach((item, index) => {
          lines.push(renderListItemMarkdown(item, indent, `${start + index}. `))
        })
        blocks.push(lines.join('\n'))
        break
      }
      case 'blockquote': {
        const inner = renderBlocksMarkdown(node.content || [], '')
        blocks.push(
          inner
            .split('\n')
            .map((line) => (line ? `> ${line}` : '>'))
            .join('\n')
        )
        break
      }
      case 'codeBlock': {
        const lang = node.attrs?.language || ''
        const code = (node.content || []).map((c) => c.text || '').join('')
        blocks.push(`\`\`\`${lang}\n${code}\n\`\`\``)
        break
      }
      case 'horizontalRule':
        blocks.push('---')
        break
      case 'table': {
        const rows = (node.content || []).filter((r) => r.type === 'tableRow')
        if (rows.length > 0) {
          const tableRows = rows.map((row) =>
            (row.content || []).map((cell) =>
              renderBlocksMarkdown(cell.content || [])
                .replace(/\n+/g, '<br>')
                .replace(/\|/g, '\\|')
                .trim()
            )
          )
          const colCount = Math.max(...tableRows.map((r) => r.length), 1)
          const padRow = (cells: string[]) => {
            const padded = [...cells]
            while (padded.length < colCount) padded.push('')
            return `| ${padded.join(' | ')} |`
          }
          const header = padRow(tableRows[0])
          const separator = `| ${Array(colCount).fill('---').join(' | ')} |`
          const body = tableRows.slice(1).map(padRow)
          blocks.push([header, separator, ...body].join('\n'))
        }
        break
      }
      case 'image': {
        const src = node.attrs?.src || ''
        const alt = node.attrs?.alt || ''
        if (src) blocks.push(`![${alt}](${src})`)
        break
      }
      default: {
        const fallback = renderBlocksMarkdown(node.content || [], indent)
        if (fallback) blocks.push(fallback)
        break
      }
    }
  }

  return blocks.join('\n\n')
}

function renderListItemMarkdown(item: TiptapNode, indent: string, marker: string): string {
  const parts: string[] = []
  const subIndent = `${indent}  `

  ;(item.content || []).forEach((child, idx) => {
    if (child.type === 'paragraph') {
      const text = renderInlineMarkdown(child.content)
      parts.push(idx === 0 ? `${indent}${marker}${text}` : `${subIndent}${text}`)
    } else if (child.type === 'bulletList' || child.type === 'orderedList') {
      parts.push(renderBlocksMarkdown([child], subIndent))
    } else {
      const nested = renderBlocksMarkdown([child], subIndent)
      parts.push(idx === 0 ? `${indent}${marker}${nested}` : `${subIndent}${nested}`)
    }
  })

  return parts.join('\n') || `${indent}${marker}`
}

export function generateDocumentMarkdown(title: string, content: string | null | undefined, plainText = ''): string {
  const doc = parseTiptapDoc(content, plainText)
  const body = renderBlocksMarkdown(doc.content || []).trim()
  const safeTitle = (title || '未命名文档').trim()
  return body ? `# ${safeTitle}\n\n${body}\n` : `# ${safeTitle}\n`
}

function extractPlainTextFromNodes(nodes: TiptapNode[] = []): string {
  const blocks: string[] = []

  for (const node of nodes) {
    switch (node.type) {
      case 'paragraph':
      case 'heading':
        blocks.push(extractInlineText(node.content))
        break
      case 'bulletList':
        blocks.push(
          (node.content || [])
            .map((item) => `• ${extractPlainTextFromNodes(item.content || []).replace(/\n+/g, '\n  ')}`)
            .join('\n')
        )
        break
      case 'orderedList': {
        const start = Number(node.attrs?.start) || 1
        blocks.push(
          (node.content || [])
            .map((item, i) => `${start + i}. ${extractPlainTextFromNodes(item.content || []).replace(/\n+/g, '\n   ')}`)
            .join('\n')
        )
        break
      }
      case 'blockquote':
        blocks.push(
          extractPlainTextFromNodes(node.content || [])
            .split('\n')
            .map((line) => `> ${line}`)
            .join('\n')
        )
        break
      case 'codeBlock':
        blocks.push((node.content || []).map((c) => c.text || '').join(''))
        break
      case 'horizontalRule':
        blocks.push('----------------------------------------')
        break
      case 'table':
        blocks.push(
          (node.content || [])
            .map((row) =>
              (row.content || [])
                .map((cell) => extractPlainTextFromNodes(cell.content || []).replace(/\n+/g, ' '))
                .join('\t')
            )
            .join('\n')
        )
        break
      default:
        if (node.content) blocks.push(extractPlainTextFromNodes(node.content))
        break
    }
  }

  return blocks.join('\n\n')
}

function extractInlineText(nodes?: TiptapNode[]): string {
  if (!nodes) return ''
  return nodes
    .map((node) => {
      if (node.type === 'text') return node.text || ''
      if (node.type === 'hardBreak') return '\n'
      return extractInlineText(node.content)
    })
    .join('')
}

export function generateDocumentText(title: string, content: string | null | undefined, plainText = ''): string {
  const safeTitle = (title || '未命名文档').trim()
  const doc = parseTiptapDoc(content, plainText)
  const body = (extractPlainTextFromNodes(doc.content || []) || plainText || '').trim()
  return body ? `${safeTitle}\n${'='.repeat(Math.min(40, Math.max(8, safeTitle.length * 2)))}\n\n${body}\n` : `${safeTitle}\n`
}

function mapDocxAlignment(align?: string): (typeof AlignmentType)[keyof typeof AlignmentType] | undefined {
  switch (align) {
    case 'center':
      return AlignmentType.CENTER
    case 'right':
      return AlignmentType.RIGHT
    case 'justify':
      return AlignmentType.JUSTIFIED
    case 'left':
      return AlignmentType.LEFT
    default:
      return undefined
  }
}

function tryBuildDocxImageRun(src: string): ImageRun | null {
  try {
    const trimmed = (src || '').trim()
    if (!trimmed) return null

    const dataMatch = trimmed.match(/^data:image\/(png|jpeg|jpg|gif|bmp);base64,(.+)$/i)
    if (dataMatch) {
      const ext = dataMatch[1].toLowerCase() === 'jpeg' ? 'jpg' : (dataMatch[1].toLowerCase() as 'png' | 'jpg' | 'gif' | 'bmp')
      const data = Buffer.from(dataMatch[2], 'base64')
      return new ImageRun({
        type: ext,
        data,
        transformation: { width: 480, height: 320 },
      })
    }

    let localPath = trimmed
    if (/^file:\/\//i.test(localPath)) {
      localPath = decodeURIComponent(localPath.replace(/^file:\/\/\//i, ''))
    }
    if (fs.existsSync(localPath) && fs.statSync(localPath).isFile()) {
      const extRaw = path.extname(localPath).slice(1).toLowerCase()
      const ext = extRaw === 'jpeg' ? 'jpg' : extRaw
      if (ext === 'png' || ext === 'jpg' || ext === 'gif' || ext === 'bmp') {
        const data = fs.readFileSync(localPath)
        return new ImageRun({
          type: ext,
          data,
          transformation: { width: 480, height: 320 },
        })
      }
    }
  } catch {
    // Fallback to text reference if image cannot be embedded
  }
  return null
}

function buildDocxInlineRuns(nodes: TiptapNode[] = []): ParagraphChild[] {
  const runs: ParagraphChild[] = []

  for (const node of nodes) {
    if (node.type === 'hardBreak') {
      runs.push(new TextRun({ break: 1 }))
      continue
    }

    if (node.type === 'image') {
      const src = node.attrs?.src || ''
      const imageRun = tryBuildDocxImageRun(src)
      if (imageRun) {
        runs.push(imageRun)
      } else if (src) {
        runs.push(new TextRun({ text: `[图片: ${src}]`, color: '68717F', italics: true }))
      }
      continue
    }

    if (node.type === 'text') {
      const marks = node.marks || []
      const text = node.text || ''
      let bold = false
      let italics = false
      let strike = false
      let underline: { type: (typeof UnderlineType)[keyof typeof UnderlineType] } | undefined
      let color: string | undefined
      let size: number | undefined
      let shading: { type: (typeof ShadingType)[keyof typeof ShadingType]; fill: string } | undefined
      let font: string | undefined
      let linkHref: string | undefined

      for (const mark of marks) {
        switch (mark.type) {
          case 'bold':
            bold = true
            break
          case 'italic':
            italics = true
            break
          case 'underline':
            underline = { type: UnderlineType.SINGLE }
            break
          case 'strike':
            strike = true
            break
          case 'code':
            font = 'Consolas'
            color = color || '1D4ED8'
            shading = { type: ShadingType.CLEAR, fill: 'EDF0F7' }
            break
          case 'highlight': {
            const fill = normalizeHexColor(mark.attrs?.color) || 'FFFF00'
            shading = { type: ShadingType.CLEAR, fill }
            break
          }
          case 'textStyle': {
            const hex = normalizeHexColor(mark.attrs?.color)
            if (hex) color = hex
            const parsedSize = parseFontSizeHalfPoints(mark.attrs?.fontSize)
            if (parsedSize) size = parsedSize
            break
          }
          case 'link': {
            const href = sanitizeUrl(mark.attrs?.href)
            if (href) linkHref = href
            break
          }
          default:
            break
        }
      }

      if (linkHref) {
        runs.push(
          new ExternalHyperlink({
            link: linkHref,
            children: [
              new TextRun({
                text,
                bold,
                italics,
                strike,
                underline: { type: UnderlineType.SINGLE },
                color: color || '2F63E9',
                size,
                shading,
                font,
              }),
            ],
          })
        )
      } else {
        runs.push(
          new TextRun({
            text,
            bold,
            italics,
            strike,
            underline,
            color,
            size,
            shading,
            font,
          })
        )
      }
      continue
    }

    if (node.content) {
      runs.push(...buildDocxInlineRuns(node.content))
    }
  }

  return runs
}

function buildDocxBlocks(nodes: TiptapNode[] = [], listDepth = 0): (Paragraph | Table)[] {
  const elements: (Paragraph | Table)[] = []

  for (const node of nodes) {
    switch (node.type) {
      case 'heading': {
        const level = Math.min(4, Math.max(1, Number(node.attrs?.level) || 1))
        const headingMap = {
          1: HeadingLevel.HEADING_1,
          2: HeadingLevel.HEADING_2,
          3: HeadingLevel.HEADING_3,
          4: HeadingLevel.HEADING_4,
        } as const
        elements.push(
          new Paragraph({
            heading: headingMap[level as 1 | 2 | 3 | 4],
            alignment: mapDocxAlignment(node.attrs?.textAlign),
            spacing: { before: 240, after: 120 },
            children: buildDocxInlineRuns(node.content),
          })
        )
        break
      }
      case 'paragraph': {
        elements.push(
          new Paragraph({
            alignment: mapDocxAlignment(node.attrs?.textAlign),
            spacing: { after: 120, line: 340 },
            children: buildDocxInlineRuns(node.content),
          })
        )
        break
      }
      case 'bulletList': {
        for (const item of node.content || []) {
          elements.push(...buildDocxListItem(item, 'bullet', listDepth, 0))
        }
        break
      }
      case 'orderedList': {
        const start = Number(node.attrs?.start) || 1
        ;(node.content || []).forEach((item, index) => {
          elements.push(...buildDocxListItem(item, 'ordered', listDepth, start + index))
        })
        break
      }
      case 'blockquote': {
        const quoteChildren = node.content || []
        for (const child of quoteChildren) {
          if (child.type === 'paragraph' || child.type === 'heading') {
            elements.push(
              new Paragraph({
                indent: { left: 360 },
                spacing: { before: 80, after: 80, line: 340 },
                border: {
                  left: { color: '2F63E9', space: 10, style: BorderStyle.SINGLE, size: 18 },
                },
                shading: { type: ShadingType.CLEAR, fill: 'E8EDFB' },
                children: buildDocxInlineRuns(child.content),
              })
            )
          } else {
            elements.push(...buildDocxBlocks([child], listDepth))
          }
        }
        break
      }
      case 'codeBlock': {
        const codeLines = (node.content || []).map((c) => c.text || '').join('').split(/\r?\n/)
        const lang = (node.attrs?.language || '').toLowerCase()
        codeLines.forEach((line, idx) => {
          const isCommentOnly =
            lang !== 'text' && lang !== 'json' && /^\s*(#|\/\/)/.test(line)
          elements.push(
            new Paragraph({
              spacing: {
                before: idx === 0 ? 140 : 0,
                after: idx === codeLines.length - 1 ? 140 : 0,
                line: 300,
              },
              indent: { left: 220, right: 220 },
              shading: { type: ShadingType.CLEAR, fill: 'F5F6F8' },
              children: [
                new TextRun({
                  text: line || ' ',
                  font: 'Consolas',
                  size: 20,
                  color: isCommentOnly ? '8490A0' : '1F2329',
                }),
              ],
            })
          )
        })
        break
      }
      case 'horizontalRule': {
        elements.push(
          new Paragraph({
            spacing: { before: 160, after: 160 },
            border: {
              bottom: { color: 'D1D5DB', space: 1, style: BorderStyle.SINGLE, size: 6 },
            },
            children: [],
          })
        )
        break
      }
      case 'image': {
        const runs = buildDocxInlineRuns([node])
        if (runs.length > 0) {
          elements.push(new Paragraph({ spacing: { before: 120, after: 120 }, children: runs }))
        }
        break
      }
      case 'table': {
        const rows = (node.content || [])
          .filter((r) => r.type === 'tableRow')
          .map((row) => {
            const cells = (row.content || []).map((cell) => {
              const isHeader = cell.type === 'tableHeader'
              const cellBlocks = buildDocxBlocks(cell.content || [], 0)
              const paragraphs = cellBlocks.filter((b): b is Paragraph => b instanceof Paragraph)
              return new TableCell({
                columnSpan: Number(cell.attrs?.colspan) || undefined,
                rowSpan: Number(cell.attrs?.rowspan) || undefined,
                shading: isHeader ? { type: ShadingType.CLEAR, fill: 'F8F5EF' } : undefined,
                children: paragraphs.length > 0 ? paragraphs : [new Paragraph('')],
              })
            })
            return new TableRow({
              tableHeader: (row.content || []).some((c) => c.type === 'tableHeader'),
              children: cells.length > 0 ? cells : [new TableCell({ children: [new Paragraph('')] })],
            })
          })

        if (rows.length > 0) {
          elements.push(
            new Table({
              width: { size: 100, type: WidthType.PERCENTAGE },
              rows,
            })
          )
          elements.push(new Paragraph({ spacing: { after: 120 }, children: [] }))
        }
        break
      }
      default: {
        if (node.content) {
          elements.push(...buildDocxBlocks(node.content, listDepth))
        }
        break
      }
    }
  }

  return elements
}

function buildDocxListItem(
  item: TiptapNode,
  kind: 'bullet' | 'ordered',
  depth: number,
  orderNumber: number
): (Paragraph | Table)[] {
  const result: (Paragraph | Table)[] = []
  const leftIndent = 360 * (depth + 1)
  let prefixApplied = false

  for (const child of item.content || []) {
    if (child.type === 'paragraph') {
      const prefix = !prefixApplied ? (kind === 'bullet' ? '• ' : `${orderNumber}. `) : ''
      prefixApplied = true
      const inlineRuns = buildDocxInlineRuns(child.content)
      result.push(
        new Paragraph({
          indent: { left: leftIndent, hanging: prefix ? 220 : 0 },
          spacing: { after: 80, line: 340 },
          children: prefix ? [new TextRun({ text: prefix }), ...inlineRuns] : inlineRuns,
        })
      )
    } else if (child.type === 'bulletList' || child.type === 'orderedList') {
      result.push(...buildDocxBlocks([child], depth + 1))
    } else {
      result.push(...buildDocxBlocks([child], depth + 1))
    }
  }

  if (result.length === 0) {
    result.push(
      new Paragraph({
        indent: { left: leftIndent, hanging: 220 },
        children: [new TextRun({ text: kind === 'bullet' ? '• ' : `${orderNumber}. ` })],
      })
    )
  }

  return result
}

export async function generateDocumentDocx(
  title: string,
  content: string | null | undefined,
  plainText = ''
): Promise<Buffer> {
  const doc = parseTiptapDoc(content, plainText)
  const safeTitle = (title || '未命名文档').trim()

  const titleParagraph = new Paragraph({
    heading: HeadingLevel.TITLE,
    spacing: { after: 280 },
    border: {
      bottom: { color: 'DDD8CE', space: 8, style: BorderStyle.SINGLE, size: 12 },
    },
    children: [
      new TextRun({
        text: safeTitle,
        bold: true,
        size: 40,
        color: '18212F',
      }),
    ],
  })

  const bodyElements = buildDocxBlocks(doc.content || [])

  const docxDoc = new DocxDocument({
    sections: [
      {
        children: [titleParagraph, ...bodyElements],
      },
    ],
  })

  return Packer.toBuffer(docxDoc)
}

export async function generateDocumentPdf(
  title: string,
  content: string | null | undefined,
  plainText = ''
): Promise<Buffer> {
  const html = generateDocumentHtml(title, content, plainText)
  const tempPath = path.join(
    app.getPath('temp'),
    `noteworks-export-${Date.now()}-${Math.random().toString(36).slice(2)}.html`
  )
  fs.writeFileSync(tempPath, html, 'utf-8')

  let printWindow: BrowserWindow | null = null
  try {
    printWindow = new BrowserWindow({
      show: false,
      width: 960,
      height: 1200,
      webPreferences: {
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
      },
    })

    await printWindow.loadFile(tempPath)
    const pdfBuffer = await printWindow.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      margins: {
        top: 0.6,
        bottom: 0.6,
        left: 0.6,
        right: 0.6,
      },
    })
    return pdfBuffer
  } finally {
    if (printWindow && !printWindow.isDestroyed()) {
      printWindow.destroy()
    }
    try {
      fs.rmSync(tempPath, { force: true })
    } catch {
      // Ignore temp file cleanup failure
    }
  }
}
