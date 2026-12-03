/**
 * modules/compliance/compliance-extractor.ts — 合规规则单一多模态槽位提炼草案
 *
 * 红线：
 *   1. 图片/视频原件直接保留原件 URL，绝不生成/落库 OCR 或 ASR 转写文本；
 *   2. 若有图片，优先走 capability='multimodal' 槽位读图并结合正文提炼结构化草案；
 *      视频原件直接保留供人工审阅，不触发视频转写；
 *   3. 提炼结果仅更新 compliance_ingest_item（待审草案），绝不写入正式库 compliance_rule_snapshot。
 */

import { readFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import type { DbExecutor } from '../../lib/db.js'
import { generate } from '../../ai/llm/gateway.js'
import type { ChatContentPart } from '../../ai/llm/provider.js'
import { mediaDir } from '../../media/ffmpeg.js'

export interface ComplianceExtractInput {
  tenantId: number
  title: string
  platformCode: string
  rawContent: string
  mediaAssets?: Array<{ url?: string; mimeType?: string }>
  effectiveAt?: string | null
  expiredAt?: string | null
}

export interface ComplianceExtractedDraft {
  summary: string
  changes: string
  categories: string[]
  riskLevel: 'critical' | 'high' | 'medium' | 'low'
  actions: string[]
  effectiveAt: string | null
  expiresAt: string | null
  usedLlm: boolean
  usedMultimodal: boolean
}

const VALID_RISK = new Set(['critical', 'high', 'medium', 'low'])

async function loadLocalImageDataUrls(
  tenantId: number,
  assets: Array<{ url?: string; mimeType?: string }> = []
): Promise<string[]> {
  const urls: string[] = []
  const prefix = `/api/v1/media/files/source/${tenantId}/`
  const dir = mediaDir('source', tenantId)

  for (const asset of assets.slice(0, 4)) {
    const url = String(asset?.url || '')
    const mime = String(asset?.mimeType || '').toLowerCase()
    if (!mime.startsWith('image/')) continue
    if (/^https?:\/\//i.test(url)) {
      urls.push(url)
      continue
    }
    if (url.startsWith(prefix)) {
      const fileName = decodeURIComponent(basename(url))
      if (!fileName || fileName.includes('..')) continue
      try {
        const buf = await readFile(resolve(dir, fileName))
        if (buf.length > 0 && buf.length <= 4 * 1024 * 1024) {
          urls.push(`data:${mime};base64,${buf.toString('base64')}`)
        }
      } catch {
        // 文件缺失时跳过读图，继续用正文提炼
      }
    }
  }
  return urls
}

export async function extractComplianceDraft(
  db: DbExecutor,
  input: ComplianceExtractInput
): Promise<ComplianceExtractedDraft | null> {
  const imageUrls = await loadLocalImageDataUrls(input.tenantId, input.mediaAssets)
  const hasImages = imageUrls.length > 0

  const prompt = [
    '你是电商平台合规风控专家，请结合下列规则原文与附带规则截图，提炼结构化待审草案（纯 JSON）。',
    '严禁编造未出现的日期与处罚条款，绝不输出图片 OCR 原文逐字抄录或视频转写。',
    '输出 JSON 格式：',
    '{"summary":"<=180字核心摘要","changes":"关键变化对比","categories":["类目/域标签"],"riskLevel":"critical|high|medium|low","actions":["可执行整改动作"],"effectiveAt":"YYYY-MM-DD或null","expiresAt":"YYYY-MM-DD或null"}',
    '',
    `平台：${input.platformCode}`,
    `标题：${input.title}`,
    `正文节选：\n${String(input.rawContent || '').slice(0, 5000)}`,
  ].join('\n')

  const parts: ChatContentPart[] = [{ type: 'text', text: prompt }]
  for (const imageUrl of imageUrls) {
    parts.push({ type: 'image_url', imageUrl })
  }

  const res = await generate(
    [
      {
        role: 'system',
        content: '请严格返回合法 JSON 对象，不要输出 markdown 代码块围栏或额外说明。',
      },
      {
        role: 'user',
        content: prompt,
        parts: hasImages ? parts : undefined,
      },
    ],
    {
      db,
      tenantId: input.tenantId,
      capability: hasImages ? 'multimodal' : 'chat',
      temperature: 0.1,
      maxTokens: 900,
      trace: {
        tenantId: input.tenantId,
        operationName: hasImages ? 'compliance.multimodal_extract' : 'compliance.extract',
      },
    }
  )

  if (!res.ok || !res.result?.reply) return null
  let clean = res.result.reply.trim()
  if (clean.startsWith('```')) {
    clean = clean.replace(/^```(?:json)?\n?/i, '').replace(/\n?```$/, '').trim()
  }

  try {
    const parsed = JSON.parse(clean) as Record<string, unknown>
    const riskRaw = String(parsed.riskLevel || 'medium').toLowerCase()
    const riskLevel = (VALID_RISK.has(riskRaw) ? riskRaw : 'medium') as ComplianceExtractedDraft['riskLevel']
    const categories = Array.isArray(parsed.categories)
      ? parsed.categories.map((c) => String(c || '').trim()).filter(Boolean).slice(0, 12)
      : []
    const actions = Array.isArray(parsed.actions)
      ? parsed.actions.map((a) => String(a || '').trim()).filter(Boolean).slice(0, 12)
      : []

    return {
      summary: String(parsed.summary || input.title).slice(0, 4000),
      changes: String(parsed.changes || 'AI 已结合全文提炼关键条款变化，请人工复核').slice(0, 4000),
      categories: categories.length > 0 ? categories : ['通用规则'],
      riskLevel,
      actions: actions.length > 0 ? actions : ['核对受影响类目与主播话术'],
      effectiveAt:
        typeof parsed.effectiveAt === 'string' && /^\d{4}-\d{2}-\d{2}/.test(parsed.effectiveAt)
          ? parsed.effectiveAt.slice(0, 10)
          : input.effectiveAt || null,
      expiresAt:
        typeof parsed.expiresAt === 'string' && /^\d{4}-\d{2}-\d{2}/.test(parsed.expiresAt)
          ? parsed.expiresAt.slice(0, 10)
          : input.expiredAt || null,
      usedLlm: true,
      usedMultimodal: hasImages,
    }
  } catch {
    return null
  }
}
