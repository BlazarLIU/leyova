/**
 * ai/run/subagents.ts — 6 个域 Subagent 的技能包与任务拆解（纯 TS，无 Python）
 *
 * 设计对齐 deer-flow：
 *   1. Lead Agent 只负责「拆什么、交给谁、给什么上下文」，不直接取数。
 *   2. 每个子任务有两种上下文传递模式：
 *      - isolated：只给子任务参数与域聚焦提示，最省 Token；
 *      - snapshot：附带主线程问题、意图、角色与失败约束，保证跨域回答不跑偏。
 *   3. 子任务仍走确定性规则规划器 + 受控工具，不引入自由 SQL。
 */

import type { DomainAgentKey } from './agent-router.js'

export type { DomainAgentKey }

export type SubagentContextMode = 'isolated' | 'snapshot'

export interface SubagentSpec {
  key: DomainAgentKey
  label: string
  /** 域聚焦提示，用于拼接子问题与系统角色 */
  focus: string
  /** 领域特征词 */
  hints: string[]
  /** 触发该域的指标/术语补充词，帮助 Schema Mapper 精确映射 */
  metricHints: string[]
}

export const SUBAGENT_SPECS: SubagentSpec[] = [
  {
    key: 'business_analyst',
    label: '经营分析',
    focus: '从整体经营大盘出发，聚焦目标达成、趋势与跨域对比',
    hints: ['经营', '大盘', '整体', '目标', '复盘', '趋势', '对比', '诊断', '表现'],
    metricHints: ['GMV', '销售额', '转化率', '订单量'],
  },
  {
    key: 'live_ops',
    label: '直播运营',
    focus: '聚焦场次执行、主播表现、停留互动与实时异常',
    hints: ['直播', '场次', '主播', '开播', '停留', '弹幕', '讲解', '直播间', 'gpm', '转粉', '闭流', '掉流'],
    metricHints: ['直播间', '场次', '主播', '停留时长', 'GPM', '互动率'],
  },
  {
    key: 'ads_ops',
    label: '投放优化',
    focus: '聚焦投放消耗、ROI、千川计划与素材效率',
    hints: ['投放', '广告', '千川', '巨量', '计划', '素材', 'roi', 'cpm', 'ctr', '出价', '预算', '消耗'],
    metricHints: ['投放消耗', 'ROI', '广告', '计划', '素材'],
  },
  {
    key: 'merchandising',
    label: '选品排品',
    focus: '聚焦货盘结构、商品动销、库存与价格带',
    hints: ['选品', '商品', 'sku', '上新', '动销', '库存', '价格带', '毛利', '品类', '爆款', '排品'],
    metricHints: ['商品', '选品', '库存', '毛利', '品类'],
  },
  {
    key: 'finance',
    label: '财务净利',
    focus: '聚焦净利口径、成本覆盖、结算与退款',
    hints: ['财务', '利润', '净利', '成本', '现金流', '回款', '发票', '税', '结算', '账期', '对账', '退款'],
    metricHints: ['净利润', '成本', '净利', '退款', '结算'],
  },
  {
    key: 'compliance_advisor',
    label: '合规风控',
    focus: '聚焦平台规则、违禁词、资质门槛与直播行为红线',
    hints: ['合规', '规则', '违禁', '处罚', '资质', '审核', '红线', '政策', '禁区', '违规'],
    metricHints: ['规则', '违禁词', '合规'],
  },
]

const SPEC_BY_KEY = new Map<DomainAgentKey, SubagentSpec>(
  SUBAGENT_SPECS.map((spec) => [spec.key, spec])
)

export function getSubagentSpec(key: DomainAgentKey): SubagentSpec {
  return SPEC_BY_KEY.get(key) || SUBAGENT_SPECS[0]
}

export interface DomainHit {
  key: DomainAgentKey
  label: string
  score: number
  hits: string[]
}

/**
 * 规则化域识别：命中越多越优先；没有任何命中时返回经营分析。
 */
export function routeQuestionDomains(question: string): DomainHit[] {
  const q = String(question || '').toLowerCase()
  const hits: DomainHit[] = []

  for (const spec of SUBAGENT_SPECS) {
    const matched: string[] = []
    for (const hint of spec.hints) {
      if (hint && q.includes(hint.toLowerCase())) matched.push(hint)
    }
    if (matched.length > 0) {
      hits.push({ key: spec.key, label: spec.label, score: matched.length, hits: matched })
    }
  }

  hits.sort((a, b) => b.score - a.score)
  return hits
}

export interface SubagentTask {
  domain: DomainAgentKey
  label: string
  /** 传给规则规划器的子问题 */
  subQuestion: string
  /** isolated = 只给子任务；snapshot = 附带主线程约束 */
  contextMode: SubagentContextMode
  /** snapshot 模式下注入的主线程摘要 */
  contextNote?: string
  /** 主线程中与任务相关的关键词，便于可解释展示 */
  matchedHits: string[]
}

export interface BuildSubagentTasksInput {
  question: string
  domains: DomainAgentKey[]
  /** 主线程摘要（意图、角色、原始问题） */
  snapshotSummary?: string
  /** 用户显式要求沿用上下文 */
  requiresContext?: boolean
}

/** 拼接子问题：保留原问题 + 域聚焦 + 指标补充，避免规则规划器只查 GMV */
export function buildSubQuestion(spec: SubagentSpec, question: string): string {
  const extra = spec.metricHints.filter((hint) => !question.includes(hint)).slice(0, 3)
  return `${spec.focus}。原问题：${question}${extra.length > 0 ? `；重点关注：${extra.join('、')}` : ''}`
}

export function buildSubagentTasks(input: BuildSubagentTasksInput): SubagentTask[] {
  const question = String(input.question || '').trim()
  const requiresContext = Boolean(input.requiresContext)
  const unique = Array.from(new Set(input.domains))

  return unique.map((key, index) => {
    const spec = getSubagentSpec(key)
    // 首个子任务默认 snapshot（需要主线程意图），其余 isolated；用户要求沿用上下文时全部 snapshot
    const contextMode: SubagentContextMode =
      requiresContext || index === 0 ? 'snapshot' : 'isolated'
    return {
      domain: key,
      label: spec.label,
      subQuestion: buildSubQuestion(spec, question),
      contextMode,
      contextNote: contextMode === 'snapshot' ? input.snapshotSummary : undefined,
      matchedHits: spec.hints.filter((hint) => question.toLowerCase().includes(hint.toLowerCase())).slice(0, 4),
    }
  })
}

/** 是否显式要求沿用主线程上下文（「刚才 / 上面 / 之前 / 接着说」） */
export function requiresConversationContext(question: string): boolean {
  return /刚才|刚刚|上面|之前|前面|接着|继续|基于|按照|沿用/.test(String(question || ''))
}
