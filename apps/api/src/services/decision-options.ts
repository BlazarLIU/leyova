/**
 * decision-options.ts — Decision Studio 五类方案生成器（Wave 2）
 *
 * 规则：
 *   1. 每个场景产出 2~4 个可比方案，且必须包含「不做」；
 *   2. 数值只由上下文中的真实证据推导，缺失即 null + NOT_EVALUABLE，绝不补假数；
 *   3. 方案生成只做「草案」，选定必须由人工 select_option 写入；
 *   4. 排班 / 话术 / 合规类场景豁免经营性成本门禁（见 GATE_EXEMPT_SCENES）。
 */

import type { RiskLevel } from './decision-cases.js'

export type StudioScene = 'schedule' | 'assortment' | 'script' | 'ads' | 'compliance'
export type OptionStrategy = 'aggressive_growth' | 'steady_profit' | 'low_cost_test' | 'no_action'
export type EvidenceGrade = 'PASS' | 'FAIL' | 'NOT_EVALUABLE'

export const SCENE_LABEL: Record<StudioScene, string> = {
  schedule: '排班',
  assortment: '排品',
  script: '提词话术',
  ads: '投放',
  compliance: '合规',
}

/** 场景 → 决策案 scene_key（与 decision-cases.ts 的豁免判断对齐） */
export const SCENE_KEY: Record<StudioScene, string> = {
  schedule: 'SCENE-SCHEDULE',
  assortment: 'SCENE-ASSORTMENT',
  script: 'SCENE-SCRIPT',
  ads: 'SCENE-ADS',
  compliance: 'SCENE-COMPLIANCE',
}

/** 无需广告费/单位成本即可推进提案与审批的场景 */
export const GATE_EXEMPT_SCENES = new Set<string>([
  SCENE_KEY.schedule,
  SCENE_KEY.script,
  SCENE_KEY.compliance,
])

export interface StudioEvidence {
  metricCode: string
  metricName?: string
  value: number | null
  unit?: string
  timeWindow?: string
  source?: string
  qualityStatus?: EvidenceGrade
}

export interface StudioContextInput {
  scene: StudioScene
  sessionId?: number | null
  date?: string | null
  targetGmv?: number | null
  actualGmv?: number | null
  orders?: number | null
  aov?: number | null
  views?: number | null
  refundRate?: number | null
  adCost?: number | null
  budgetCap?: number | null
  roas?: number | null
  evidence?: StudioEvidence[]
  constraints?: Record<string, unknown>
  /** 回写目标（排班 roomId/anchorId/planDate；排品 sessionId/productId/businessDate；提词 content） */
  writeback?: Record<string, unknown>
}

export interface StudioOptionImpact {
  metricCode: string
  from: number | null
  to: number | null
  unit: string
  /** null 表示不可定量 */
  delta: number | null
  basis: string
}

export interface StudioOption {
  key: string
  label: string
  strategy: OptionStrategy
  pros: string
  cons: string
  riskLevel: RiskLevel
  /** 执行成本（元）；null = 缺数据不可评估 */
  executionCost: number | null
  executionEffort: 'LOW' | 'MEDIUM' | 'HIGH'
  reversibility: 'HIGH' | 'MEDIUM' | 'LOW'
  evidenceGrade: EvidenceGrade
  expectedImpact: StudioOptionImpact
  /** 仅作为建议，选定必须由人工 select_option 完成 */
  recommended: boolean
  writeback?: Record<string, unknown>
}

export interface DecisionMatrixRow {
  optionKey: string
  label: string
  expectedGmvDelta: number | null
  expectedNetProfitDelta: number | null
  executionCost: number | null
  riskLevel: RiskLevel
  reversibility: 'HIGH' | 'MEDIUM' | 'LOW'
  executionEffort: 'LOW' | 'MEDIUM' | 'HIGH'
  evidenceGrade: EvidenceGrade
  /** 综合推荐分（0-100）；关键数值缺失时为 null */
  score: number | null
}

