/**
 * schedule-controller-insights.ts — AI 排班建议的中控维度评估
 *
 * 纯函数模块，不访问数据库，便于单元测试。
 * 统计口径：
 *   - 中控按归一化姓名聚合（users / operators 两套 id 体系通过姓名归一）。
 *   - 主播 × 中控协同至少 2 场才判定 good / bad，1 场仅展示并标记 unknown。
 *   - 负向协同（<= -10%）真实扣分，不隐藏差数据。
 */

export type ControllerSource = 'users' | 'operators' | 'history'
export type ControllerConfidence = 'high' | 'medium' | 'low' | 'none'
export type ControllerDataSource =
  | 'historical_pair'
  | 'historical_slot'
  | 'historical_overall'
  | 'availability_fallback'
  | 'none'
export type PairingStatus = 'good' | 'neutral' | 'bad' | 'unknown'

export interface ControllerCandidate {
  id: number | null
  name: string
  source: ControllerSource
}

export interface ControllerStats {
  controllerName: string
  sessions: number
  avgGmv: number
  avgOrders: number
  gmvPerHour: number
}

export interface PairStats {
  anchorId: number
  anchorName: string
  controllerName: string
  sessions: number
  avgGmv: number
  avgOrders: number
  gmvPerHour: number
}

export interface ControllerRecommendation {
  id: number | null
  name: string
  source: ControllerSource
  score: number
  confidence: ControllerConfidence
  dataSource: ControllerDataSource
  slotSessions: number
  slotAvgGmv: number
  overallSessions: number
  overallAvgGmv: number
  overallGmvPerHour: number
  pairSessions: number
  pairAvgGmv: number
  pairLiftPct: number | null
  pairingStatus: PairingStatus
  conflict: boolean
  conflictWarning: boolean
  reason: string
}

export interface ControllerAlternative {
  id: number | null
  name: string
  source: ControllerSource
  score: number
  pairSessions: number
  pairLiftPct: number | null
  pairingStatus: PairingStatus
}

export interface ControllerInsightsPair {
  anchorName: string
  controllerName: string
  sessions: number
  avgGmv: number
  anchorBaselineGmv: number
  liftPct: number
}

export interface ControllerInsights {
  dataAvailability: {
    controllerCount: number
    controllersWithHistory: number
    controllerSessionCount: number
    pairCount: number
    hasPairData: boolean
    hasSlotData: boolean
  }
  controllers: Array<{
    name: string
    source: string
    sessions: number
    avgGmv: number
    gmvPerHour: number
  }>
  bestPairs: ControllerInsightsPair[]
  worstPairs: ControllerInsightsPair[]
  notes: string
}

export interface SelectControllerInput {
  candidates: ControllerCandidate[]
  anchorId: number
  anchorBaselineGmv: number
  expectedGmv: number
  slotKey: string
  controllerSlotStats: Map<string, ControllerStats>
  controllerOverallStats: Map<string, ControllerStats>
  pairStats: Map<string, PairStats>
  assignedControllerNames: Set<string>
  conflictControllerNames: Set<string>
}

export interface SelectControllerResult {
  controller: ControllerRecommendation | null
  alternatives: ControllerAlternative[]
  controllerImpactPct: number | null
  expectedGmvAdjusted: number
  conflictWarning: boolean
}

export function normalizeControllerName(name: string | null | undefined): string {
  return String(name || '').trim().replace(/\s+/g, ' ')
}

export function controllerSlotKey(controllerName: string, slotKey: string): string {
  return `${normalizeControllerName(controllerName)}:${slotKey}`
}

export function controllerOverallKey(controllerName: string): string {
  return normalizeControllerName(controllerName)
}

export function anchorControllerPairKey(anchorId: number, controllerName: string): string {
  return `${anchorId}:${normalizeControllerName(controllerName)}`
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n))
}

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

function formatMoney(n: number): string {
  return `¥${Math.round(n).toLocaleString()}`
}

function formatSignedPct(n: number): string {
  const rounded = round1(n)
  return `${rounded > 0 ? '+' : ''}${rounded}%`
}

function calcPairLiftPct(pair: PairStats | undefined, anchorBaselineGmv: number): number | null {
  if (!pair || pair.sessions < 1 || !(anchorBaselineGmv > 0)) return null
  return round1((pair.avgGmv / anchorBaselineGmv - 1) * 100)
}

