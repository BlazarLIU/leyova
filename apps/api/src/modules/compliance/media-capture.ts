/**
 * compliance/media-capture.ts — 合规规则页媒体原件直存
 *
 * 红线：
 *   1. 只下载图片/视频原文件，不做 OCR、ASR 或任何文字转写；
 *   2. 只允许平台白名单域名与其官方 CDN，拒绝内网/任意跳转；
 *   3. 限制单文件与总量，MIME 白名单阻断 HTML/SVG 等可执行内容；
 *   4. 以内容哈希命名，重复抓取天然幂等。
 */

import crypto from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { mediaDir } from '../../media/ffmpeg.js'
import type { RulePage } from './collector/base.js'

export interface ComplianceMediaAsset {
  url: string
  mimeType: string
  kind: 'image' | 'video'
  originalUrl: string
  fileName: string
  sizeBytes: number
}

const ALLOWED_MIME: Record<string, { kind: 'image' | 'video'; ext: string }> = {
  'image/jpeg': { kind: 'image', ext: 'jpg' },
  'image/png': { kind: 'image', ext: 'png' },
  'image/webp': { kind: 'image', ext: 'webp' },
  'image/gif': { kind: 'image', ext: 'gif' },
  'video/mp4': { kind: 'video', ext: 'mp4' },
  'video/webm': { kind: 'video', ext: 'webm' },
  'video/quicktime': { kind: 'video', ext: 'mov' },
}

const MEDIA_HOST_SUFFIXES = [
  'jinritemai.com',
  'douyinpic.com',
  'byteimg.com',
  'douyinstatic.com',
  'kwaixiaodian.com',
  'kwimgs.com',
  'gifshow.com',
  'weixin.qq.com',
  'qpic.cn',
]

const MAX_ASSETS = 12
const MAX_FILE_BYTES = 20 * 1024 * 1024
const MAX_TOTAL_BYTES = 60 * 1024 * 1024
const FETCH_TIMEOUT_MS = 15_000

/** 仅允许 https（测试环境允许本地 http）与平台官方域名 */
export function isAllowedMediaUrl(raw: string): boolean {
  try {
    const { hostname, protocol } = new URL(raw)
    const isLocalTest =
      process.env.NODE_ENV === 'test' &&
      protocol === 'http:' &&
      (hostname === '127.0.0.1' || hostname === 'localhost')
    if (protocol !== 'https:' && !isLocalTest) return false
    if (isLocalTest) return true
    return MEDIA_HOST_SUFFIXES.some((h) => hostname === h || hostname.endsWith(`.${h}`))
  } catch {
    return false
  }
}

/** 从渲染页的媒体 URL 中过滤可用项（去重、排除 svg/data/blob） */
export function selectMediaUrls(urls: string[] | undefined): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of urls || []) {
    if (!raw || !/^https?:\/\//i.test(raw)) continue
    if (/\.svg(\?|#|$)/i.test(raw)) continue
    if (seen.has(raw)) continue
    if (!isAllowedMediaUrl(raw)) continue
    seen.add(raw)
    out.push(raw)
    if (out.length >= MAX_ASSETS) break
  }
  return out
}

function extFromUrlOrMime(url: string, mime: string): string {
  const mapped = ALLOWED_MIME[mime]?.ext
  if (mapped) return mapped
  const ext = extname(new URL(url).pathname).slice(1).toLowerCase()
  return ['jpg', 'jpeg', 'png', 'webp', 'gif', 'mp4', 'webm', 'mov'].includes(ext)
    ? ext === 'jpeg' ? 'jpg' : ext
    : 'bin'
}

/**
 * SSRF 防护（M4）：手动跟随重定向，每一跳目标都必须通过内网/白名单校验。
 * fetch 的 redirect: 'follow' 会在收到 302 后自动请求新地址——中间跳转
 * 指向内网时请求已经发出，只校验最终 URL 防不住 DNS/跳转绕过。
 */
const MAX_REDIRECT_HOPS = 5

async function safeFetchMedia(url: string, init: RequestInit): Promise<Response> {
  let current = url
  for (let hops = 0; hops <= MAX_REDIRECT_HOPS; hops++) {
    if (!isAllowedMediaUrl(current)) {
      throw new Error(`media url blocked by allowlist: ${current}`)
    }
    const res = await fetch(current, { ...init, redirect: 'manual' })
    if (res.status >= 300 && res.status <= 308) {
      const location = res.headers.get('location')
      await res.arrayBuffer().catch(() => undefined) // 释放连接
      if (!location) return res
      current = new URL(location, current).toString()
      continue
    }
    return res
  }
  throw new Error(`too many redirects: ${url}`)
}

/**
 * 下载并保存规则页中的图片/视频原件。
 * 失败项逐条跳过，不阻塞规则入库；返回已保存的媒体描述。
 */
export async function captureComplianceMedia(
  tenantId: number,
  page: Pick<RulePage, 'mediaUrls' | 'externalId'>,
  limit = MAX_ASSETS,
): Promise<ComplianceMediaAsset[]> {
  const urls = selectMediaUrls(page.mediaUrls).slice(0, Math.max(1, Math.min(MAX_ASSETS, limit)))
  if (urls.length === 0) return []

  const dir = mediaDir('source', tenantId)
  const assets: ComplianceMediaAsset[] = []
  let totalBytes = 0

  for (const url of urls) {
    if (totalBytes >= MAX_TOTAL_BYTES) break
    try {
      const res = await safeFetchMedia(url, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: { 'User-Agent': 'LeyovaComplianceBot/1.0', Accept: 'image/*,video/*' },
      })
      if (!res.ok) continue
      if (!isAllowedMediaUrl(res.url)) continue

      const declared = Number(res.headers.get('content-length') || 0)
      if (declared > MAX_FILE_BYTES || totalBytes + declared > MAX_TOTAL_BYTES) continue

      const mime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
      const allowed = ALLOWED_MIME[mime]
      if (!allowed) continue

      const buffer = Buffer.from(await res.arrayBuffer())
      if (buffer.length === 0 || buffer.length > MAX_FILE_BYTES) continue
      if (totalBytes + buffer.length > MAX_TOTAL_BYTES) break

      const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16)
      const safeId = String(page.externalId || 'rule').replace(/[^\w-]+/g, '_').slice(0, 48)
      const fileName = `${safeId}-${hash}.${extFromUrlOrMime(url, mime)}`
      await writeFile(resolve(dir, fileName), buffer)

      totalBytes += buffer.length
      assets.push({
        url: `/api/v1/media/files/source/${tenantId}/${encodeURIComponent(fileName)}`,
        mimeType: mime,
        kind: allowed.kind,
        originalUrl: url,
        fileName,
        sizeBytes: buffer.length,
      })
    } catch {
      // 单条媒体失败不影响规则入库
    }
  }

  return assets
}