export interface StudioGeneration {
  scene: StudioScene
  sceneKey: string
  title: string
  problemStatement: string
  options: StudioOption[]
  matrix: DecisionMatrixRow[]
  gate: EvidenceGrade
  gateExempt: boolean
  recommendedOptionKey: string | null
  evidence: StudioEvidence[]
  missing: string[]
}

const round2 = (n: number) => Math.round(n * 100) / 100
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function gapOf(input: StudioContextInput): number | null {
  if (!isNum(input.targetGmv) || !isNum(input.actualGmv)) return null
  return round2(input.targetGmv - input.actualGmv)
}

function gapRatio(input: StudioContextInput): number | null {
  if (!isNum(input.targetGmv) || input.targetGmv <= 0) return null
  const gap = gapOf(input)
  if (gap == null) return null
  return Math.max(0, Math.min(1, gap / input.targetGmv))
}

/** 由目标缺口或实际值按比例推导某方案的目标值；无基准返回 null */
function targetFromGap(input: StudioContextInput, share: number): number | null {
  const gap = gapOf(input)
  if (gap == null) return null
  return round2(Math.max(input.actualGmv!, input.actualGmv! + gap * share))
}

function impact(
  metricCode: string,
  from: number | null,
  to: number | null,
  unit: string,
  basis: string,
): StudioOptionImpact {
  const delta = from != null && to != null ? round2(to - from) : null
  return { metricCode, from, to, unit, delta, basis }
}

function noActionOption(scene: StudioScene): StudioOption {
  const consByScene: Record<StudioScene, string> = {
    schedule: '目标缺口不会被修复，下场仍需面对同样的排班缺口',
    assortment: '货盘结构不调整，引流与利润款失衡会延续',
    script: '话术风险与转化短板保留，合规隐患持续存在',
    ads: '投放效率不改善，预算继续按低效结构消耗',
    compliance: '违规风险持续暴露，可能触发平台处罚',
  }
  return {
    key: 'no_action',
    label: '不做（维持现状，接受该差额）',
    strategy: 'no_action',
    pros: '零执行成本、零执行风险',
    cons: consByScene[scene],
    riskLevel: 'R0',
    executionCost: 0,
    executionEffort: 'LOW',
    reversibility: 'HIGH',
    evidenceGrade: 'PASS',
    expectedImpact: impact('gmv', null, null, 'CNY', '维持现状，无新增动作'),
    recommended: false,
  }
}

function buildSchedule(input: StudioContextInput): StudioOption[] {
  const actual = isNum(input.actualGmv) ? input.actualGmv : null
  const wb = input.writeback || {}
  return [
    {
      key: 'schedule_aggressive',
      label: '加播黄金时段（延长/新增 1 场）',
      strategy: 'aggressive_growth',
      pros: '直接补足目标缺口，抢占晚间流量高峰',
      cons: '人力与投流同步加码，边际收益可能递减',
      riskLevel: 'R3',
      executionCost: isNum(input.adCost) ? round2(input.adCost * 0.2) : null,
      executionEffort: 'HIGH',
      reversibility: 'MEDIUM',
      evidenceGrade: actual != null ? 'PASS' : 'NOT_EVALUABLE',
      expectedImpact: impact('gmv', actual, targetFromGap(input, 0.6), 'CNY', '按目标缺口 60% 由加播承接（确定性分解）'),
      recommended: false,
      writeback: wb,
    },
    {
      key: 'schedule_steady',
      label: '优化现有场次结构（不增加总时长）',
      strategy: 'steady_profit',
      pros: '零新增人力成本，优先修复转化与客单',
      cons: '增量有限，需精细调整货盘与话术配合',
      riskLevel: 'R2',
      executionCost: 0,
      executionEffort: 'MEDIUM',
      reversibility: 'HIGH',
      evidenceGrade: actual != null ? 'PASS' : 'NOT_EVALUABLE',
      expectedImpact: impact('gmv', actual, targetFromGap(input, 0.35), 'CNY', '按目标缺口 35% 由场次结构优化承接'),
      recommended: false,
      writeback: wb,
    },
    {
      key: 'schedule_low_cost_test',
      label: '低成本单场测试（1 场验证）',
      strategy: 'low_cost_test',
      pros: '成本最低、可快速验证排班假设',
      cons: '覆盖样本少，结论需复测确认',
      riskLevel: 'R1',
      executionCost: 0,
      executionEffort: 'LOW',
      reversibility: 'HIGH',
      evidenceGrade: actual != null ? 'PASS' : 'NOT_EVALUABLE',
      expectedImpact: impact('gmv', actual, targetFromGap(input, 0.2), 'CNY', '按目标缺口 20% 做单场验证'),
      recommended: false,
      writeback: wb,
    },
    noActionOption('schedule'),
  ]
}