function resolvePairingStatus(pairSessions: number, liftPct: number | null): PairingStatus {
  if (pairSessions < 2 || liftPct == null) return 'unknown'
  if (liftPct >= 10) return 'good'
  if (liftPct <= -10) return 'bad'
  return 'neutral'
}

export function scoreControllerCandidate(input: {
  candidate: ControllerCandidate
  controllerSlot?: ControllerStats
  controllerOverall?: ControllerStats
  pair?: PairStats
  anchorBaselineGmv: number
  maxSlotAvgGmv: number
  maxOverallAvgGmv: number
  alreadyAssignedInBatch: boolean
  hasAnyAlternative: boolean
  conflict: boolean
}): ControllerRecommendation {
  const {
    candidate,
    controllerSlot,
    controllerOverall,
    pair,
    anchorBaselineGmv,
    maxSlotAvgGmv,
    maxOverallAvgGmv,
    alreadyAssignedInBatch,
    hasAnyAlternative,
    conflict,
  } = input

  const name = normalizeControllerName(candidate.name)
  const slotSessions = controllerSlot?.sessions || 0
  const slotAvgGmv = controllerSlot?.avgGmv || 0
  const overallSessions = controllerOverall?.sessions || 0
  const overallAvgGmv = controllerOverall?.avgGmv || 0
  const overallGmvPerHour = controllerOverall?.gmvPerHour || 0
  const pairSessions = pair?.sessions || 0
  const pairAvgGmv = pair?.avgGmv || 0
  const pairLiftPct = calcPairLiftPct(pair, anchorBaselineGmv)
  const pairingStatus = resolvePairingStatus(pairSessions, pairLiftPct)

  const hasAnyHistory = slotSessions > 0 || overallSessions > 0 || pairSessions > 0

  let score: number
  let confidence: ControllerConfidence
  let dataSource: ControllerDataSource
  let reason: string

  if (!hasAnyHistory) {
    score = 60
    confidence = 'low'
    dataSource = 'availability_fallback'
    reason = '暂无历史协同数据，按可用性均衡推荐；建议在排班中记录中控以积累评估样本'
  } else {
    let performanceScore = 50
    if (slotSessions > 0 && maxSlotAvgGmv > 0) {
      performanceScore = (slotAvgGmv / maxSlotAvgGmv) * 100
    } else if (overallSessions > 0 && maxOverallAvgGmv > 0) {
      performanceScore = (overallAvgGmv / maxOverallAvgGmv) * 100
    }

    const synergyScore =
      pairSessions >= 2 && pairLiftPct != null ? clamp(50 + pairLiftPct, 0, 100) : 50
    const experienceScore = Math.min(overallSessions / 10, 1) * 100

    let rawScore = performanceScore * 0.5 + synergyScore * 0.3 + experienceScore * 0.2
    if (pairingStatus === 'bad') rawScore = Math.max(0, rawScore - 15)
    if (alreadyAssignedInBatch && hasAnyAlternative) rawScore = Math.max(0, rawScore - 8)

    score = Math.round(clamp(rawScore, 0, 100))

    if ((pairSessions >= 2 && slotSessions >= 3) || overallSessions >= 5) {
      confidence = 'high'
    } else if (pairSessions >= 1 || slotSessions >= 1 || overallSessions >= 1) {
      confidence = 'medium'
    } else {
      confidence = 'low'
    }

    if (pairSessions >= 2 && pairLiftPct != null) {
      dataSource = 'historical_pair'
    } else if (slotSessions >= 1) {
      dataSource = 'historical_slot'
    } else if (overallSessions >= 1) {
      dataSource = 'historical_overall'
    } else {
      dataSource = 'availability_fallback'
    }

    if (pairSessions >= 2 && pairLiftPct != null) {
      const base = `历史协同 ${pairSessions} 场，协同场均 GMV ${formatMoney(pairAvgGmv)}，较主播基线 ${formatSignedPct(pairLiftPct)}`
      if (pairingStatus === 'bad') {
        reason = `${base}，协同表现偏弱，已降低匹配分`
      } else if (pairingStatus === 'good') {
        reason = `${base}，协同表现良好`
      } else {
        reason = base
      }
    } else if (pairSessions === 1 && pairLiftPct != null) {
      reason = `历史仅协同 1 场（场均 GMV ${formatMoney(pairAvgGmv)}，较主播基线 ${formatSignedPct(pairLiftPct)}），样本不足，暂不判定协同好坏`
    } else if (slotSessions >= 1) {
      reason = `该时段历史 ${slotSessions} 场，场均 GMV ${formatMoney(slotAvgGmv)}，暂无与该主播的协同样本`
    } else {
      reason = `整体历史 ${overallSessions} 场，场均 GMV ${formatMoney(overallAvgGmv)}，暂无该时段及协同样本`
    }
  }

  if (conflict) {
    reason = `${reason}；目标日期该时段已有排班冲突`
  }

  return {
    id: candidate.id,
    name,
    source: candidate.source,
    score,
    confidence,
    dataSource,
    slotSessions,
    slotAvgGmv: Math.round(slotAvgGmv),
    overallSessions,
    overallAvgGmv: Math.round(overallAvgGmv),
    overallGmvPerHour: Math.round(overallGmvPerHour),
    pairSessions,
    pairAvgGmv: Math.round(pairAvgGmv),
    pairLiftPct,
    pairingStatus,
    conflict,
    conflictWarning: false,
    reason,
  }
}

