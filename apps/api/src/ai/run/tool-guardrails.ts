/**
 * ai/run/tool-guardrails.ts — Tool Guardrail（方案 3 P0-2）
 *
 * 结果形状（与方案对齐）：
 *   ToolGuardrailResult<T> = { ok: true; value: T }
 *                          | { ok: false; reason: string; retryableForModel: boolean }
 *
 * 默认输出守卫（defaultOutputGuardrail，对未挂载 outputGuardrail 的工具自动生效）：
 *   1. 敏感字段掩码：凭据类（password/secret/token/api_key/cookie/authorization 等）
 *      与个人身份类（phone/mobile/id_card/bank_card 等）键值 → '***'；
 *      业务字段（cost_price 等）不默认掩码——分析链路（货盘测算/净 ROI）依赖这些数值，
 *      如需隐藏由具体工具按需挂载 outputGuardrail 定制；
 *   2. 行数截断：数组超过 maxRows（默认 500）时截断并追加 `_truncated` 标记
 *      （仅在截断实际发生时才改变形状，常规输出不受影响）；
 *   3. 长文本截断：字符串超过 maxChars（默认 20000 字符）截断并追加省略标记；
 *   4. fail-closed：守卫自身异常时返回 ok:false，绝不放行未校验输出。
 *
 * 兼容性说明：pg 驱动会把 timestamptz 列返回为 Date 实例、bytea 返回为 Buffer，
 * sanitize 对这两类原样保留/占位，避免 Object.entries 破坏时间戳字段。
 */

export type ToolGuardrailResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: string; retryableForModel: boolean }

/** 敏感键匹配（先做 camelCase → snake_case 归一，再按分隔段匹配） */
const SENSITIVE_KEY_RE =
  /(^|_)(password|passwd|secret|token|api_?key|access_?key|authorization|cookie|session_?id|id_?card|bank_?card|card_?no|cvv|phone|mobile|salary)(_|$)/i

export interface OutputGuardrailOptions {
  /** 数组行数上限（默认 500） */
  maxRows?: number
  /** 单个字符串长度上限（默认 20000 字符） */
  maxChars?: number
  /** 遍历深度上限，防御循环引用（默认 8） */
  maxDepth?: number
}

const MAX_ROWS_DEFAULT = 500
const MAX_CHARS_DEFAULT = 20000
const MAX_DEPTH_DEFAULT = 8

function toSnake(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
}

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_RE.test(key) || SENSITIVE_KEY_RE.test(toSnake(key))
}

function maskSensitiveText(text: string): string {
  return text
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, 'Bearer ***REDACTED***')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, 'sk-***REDACTED***')
    .replace(/(?<!\d)(1[3-9]\d)\d{4}(\d{4})(?!\d)/g, '$1****$2')
}

function maskString(value: string, maxChars: number): string {
  const masked = maskSensitiveText(value)
  if (masked.length <= maxChars) return masked
  return `${masked.slice(0, maxChars)}…[truncated ${masked.length - maxChars} chars]`
}

function sanitize(
  value: unknown,
  opts: Required<OutputGuardrailOptions>,
  depth: number
): unknown {
  if (depth > opts.maxDepth) return '[max-depth-truncated]'
  if (value instanceof Date) return value.toISOString()
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(value)) return '[binary]'
  if (value === null || typeof value !== 'object') {
    return typeof value === 'string' ? maskString(value, opts.maxChars) : value
  }
  if (Array.isArray(value)) {
    if (value.length > opts.maxRows) {
      return [...value.slice(0, opts.maxRows), { _truncated: true, original_rows: value.length }]
    }
    return value.map((item) => sanitize(item, opts, depth + 1))
  }
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveKey(k)) {
      out[k] = '***'
      continue
    }
    out[k] = sanitize(v, opts, depth + 1)
  }
  return out
}

/**
 * 默认输出守卫：敏感字段掩码 + 行数/长文本截断；自身异常 fail-closed。
 */
export function defaultOutputGuardrail(
  output: unknown,
  options: OutputGuardrailOptions = {}
): ToolGuardrailResult<unknown> {
  try {
    const opts: Required<OutputGuardrailOptions> = {
      maxRows: Math.max(1, Math.floor(options.maxRows ?? MAX_ROWS_DEFAULT)),
      maxChars: Math.max(1, Math.floor(options.maxChars ?? MAX_CHARS_DEFAULT)),
      maxDepth: Math.max(1, Math.floor(options.maxDepth ?? MAX_DEPTH_DEFAULT)),
    }
    return { ok: true, value: sanitize(output, opts, 0) }
  } catch (err) {
    return {
      ok: false,
      reason: `output guardrail 自身异常（fail-closed）：${(err as Error)?.message || String(err)}`,
      retryableForModel: false,
    }
  }
}

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/