function buildAssortment(input: StudioContextInput): StudioOption[] {
  const actual = isNum(input.actualGmv) ? input.actualGmv : null
  const wb = input.writeback || {}
  const pct = (r: number) => (actual == null ? null : round2(actual * (1 + r)))
  return [
    {
      key: 'assortment_aggressive',
      label: '扩充引流款 + 利润款双组合',
      strategy: 'aggressive_growth',
      pros: '快速放大进房承接与成交规模',
      cons: '备货与库存压力上升，退款率可能被放大',
      riskLevel: 'R3',
      executionCost: null,
      executionEffort: 'HIGH',
      reversibility: 'MEDIUM',
      evidenceGrade: actual != null ? 'PASS' : 'NOT_EVALUABLE',
      expectedImpact: impact('gmv', actual, pct(0.06), 'CNY', '基于当前成交规模的确定性 +6% 货盘组合假设'),
      recommended: false,
      writeback: wb,
    },
    {
      key: 'assortment_steady',
      label: '提升利润款占比（结构优化）',
      strategy: 'steady_profit',
      pros: '不改库存总量，改善毛利结构',
      cons: '引流能力可能减弱，需监控进房转化',
      riskLevel: 'R2',
      executionCost: 0,
      executionEffort: 'MEDIUM',
      reversibility: 'HIGH',
      evidenceGrade: actual != null ? 'PASS' : 'NOT_EVALUABLE',
      expectedImpact: impact('gmv', actual, pct(0.02), 'CNY', '结构优化小幅提升成交，重点在净利'),
      recommended: false,
      writeback: wb,
    },
    {
      key: 'assortment_low_cost_test',
      label: 'A/B 测试 2 款新品',
      strategy: 'low_cost_test',
      pros: '低成本获取真实转化数据',
      cons: '单场样本有限，需要多场复测',
      riskLevel: 'R1',
      executionCost: null,
      executionEffort: 'LOW',
      reversibility: 'HIGH',
      evidenceGrade: actual != null ? 'PASS' : 'NOT_EVALUABLE',
      expectedImpact: impact('gmv', actual, pct(0.01), 'CNY', '仅测试 2 款商品的 +1% 增量假设'),
      recommended: false,
      writeback: wb,
    },
    noActionOption('assortment'),
  ]
}

function buildScript(input: StudioContextInput): StudioOption[] {
  const wb = input.writeback || {}
  const basis = '话术类决策不做 GMV 定量承诺，交付物为可执行话术卡'
  return [
    {
      key: 'script_aggressive',
      label: '重写开场与逼单话术（全量替换）',
      strategy: 'aggressive_growth',
      pros: '最大化抓住开场流量与成交窗口',
      cons: '主播需要重新适应，存在执行偏差',
      riskLevel: 'R2',
      executionCost: 0,
      executionEffort: 'HIGH',
      reversibility: 'MEDIUM',
      evidenceGrade: 'NOT_EVALUABLE',
      expectedImpact: impact('script_quality', null, null, '', basis),
      recommended: false,
      writeback: wb,
    },
    {
      key: 'script_steady',
      label: '合规改写高风险话术 + 主播培训',
      strategy: 'steady_profit',
      pros: '消除违禁词风险，保持原有节奏',
      cons: '转化提升有限，需要培训时间',
      riskLevel: 'R1',
      executionCost: 0,
      executionEffort: 'MEDIUM',
      reversibility: 'HIGH',
      evidenceGrade: 'NOT_EVALUABLE',
      expectedImpact: impact('script_compliance', null, null, '', basis),
      recommended: false,
      writeback: wb,
    },
    {
      key: 'script_low_cost_test',
      label: '仅替换 5 句高风险话术',
      strategy: 'low_cost_test',
      pros: '改动最小，可当日上线验证',
      cons: '覆盖范围有限，其余话术风险仍在',
      riskLevel: 'R1',
      executionCost: 0,
      executionEffort: 'LOW',
      reversibility: 'HIGH',
      evidenceGrade: 'NOT_EVALUABLE',
      expectedImpact: impact('script_compliance', null, null, '', basis),
      recommended: false,
      writeback: wb,
    },
    noActionOption('script'),
  ]
}