export function selectControllerForSlot(input: SelectControllerInput): SelectControllerResult {
  const { candidates, anchorId, anchorBaselineGmv, expectedGmv } = input
  if (!candidates || candidates.length === 0) {
    return {
      controller: null,
      alternatives: [],
      controllerImpactPct: null,
      expectedGmvAdjusted: expectedGmv,
      conflictWarning: false,
    }
  }

  // 候选按归一化姓名去重（保留传入顺序，调用方已按 users > operators > history 排序）
  const uniqueCandidates: ControllerCandidate[] = []
  const seen = new Set<string>()
  for (const c of candidates) {
    const name = normalizeControllerName(c.name)
    if (!name || seen.has(name)) continue
    seen.add(name)
    uniqueCandidates.push({ ...c, name })
  }
  if (uniqueCandidates.length === 0) {
    return {
      controller: null,
      alternatives: [],
      controllerImpactPct: null,
      expectedGmvAdjusted: expectedGmv,
      conflictWarning: false,
    }
  }

  let maxSlotAvgGmv = 0
  let maxOverallAvgGmv = 0
  for (const c of uniqueCandidates) {
    const slotStat = input.controllerSlotStats.get(controllerSlotKey(c.name, input.slotKey))
    const overallStat = input.controllerOverallStats.get(controllerOverallKey(c.name))
    if (slotStat && slotStat.sessions > 0) maxSlotAvgGmv = Math.max(maxSlotAvgGmv, slotStat.avgGmv)
    if (overallStat && overallStat.sessions > 0) {
      maxOverallAvgGmv = Math.max(maxOverallAvgGmv, overallStat.avgGmv)
    }
  }

  const scored = uniqueCandidates.map((candidate) => {
    const name = candidate.name
    const controllerSlot = input.controllerSlotStats.get(controllerSlotKey(name, input.slotKey))
    const controllerOverall = input.controllerOverallStats.get(controllerOverallKey(name))
    const pair = input.pairStats.get(anchorControllerPairKey(anchorId, name))
    const rec = scoreControllerCandidate({
      candidate,
      controllerSlot,
      controllerOverall,
      pair,
      anchorBaselineGmv,
      maxSlotAvgGmv,
      maxOverallAvgGmv,
      alreadyAssignedInBatch: input.assignedControllerNames.has(name),
      hasAnyAlternative: uniqueCandidates.length > 1,
      conflict: input.conflictControllerNames.has(name),
    })
    return rec
  })

  // 冲突优先排除；全部冲突时仍返回最高分并标记 conflictWarning
  const nonConflict = scored.filter((c) => !c.conflict)
  const conflictWarning = nonConflict.length === 0
  const pool = nonConflict.length > 0 ? nonConflict : scored

  pool.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    if (b.overallSessions !== a.overallSessions) return b.overallSessions - a.overallSessions
    return a.name.localeCompare(b.name, 'zh-CN')
  })

  const best = { ...pool[0], conflictWarning }
  const alternatives: ControllerAlternative[] = pool.slice(1, 4).map((c) => ({
    id: c.id,
    name: c.name,
    source: c.source,
    score: c.score,
    pairSessions: c.pairSessions,
    pairLiftPct: c.pairLiftPct,
    pairingStatus: c.pairingStatus,
  }))

  const controllerImpactPct =
    best.pairSessions >= 2 && best.pairLiftPct != null
      ? clamp(Math.round(best.pairLiftPct), -20, 20)
      : null
  const expectedGmvAdjusted =
    controllerImpactPct != null
      ? Math.round(expectedGmv * (1 + controllerImpactPct / 100))
      : expectedGmv

  return {
    controller: best,
    alternatives,
    controllerImpactPct,
    expectedGmvAdjusted,
    conflictWarning,
  }
}

