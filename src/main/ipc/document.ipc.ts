import { ipcMain, dialog, BrowserWindow } from 'electron'
import fs from 'fs'
import { listDocuments, getDocument, createDocument, saveDocument, renameDocument, deleteDocument, searchDocuments, reorderDocuments } from '../services/document.service'
import {
  DocumentExportFormat,
  generateDocumentDocx,
  generateDocumentHtml,
  generateDocumentMarkdown,
  generateDocumentPdf,
  generateDocumentText,
  sanitizeFileName,
} from '../services/document-export.service'

const FORMAT_META: Record<DocumentExportFormat, { ext: string; filterName: string }> = {
  docx: { ext: 'docx', filterName: 'Word 文档 (*.docx)' },
  pdf: { ext: 'pdf', filterName: 'PDF 文档 (*.pdf)' },
  md: { ext: 'md', filterName: 'Markdown 文档 (*.md)' },
  html: { ext: 'html', filterName: 'HTML 网页 (*.html)' },
  txt: { ext: 'txt', filterName: '纯文本文件 (*.txt)' },
}

export function registerDocumentIpc(): void {
  ipcMain.handle('document:list', (_event, notebookId: string) => listDocuments(notebookId))
  ipcMain.handle('document:get', (_event, id: string) => getDocument(id))
  ipcMain.handle('document:create', (_event, notebookId: string, title?: string) => createDocument(notebookId, title))
  ipcMain.handle('document:save', (_event, id: string, content: string, plainText: string) => { saveDocument(id, content, plainText) })
  ipcMain.handle('document:rename', (_event, id: string, title: string) => { renameDocument(id, title) })
  ipcMain.handle('document:delete', (_event, id: string) => { deleteDocument(id) })
  ipcMain.handle('document:search', (_event, query: string) => searchDocuments(query))
  ipcMain.handle('document:reorder', (_event, ids: string[]) => { reorderDocuments(ids) })

  ipcMain.handle(
    'document:export',
    async (
      _event,
      payload: {
        docId: string
        format: DocumentExportFormat
        title?: string
        content?: string | null
        plainText?: string
      }
    ) => {
      const { docId, format } = payload
      const meta = FORMAT_META[format]
      if (!meta) {
        return { success: false, error: '不支持的导出格式' }
      }

      const dbDoc = getDocument(docId)
      if (!dbDoc && payload.content === undefined && payload.plainText === undefined) {
        return { success: false, error: '未找到该文档' }
      }

      const title = payload.title ?? dbDoc?.title ?? '未命名文档'
      const content = payload.content !== undefined ? payload.content : (dbDoc?.content ?? null)
      const plainText = payload.plainText !== undefined ? payload.plainText : (dbDoc?.plain_text ?? '')

      const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0]
      const safeName = sanitizeFileName(title)
      const saveResult = await dialog.showSaveDialog(win, {
        title: '导出文档',
        defaultPath: `${safeName}.${meta.ext}`,
        filters: [{ name: meta.filterName, extensions: [meta.ext] }],
      })

      if (saveResult.canceled || !saveResult.filePath) {
        return { success: false, canceled: true }
      }

      try {
        if (format === 'docx') {
          const buffer = await generateDocumentDocx(title, content, plainText)
          fs.writeFileSync(saveResult.filePath, buffer)
        } else if (format === 'pdf') {
          const buffer = await generateDocumentPdf(title, content, plainText)
          fs.writeFileSync(saveResult.filePath, buffer)
        } else if (format === 'md') {
          const md = generateDocumentMarkdown(title, content, plainText)
          fs.writeFileSync(saveResult.filePath, md, 'utf-8')
        } else if (format === 'html') {
          const html = generateDocumentHtml(title, content, plainText)
          fs.writeFileSync(saveResult.filePath, html, 'utf-8')
        } else if (format === 'txt') {
          const txt = generateDocumentText(title, content, plainText)
          fs.writeFileSync(saveResult.filePath, txt, 'utf-8')
        }
        return { success: true, filePath: saveResult.filePath }
      } catch (error) {
        console.error('Failed to export document:', error)
        return { success: false, error: error instanceof Error ? error.message : '导出失败' }
      }
    }
  )
}