function buildAds(input: StudioContextInput): StudioOption[] {
  const spend = isNum(input.adCost) ? input.adCost : null
  const cap = isNum(input.budgetCap) ? input.budgetCap : null
  const roas = isNum(input.roas) ? input.roas : null
  const wb = input.writeback || {}
  const roiDelta = (ratio: number) =>
    spend == null || roas == null ? null : round2(spend * ratio * roas)
  return [
    {
      key: 'ads_aggressive',
      label: '追加 20% 预算抢量',
      strategy: 'aggressive_growth',
      pros: '在 ROI 健康时放大成交规模',
      cons: 'cap 受限时可能挤压其他计划，ROI 会下滑',
      riskLevel: 'R3',
      executionCost: spend == null ? null : round2(spend * 0.2),
      executionEffort: 'MEDIUM',
      reversibility: 'MEDIUM',
      evidenceGrade: spend != null && roas != null ? 'PASS' : 'NOT_EVALUABLE',
      expectedImpact: impact('gmv', spend == null || roas == null ? null : round2(spend * roas),
        roiDelta(0.2) == null ? null : round2(spend! * roas! * 1.2), 'CNY',
        cap == null ? '缺少预算上限，成本门禁不可评估' : `预算上限 ${cap} 元内按 +20% 测算`),
      recommended: false,
      writeback: wb,
    },
    {
      key: 'ads_steady',
      label: '预算持平，优化 ROI 结构',
      strategy: 'steady_profit',
      pros: '不增加现金投入，改善投产比',
      cons: '增量有限，依赖计划调优能力',
      riskLevel: 'R2',
      executionCost: 0,
      executionEffort: 'MEDIUM',
      reversibility: 'HIGH',
      evidenceGrade: spend != null && roas != null ? 'PASS' : 'NOT_EVALUABLE',
      expectedImpact: impact('gmv', spend == null || roas == null ? null : round2(spend * roas),
        roiDelta(0.1) == null ? null : round2(spend! * roas! * 1.1), 'CNY',
        '预算不变，按 ROI +10% 的确定性目标测算'),
      recommended: false,
      writeback: wb,
    },
    {
      key: 'ads_low_cost_test',
      label: '10% 预算小额测试新计划',
      strategy: 'low_cost_test',
      pros: '用小额预算验证新素材与人群',
      cons: '测试期数据波动大，需要至少 3 天观察',
      riskLevel: 'R1',
      executionCost: spend == null ? null : round2(spend * 0.1),
      executionEffort: 'LOW',
      reversibility: 'HIGH',
      evidenceGrade: spend != null && roas != null ? 'PASS' : 'NOT_EVALUABLE',
      expectedImpact: impact('gmv', spend == null || roas == null ? null : round2(spend * roas),
        roiDelta(0.1) == null ? null : round2(spend! * roas! + spend! * 0.1 * roas!), 'CNY',
        '按 10% 预算小额测试的增量测算'),
      recommended: false,
      writeback: wb,
    },
    noActionOption('ads'),
  ]
}