export function buildControllerInsights(input: {
  candidates: ControllerCandidate[]
  controllerOverallStats: Map<string, ControllerStats>
  pairStats: PairStats[]
  anchorBaselineMap: Map<number, number>
  controllerSessionCount?: number
  hasSlotData?: boolean
}): ControllerInsights {
  const { candidates, controllerOverallStats, pairStats, anchorBaselineMap } = input

  const controllers = candidates
    .map((c) => {
      const name = normalizeControllerName(c.name)
      const stat = controllerOverallStats.get(name)
      return {
        name,
        source: c.source as string,
        sessions: stat?.sessions || 0,
        avgGmv: Math.round(stat?.avgGmv || 0),
        gmvPerHour: Math.round(stat?.gmvPerHour || 0),
      }
    })
    .filter((c) => c.sessions > 0)
    .sort((a, b) => b.sessions - a.sessions || b.avgGmv - a.avgGmv || a.name.localeCompare(b.name, 'zh-CN'))
    .slice(0, 10)

  const controllersWithHistory = candidates.filter((c) => {
    const stat = controllerOverallStats.get(normalizeControllerName(c.name))
    return Boolean(stat && stat.sessions > 0)
  }).length

  const pairInsightsAll: ControllerInsightsPair[] = pairStats
    .filter((p) => p.sessions >= 1)
    .map((p) => {
      const baseline = anchorBaselineMap.get(p.anchorId) || 0
      const liftPct = baseline > 0 ? round1((p.avgGmv / baseline - 1) * 100) : 0
      return {
        anchorName: p.anchorName,
        controllerName: normalizeControllerName(p.controllerName),
        sessions: p.sessions,
        avgGmv: Math.round(p.avgGmv),
        anchorBaselineGmv: Math.round(baseline),
        liftPct,
      }
    })

  const reliablePairs = pairInsightsAll.filter((p) => p.sessions >= 2)
  const bestPairs = [...reliablePairs].sort((a, b) => b.liftPct - a.liftPct).slice(0, 5)

  const negativePairs = reliablePairs.filter((p) => p.liftPct < 0)
  const worstSource = negativePairs.length > 0 ? negativePairs : reliablePairs
  const worstPairs = [...worstSource].sort((a, b) => a.liftPct - b.liftPct).slice(0, 5)

  const controllerSessionCount =
    input.controllerSessionCount !== undefined
      ? input.controllerSessionCount
      : Array.from(controllerOverallStats.values()).reduce((sum, s) => sum + s.sessions, 0)

  const hasPairData = reliablePairs.length > 0
  const notesParts: string[] = []
  if (reliablePairs.length === 0) {
    notesParts.push('当前没有协同场次 ≥ 2 的主播 × 中控组合，暂不输出好坏协同结论')
  } else if (negativePairs.length === 0) {
    notesParts.push('未发现明显负向协同（协同增益 ≤ -10% 且样本 ≥ 2 场）')
  }
  notesParts.push('协同结论要求主播 × 中控至少 2 场历史；负向协同会真实扣分')

  return {
    dataAvailability: {
      controllerCount: candidates.length,
      controllersWithHistory,
      controllerSessionCount,
      pairCount: pairStats.length,
      hasPairData,
      hasSlotData: Boolean(input.hasSlotData),
    },
    controllers,
    bestPairs,
    worstPairs,
    notes: notesParts.join('；'),
  }
}
