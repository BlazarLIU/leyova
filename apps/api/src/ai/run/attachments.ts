/**
 * ai/run/attachments.ts — Chat 图片与表格附件解析与受控暂存
 *
 * 原则：
 *   1. 图片：校验 MIME 与解码后体积（≤5MB），写入 mediaDir('drafts', tenantId) 生成受控 URL 落库，
 *      同时返回 ephemeral imageDataUrl 供多模态模型直接识图（运行结束后从 checkpoint 清理）。
 *   2. 表格（xlsx / xls / csv）：使用 xlsx 解析前 2 个工作表（每表最多 30 行 × 12 列）为 Markdown 摘要，
 *      不落原始大二进制到会话历史表。
 */

import crypto from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import * as XLSX from 'xlsx'
import { mediaDir } from '../../media/ffmpeg.js'

export interface IncomingChatAttachment {
  name?: string
  mimeType?: string
  sizeBytes?: number
  dataUrl?: string
}

export interface StoredChatAttachment {
  name: string
  mimeType: string
  sizeBytes: number
  url?: string
  tableSummary?: string
}

export interface PreparedChatAttachment extends StoredChatAttachment {
  /** 仅当次 Run 给多模态大模型识图使用，运行结束后从 checkpoint 清理 */
  imageDataUrl?: string
}

const IMAGE_MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

const SPREADSHEET_MIME = /^(application\/vnd\.(ms-excel|openxmlformats-officedocument\.spreadsheetml\.sheet)|text\/csv|application\/octet-stream)$/i
const MAX_DECODED_BYTES = 5 * 1024 * 1024
const MAX_TABLE_CHARS = 3500

function decodeDataUrl(raw?: string): { mime: string; buffer: Buffer } | null {
  if (!raw || typeof raw !== 'string') return null
  const match = raw.match(/^data:([^;]+);base64,([A-Za-z0-9+/=\s]+)$/)
  if (!match) return null
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64')
  if (buffer.length === 0 || buffer.length > MAX_DECODED_BYTES) return null
  return { mime: match[1].toLowerCase(), buffer }
}

function escapeCell(value: unknown): string {
  return String(value ?? '')
    .replace(/[\r\n|]+/g, ' ')
    .trim()
    .slice(0, 80)
}

/** 将表格字节解析为可控长度的 Markdown 预览文本 */
export function parseSpreadsheetBuffer(buffer: Buffer, fileName: string): string {
  const isCsv = /\.csv$/i.test(fileName)
  const workbook = isCsv
    ? XLSX.read(buffer.toString('utf8'), { type: 'string', cellDates: true })
    : XLSX.read(buffer, { type: 'buffer', cellDates: true })

  const chunks: string[] = []
  for (const sheetName of workbook.SheetNames.slice(0, 2)) {
    const sheet = workbook.Sheets[sheetName]
    if (!sheet) continue
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' })
    const nonEmpty = rows.filter((r) => Array.isArray(r) && r.some((cell) => String(cell ?? '').trim() !== ''))
    if (nonEmpty.length === 0) continue

    const colCount = Math.min(12, Math.max(...nonEmpty.slice(0, 31).map((r) => r.length), 1))
    const header = nonEmpty[0].slice(0, colCount).map(escapeCell)
    const bodyRows = nonEmpty.slice(1, 31)

    const lines = [
      `工作表「${sheetName}」（展示前 ${Math.min(bodyRows.length, 30)}/${Math.max(0, nonEmpty.length - 1)} 行，共 ${colCount} 列）：`,
      `| ${header.join(' | ')} |`,
      `| ${header.map(() => '---').join(' | ')} |`,
    ]
    for (const row of bodyRows) {
      const cells = Array.from({ length: colCount }, (_, i) => escapeCell(row[i]))
      lines.push(`| ${cells.join(' | ')} |`)
    }
    chunks.push(lines.join('\n'))
  }

  return chunks.join('\n\n').slice(0, MAX_TABLE_CHARS)
}

export async function prepareChatAttachments(
  input: unknown,
  tenantId: number
): Promise<PreparedChatAttachment[]> {
  if (!Array.isArray(input)) return []
  const prepared: PreparedChatAttachment[] = []

  for (const raw of input.slice(0, 6)) {
    const item = raw as IncomingChatAttachment
    const name = String(item?.name || '').trim().slice(0, 120)
    const mimeType = String(item?.mimeType || 'application/octet-stream').toLowerCase().slice(0, 100)
    const sizeBytes = Math.min(8 * 1024 * 1024, Math.max(0, Number(item?.sizeBytes || 0)))
    if (!name) continue

    const imageExt = IMAGE_MIME_EXT[mimeType]
    const isSpreadsheet = SPREADSHEET_MIME.test(mimeType) || /\.(xlsx|xls|csv)$/i.test(name)
    if (!imageExt && !isSpreadsheet) continue

    const decoded = decodeDataUrl(item?.dataUrl)
    if (imageExt) {
      let url: string | undefined
      let imageDataUrl: string | undefined
      if (decoded && IMAGE_MIME_EXT[decoded.mime]) {
        const hash = crypto.createHash('sha256').update(decoded.buffer).digest('hex').slice(0, 16)
        const fileName = `chat-${hash}.${IMAGE_MIME_EXT[decoded.mime]}`
        try {
          const dir = mediaDir('drafts', tenantId)
          await writeFile(resolve(dir, fileName), decoded.buffer)
          url = `/api/v1/media/files/drafts/${tenantId}/${encodeURIComponent(fileName)}`
        } catch {
          // 落盘失败仍保留内存 dataUrl 供当次推理使用
        }
        imageDataUrl = item.dataUrl
      }
      prepared.push({ name, mimeType, sizeBytes: decoded?.buffer.length ?? sizeBytes, url, imageDataUrl })
      continue
    }

    let tableSummary: string | undefined
    if (decoded) {
      try {
        tableSummary = parseSpreadsheetBuffer(decoded.buffer, name) || undefined
      } catch {
        tableSummary = undefined
      }
    }
    prepared.push({ name, mimeType, sizeBytes: decoded?.buffer.length ?? sizeBytes, tableSummary })
  }

  return prepared
}

export function stripEphemeralAttachments(items: PreparedChatAttachment[]): StoredChatAttachment[] {
  return items.map(({ imageDataUrl: _drop, ...rest }) => rest)
}