function parseIsoDayMs(raw: unknown): number | null {
  if (typeof raw !== 'string' || !ISO_DAY_RE.test(raw.trim())) return null
  const ms = Date.parse(`${raw.trim()}T00:00:00Z`)
  return Number.isFinite(ms) ? ms : null
}

function checkDatePair(
  label: string,
  fromRaw: unknown,
  toRaw: unknown,
  maxDays: number
): string | null {
  if (fromRaw === undefined && toRaw === undefined) return null
  const fromMs = parseIsoDayMs(fromRaw)
  const toMs = parseIsoDayMs(toRaw)
  if (fromRaw !== undefined && fromMs === null) {
    return `${label}.from 日期格式无效（需为 YYYY-MM-DD）`
  }
  if (toRaw !== undefined && toMs === null) {
    return `${label}.to 日期格式无效（需为 YYYY-MM-DD）`
  }
  if (fromMs !== null && toMs !== null) {
    if (fromMs > toMs) {
      return `${label} 起始日期不能晚于结束日期`
    }
    const diffDays = Math.round((toMs - fromMs) / 86_400_000) + 1
    if (diffDays > maxDays) {
      return `${label} 查询时间跨度 ${diffDays} 天，超过单次最大允许的 ${maxDays} 天上限`
    }
  }
  return null
}

/**
 * 日期范围守卫：防止超大跨度全表扫描（返回 retryableForModel=true 便于模型缩窄时间范围重试）。
 */
export function dateRangeGuardrail(
  params: unknown,
  maxDays = 366
): ToolGuardrailResult<unknown> {
  if (!params || typeof params !== 'object') {
    return { ok: true, value: params }
  }
  const obj = params as Record<string, any>
  const pairs: Array<[string, unknown, unknown]> = [
    ['startDate/endDate', obj.startDate, obj.endDate],
    ['start_date/end_date', obj.start_date, obj.end_date],
  ]
  if (obj.timeRange && typeof obj.timeRange === 'object') {
    pairs.push(['timeRange', obj.timeRange.from, obj.timeRange.to])
  }
  if (obj.base && typeof obj.base === 'object') {
    pairs.push(['base', obj.base.from, obj.base.to])
  }
  if (obj.compare && typeof obj.compare === 'object') {
    pairs.push(['compare', obj.compare.from, obj.compare.to])
  }

  for (const [label, fromVal, toVal] of pairs) {
    const err = checkDatePair(label, fromVal, toVal, Math.max(1, maxDays))
    if (err) {
      return { ok: false, reason: err, retryableForModel: true }
    }
  }
  return { ok: true, value: params }
}

/**
 * 默认入参守卫：
 *   1. 拒绝超大体量 payload（防上下文爆炸 / 注入型超长参数）；
 *   2. 校验常见日期区间格式与最大跨度（≤366 天）。
 */
export function defaultInputGuardrail(
  params: unknown,
  maxJsonChars = 64000,
  maxDateRangeDays = 366
): ToolGuardrailResult<unknown> {
  try {
    const json = JSON.stringify(params ?? null)
    if (json.length > maxJsonChars) {
      return {
        ok: false,
        reason: `入参体积超限（${json.length} > ${maxJsonChars} 字符），拒绝执行`,
        retryableForModel: true,
      }
    }
    return dateRangeGuardrail(params, maxDateRangeDays)
  } catch (err) {
    return {
      ok: false,
      reason: `input guardrail 自身异常（fail-closed）：${(err as Error)?.message || String(err)}`,
      retryableForModel: true,
    }
  }
}

/**
 * 守卫运行器：统一兜底守卫自身的同步/异步异常（fail-closed）。
 */
export async function runGuardrail<T>(
  fn: () => ToolGuardrailResult<T> | Promise<ToolGuardrailResult<T>>
): Promise<ToolGuardrailResult<T>> {
  try {
    return await fn()
  } catch (err) {
    return {
      ok: false,
      reason: `guardrail 异常（fail-closed）：${(err as Error)?.message || String(err)}`,
      retryableForModel: false,
    }
  }
}