function buildCompliance(input: StudioContextInput): StudioOption[] {
  const wb = input.writeback || {}
  const basis = '合规决策以风险消除为交付，不做 GMV 定量承诺'
  return [
    {
      key: 'compliance_aggressive',
      label: '全面下架整改涉险商品与话术',
      strategy: 'aggressive_growth',
      pros: '彻底消除违规暴露面',
      cons: '短期成交与货盘受损，需重新上架审核',
      riskLevel: 'R3',
      executionCost: 0,
      executionEffort: 'HIGH',
      reversibility: 'LOW',
      evidenceGrade: 'NOT_EVALUABLE',
      expectedImpact: impact('compliance_risk', null, null, '', basis),
      recommended: false,
      writeback: wb,
    },
    {
      key: 'compliance_steady',
      label: '逐条替换违禁词并组织培训',
      strategy: 'steady_profit',
      pros: '在保持经营的前提下消除主要风险',
      cons: '需要逐条核对，落地周期略长',
      riskLevel: 'R2',
      executionCost: 0,
      executionEffort: 'MEDIUM',
      reversibility: 'HIGH',
      evidenceGrade: 'NOT_EVALUABLE',
      expectedImpact: impact('compliance_risk', null, null, '', basis),
      recommended: false,
      writeback: wb,
    },
    {
      key: 'compliance_low_cost_test',
      label: '仅停用高风险话术（当日生效）',
      strategy: 'low_cost_test',
      pros: '当日可执行，风险暴露快速下降',
      cons: '非话术类风险（资质/素材）仍未覆盖',
      riskLevel: 'R1',
      executionCost: 0,
      executionEffort: 'LOW',
      reversibility: 'HIGH',
      evidenceGrade: 'NOT_EVALUABLE',
      expectedImpact: impact('compliance_risk', null, null, '', basis),
      recommended: false,
      writeback: wb,
    },
    noActionOption('compliance'),
  ]
}

const BUILDERS: Record<StudioScene, (input: StudioContextInput) => StudioOption[]> = {
  schedule: buildSchedule,
  assortment: buildAssortment,
  script: buildScript,
  ads: buildAds,
  compliance: buildCompliance,
}

const RISK_SCORE: Record<RiskLevel, number> = { R0: 100, R1: 85, R2: 65, R3: 40, R4: 10 }
const EFFORT_SCORE = { LOW: 100, MEDIUM: 70, HIGH: 40 } as const
const REVERSIBILITY_SCORE = { HIGH: 100, MEDIUM: 70, LOW: 40 } as const

/** 推荐分：收益（GMV 增量 / 目标缺口）与风险/成本/可逆性加权；数值缺失 → null */
function scoreOption(option: StudioOption, gap: number | null): number | null {
  if (option.strategy === 'no_action') return 0
  if (option.expectedImpact.delta == null || gap == null || gap <= 0) return null
  const gain = Math.max(0, Math.min(1, option.expectedImpact.delta / gap))
  const score =
    gain * 45 +
    (RISK_SCORE[option.riskLevel] / 100) * 25 +
    (REVERSIBILITY_SCORE[option.reversibility] / 100) * 20 +
    (EFFORT_SCORE[option.executionEffort] / 100) * 10
  return Math.round(score * 10) / 10
}

export function buildDecisionMatrix(options: StudioOption[], gap: number | null): DecisionMatrixRow[] {
  return options.map((o) => {
    const net = o.expectedImpact.metricCode === 'gmv' ? o.expectedImpact.delta : null
    return {
      optionKey: o.key,
      label: o.label,
      expectedGmvDelta: o.expectedImpact.metricCode === 'gmv' ? o.expectedImpact.delta : null,
      expectedNetProfitDelta: net,
      executionCost: o.executionCost,
      riskLevel: o.riskLevel,
      reversibility: o.reversibility,
      executionEffort: o.executionEffort,
      evidenceGrade: o.evidenceGrade,
      score: scoreOption(o, gap),
    }
  })
}

