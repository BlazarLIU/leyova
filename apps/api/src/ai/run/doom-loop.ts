/**
 * ai/run/doom-loop.ts — Doom Loop Guard（方案 3 P0-3）
 *
 * Leyova 是 plan→execute 单趟架构（规则规划器产出的 calls 不回喂 LLM 重新规划），
 * 因此本守卫部署在 plan.calls 执行循环层面：
 *   - REPEATED_ACTION：同一 (tool, args) 指纹连续出现达阈值 → skip_repeat（跳过重复执行）；
 *   - REPEATED_FAILURE：同一 errorKind 连续失败达阈值 → circuit_break（短路剩余调用）；
 *   - CIRCULAR_PLAN：Leyova 当前无 agent handoff / 规划回环，无触发面，仅预留信号；
 *   - RESOURCE_EXHAUSTION：由 llm/gateway.ts 的 ai_v2_run.token_budget 预检覆盖，不在此重复。
 *
 * 纯内存、无 IO；每个子任务实例化一个 Guard（per-task 生命周期，run 结束即丢弃）。
 * 恢复策略映射（对应方案 3 的 RETRY_DIFFERENT → REQUEST_HELP/ABORT 阶梯）：
 *   - skip_repeat ≈ 跳过冗余重复，前次结果已在步骤/证据中；
 *   - circuit_break ≈ 把信号写入 caveats 上抛给上层汇总，剩余步骤短路，不再盲目重试。
 */

import { createHash } from 'node:crypto'
import { stableStringify } from '../payload-digest.js'

export type DoomSignal =
  | 'REPEATED_ACTION'
  | 'REPEATED_FAILURE'
  | 'CIRCULAR_PLAN'
  | 'RESOURCE_EXHAUSTION'

export type DoomAction = 'allow' | 'skip_repeat' | 'circuit_break'

export interface DoomCheckResult {
  action: DoomAction
  signal?: DoomSignal
  reason?: string
}

export interface DoomLoopGuardOptions {
  /** 同指纹连续出现上限：第 N 次连续重复开始跳过（默认 3，最小 2） */
  repeatThreshold?: number
  /** 同 errorKind 连续失败上限：达到即熔断（默认 3，最小 2） */
  failureThreshold?: number
}

/**
 * 调用指纹：tool + 参数稳定哈希（复用审批 payload 的 stableStringify，
 * 与对象键顺序无关），用于识别「同参同工具」的重复调用。
 */
export function argsFingerprint(toolName: string, args: unknown): string {
  const hash = createHash('sha256').update(stableStringify(args ?? null)).digest('hex')
  return `${toolName}|${hash.slice(0, 16)}`
}

/**
 * 归一化错误种类：剥离数字（ID/日期/额度等易变部分），保留结构性前缀，
 * 使「同构错误」能够跨具体错误消息归并。
 */
export function normalizeErrorKind(message: unknown): string {
  const base = String(message || 'unknown_error')
    .toLowerCase()
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
  return base.slice(0, 48) || 'unknown_error'
}

export class DoomLoopGuard {
  private readonly repeatThreshold: number
  private readonly failureThreshold: number
  private lastFingerprint: string | null = null
  private repeatCount = 0
  private lastErrorKind: string | null = null
  private failureCount = 0
  private broken = false
  private readonly signals: DoomSignal[] = []

  constructor(options: DoomLoopGuardOptions = {}) {
    this.repeatThreshold = Math.max(2, Math.floor(options.repeatThreshold ?? 3))
    this.failureThreshold = Math.max(2, Math.floor(options.failureThreshold ?? 3))
  }

  /** 执行前判定：allow / skip_repeat / circuit_break */
  check(toolName: string, args: unknown): DoomCheckResult {
    if (this.broken) {
      return {
        action: 'circuit_break',
        signal: 'REPEATED_FAILURE',
        reason: `DoomLoopGuard 已熔断：同构错误（${this.lastErrorKind || 'unknown'}）连续失败 ${this.failureCount} 次，剩余步骤短路`,
      }
    }
    const fp = argsFingerprint(toolName, args)
    if (this.lastFingerprint === fp && this.repeatCount + 1 >= this.repeatThreshold) {
      return {
        action: 'skip_repeat',
        signal: 'REPEATED_ACTION',
        reason: `REPEATED_ACTION：${toolName} 同参数连续第 ${this.repeatCount + 1} 次调用，跳过重复执行（前次结果已在步骤中）`,
      }
    }
    return { action: 'allow' }
  }

  /**
   * 执行后记录：更新重复计数与失败熔断状态。
   * 注意：skip_repeat 的调用不要再 record（否则重复计数会虚增）。
   */
  record(toolName: string, args: unknown, ok: boolean, errorMessage?: string): void {
    const fp = argsFingerprint(toolName, args)
    if (this.lastFingerprint === fp) {
      this.repeatCount += 1
    } else {
      this.lastFingerprint = fp
      this.repeatCount = 1
    }

    if (ok) {
      this.lastErrorKind = null
      this.failureCount = 0
      return
    }

    const kind = normalizeErrorKind(errorMessage)
    if (this.lastErrorKind === kind) {
      this.failureCount += 1
    } else {
      this.lastErrorKind = kind
      this.failureCount = 1
    }
    if (this.failureCount >= this.failureThreshold) {
      this.broken = true
      this.pushSignal('REPEATED_FAILURE')
    }
  }

  /** 本次 run 触发过的信号（供审计/上报） */
  getSignals(): DoomSignal[] {
    return [...this.signals]
  }

  /** 是否已熔断（REPEATED_FAILURE 达阈值） */
  isBroken(): boolean {
    return this.broken
  }

  private pushSignal(signal: DoomSignal): void {
    if (!this.signals.includes(signal)) this.signals.push(signal)
  }
}
