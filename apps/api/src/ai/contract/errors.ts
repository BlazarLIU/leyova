/**
 * ai/contract/errors.ts — AI 模块统一错误码与异常契约
 * 
 * 对齐 Plan §6.3 ⑤ 统一错误码，前端可据此展示精准可执行的指引。
 */

export enum AiErrorCode {
  METRIC_UNKNOWN = 'METRIC_UNKNOWN',     // 指标不在目录中
  CROSS_DOMAIN = 'CROSS_DOMAIN',         // 请求跨不同事实域且无法自动下推
  INSUFFICIENT = 'INSUFFICIENT',         // 样本量不足以进行回归预测或方差分析
  SCOPE_DENIED = 'SCOPE_DENIED',         // 角色权限不足以访问敏感指标（如投放消耗、ROI）
  UNVERIFIED = 'UNVERIFIED',             // 结论中的数值未能 100% 溯源至证据库
  LLM_UNAVAILABLE = 'LLM_UNAVAILABLE',   // 大模型不可用，系统自动回落规则模式
}

export const AI_ERROR_USER_MESSAGES: Record<AiErrorCode, (details?: string) => string> = {
  [AiErrorCode.METRIC_UNKNOWN]: (details) => 
    details ? `未识别指标「${details}」，请从标准指标目录中选择。` : '指标未收录在指标注册表中。',
  [AiErrorCode.CROSS_DOMAIN]: (details) => 
    details ? `「${details}」跨越了不同的数据事实域，已自动拆分为独立子查询。` : '跨事实域查询已安全隔离。',
  [AiErrorCode.INSUFFICIENT]: (details) => 
    details ? `数据样本量不足（${details}），已触发数据守卫阻断以防虚假外推。` : '历史样本过少，不足以生成高置信度预测。',
  [AiErrorCode.SCOPE_DENIED]: (details) => 
    details ? `当前角色无权查看「${details}」相关敏感经营数据。` : '当前角色无权访问该指标。',
  [AiErrorCode.UNVERIFIED]: (details) => 
    details ? `数值核验未通过（${details}），为防止幻觉，本结论已按契约拒答。` : '结论存在无法溯源的数值，已拒绝展示。',
  [AiErrorCode.LLM_UNAVAILABLE]: () => 
    '模型推理服务暂不可用，系统已无缝回退至确定性规则分析引擎。',
}

export class AiError extends Error {
  constructor(
    public readonly code: AiErrorCode,
    public readonly details?: string,
    public readonly httpStatus: number = 400
  ) {
    const userMsg = AI_ERROR_USER_MESSAGES[code](details)
    super(`[${code}] ${userMsg}`)
    this.name = 'AiError'
  }
}

// ---------------------------------------------------------------------------
// 5 类工程故障分类与自愈策略（参照 PraisonAI ARCHITECTURE.md §6）
// ---------------------------------------------------------------------------

export type FailureDomain = 'config' | 'dependency' | 'tool' | 'model' | 'infra'

export type RemediationStrategy =
  | 'abort_with_hint'
  | 'skip_degrade'
  | 'retry_backoff'
  | 'model_failover'
  | 'checkpoint_replay'

export interface ClassifiedFailure {
  domain: FailureDomain
  remediation: RemediationStrategy
  retryable: boolean
  aiCode?: AiErrorCode
  summary: string
  userHint: string
}

export function classifyFailure(err: unknown, stage?: string): ClassifiedFailure {
  const aiCode =
    err && typeof err === 'object' && 'code' in err && Object.values(AiErrorCode).includes((err as { code: AiErrorCode }).code)
      ? (err as { code: AiErrorCode }).code
      : undefined

  const rawMsg =
    err instanceof Error ? err.message : typeof err === 'string' ? err : String(err ?? 'Unknown error')
  const msg = rawMsg.toLowerCase()

  if (
    /postgres|postgresql|econnreset|deadlock|lock.?timeout|connection.?pool|connection terminated|socket hang up/.test(
      msg
    )
  ) {
    return {
      domain: 'infra',
      remediation: 'checkpoint_replay',
      retryable: true,
      aiCode,
      summary: rawMsg.slice(0, 240),
      userHint: '数据库连接池或底层基础设施出现短暂异常，支持从最近 Checkpoint 重放恢复。',
    }
  }

  if (
    aiCode === AiErrorCode.LLM_UNAVAILABLE ||
    /llm_unavailable|429|rate.?limit|quota|timed?\s?out|model.*fail|overloaded|502|503/.test(msg)
  ) {
    return {
      domain: 'model',
      remediation: 'model_failover',
      retryable: true,
      aiCode: aiCode || AiErrorCode.LLM_UNAVAILABLE,
      summary: rawMsg.slice(0, 240),
      userHint: '模型推理超时或限流，建议切换备用模型槽位或触发规则模式重放。',
    }
  }

  if (
    /401|token is invalid|unauthorized|api.?key|未配置|已停用|能力门禁|tenant_security_fail_closed/.test(msg)
  ) {
    return {
      domain: 'config',
      remediation: 'abort_with_hint',
      retryable: false,
      aiCode,
      summary: rawMsg.slice(0, 240),
      userHint: '请前往「系统设置 → AI 模型配置 / 外部 AI 服务」检查密钥、模型或 Agent 启停状态。',
    }
  }

  if (/openviking|weknora|econnrefused|enotfound|fetch failed|knowledge/.test(msg)) {
    return {
      domain: 'dependency',
      remediation: 'skip_degrade',
      retryable: true,
      aiCode,
      summary: rawMsg.slice(0, 240),
      userHint: '外部记忆或知识库服务暂不可达，已可降级为本地 PG 模式后重试。',
    }
  }

  if (
    aiCode === AiErrorCode.SCOPE_DENIED ||
    aiCode === AiErrorCode.METRIC_UNKNOWN ||
    aiCode === AiErrorCode.INSUFFICIENT ||
    aiCode === AiErrorCode.UNVERIFIED ||
    /guardrail|工具被拒绝|executor|doomloop|circular_plan|scope_denied|unverified|metric_unknown/.test(msg) ||
    stage === 'tool'
  ) {
    return {
      domain: 'tool',
      remediation: 'abort_with_hint',
      retryable: false,
      aiCode,
      summary: rawMsg.slice(0, 240),
      userHint: '受控工具权限、参数守卫或数字核验未通过，请调整提问范围、权限或重试参数。',
    }
  }

  return {
    domain: 'infra',
    remediation: 'checkpoint_replay',
    retryable: true,
    aiCode,
    summary: rawMsg.slice(0, 240),
    userHint: '运行基础设施出现短暂异常，支持从最近 Checkpoint 重放恢复。',
  }
}