function deriveGate(evidence: StudioEvidence[], scene: StudioScene): EvidenceGrade {
  if (scene === 'script' || scene === 'compliance') return 'NOT_EVALUABLE'
  if (evidence.length === 0) return 'NOT_EVALUABLE'
  if (evidence.some((e) => e.qualityStatus === 'FAIL')) return 'FAIL'
  if (evidence.every((e) => e.qualityStatus === 'PASS')) return 'PASS'
  return 'NOT_EVALUABLE'
}

function statementFor(scene: StudioScene, input: StudioContextInput, gap: number | null): string {
  const scope = input.date ? `（${input.date}）` : ''
  const gapText = gap == null ? '目标或实际成交缺失，无法定量测算缺口' : `目标缺口 ¥${gap}`
  const base: Record<StudioScene, string> = {
    schedule: `当前场次${scope}排班需要决策：${gapText}，需在「加播 / 结构优化 / 单场测试 / 不做」之间比选。`,
    assortment: `当前货盘${scope}需要决策：${gapText}，需在「扩品组合 / 利润款结构 / A/B 测试 / 不做」之间比选。`,
    script: `当前提词话术${scope}需要决策：需在「全量重写 / 合规改写 / 单点替换 / 不做」之间比选。`,
    ads: `当前投放${scope}需要决策：${gapText}，需在「追加预算 / ROI 优化 / 小额测试 / 不做」之间比选。`,
    compliance: `当前合规风险${scope}需要决策：需在「全面整改 / 逐条替换 / 停用高风险话术 / 不做」之间比选。`,
  }
  return base[scene]
}

/** 五类场景生成器入口（纯函数，不触库） */
export function generateScenarioOptions(input: StudioContextInput): StudioGeneration {
  const builder = BUILDERS[input.scene]
  if (!builder) throw new Error(`未知决策场景 ${String(input.scene)}`)
  const gap = gapOf(input)
  const options = builder(input)
  const matrix = buildDecisionMatrix(options, gap)
  const scorable = matrix.filter((r) => r.score != null && r.optionKey !== 'no_action')
  scorable.sort((a, b) => (b.score || 0) - (a.score || 0))
  const recommendedOptionKey = scorable[0]?.optionKey ?? null
  for (const o of options) o.recommended = o.key === recommendedOptionKey

  const evidence = Array.isArray(input.evidence) ? input.evidence : []
  const gate = deriveGate(evidence, input.scene)
  const missing: string[] = []
  if (!isNum(input.targetGmv)) missing.push('目标 GMV')
  if (!isNum(input.actualGmv)) missing.push('实际 GMV')
  if (input.scene === 'ads') {
    if (!isNum(input.adCost)) missing.push('广告消耗')
    if (!isNum(input.budgetCap)) missing.push('预算上限')
    if (!isNum(input.roas)) missing.push('ROAS')
  }
  if (input.scene === 'assortment' && !isNum(input.aov)) missing.push('客单价')

  return {
    scene: input.scene,
    sceneKey: SCENE_KEY[input.scene],
    title: `${SCENE_LABEL[input.scene]}决策：${statementFor(input.scene, input, gap).slice(0, 40)}`,
    problemStatement: statementFor(input.scene, input, gap),
    options,
    matrix,
    gate,
    gateExempt: GATE_EXEMPT_SCENES.has(SCENE_KEY[input.scene]),
    recommendedOptionKey,
    evidence,
    missing,
  }
}

/** 生成结果 → decision_cases 的 options 结构（保留矩阵字段，供前端与回写使用） */
export function optionsForCase(generation: StudioGeneration) {
  return generation.options.map((o) => ({
    key: o.key,
    label: o.label,
    pros: o.pros,
    cons: o.cons,
    riskLevel: o.riskLevel,
    strategy: o.strategy,
    executionCost: o.executionCost,
    executionEffort: o.executionEffort,
    reversibility: o.reversibility,
    evidenceGrade: o.evidenceGrade,
    expectedImpact: o.expectedImpact,
    recommended: o.recommended,
    writeback: o.writeback,
  }))
}
