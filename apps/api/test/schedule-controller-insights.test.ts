import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  anchorControllerPairKey,
  buildControllerInsights,
  controllerOverallKey,
  controllerSlotKey,
  normalizeControllerName,
  scoreControllerCandidate,
  selectControllerForSlot,
  type ControllerCandidate,
  type ControllerStats,
  type PairStats,
} from '../src/services/schedule-controller-insights.js'

function stat(name: string, sessions: number, avgGmv: number): ControllerStats {
  return {
    controllerName: name,
    sessions,
    avgGmv,
    avgOrders: sessions * 10,
    gmvPerHour: Math.round(avgGmv / 3),
  }
}

describe('AI 排班中控维度评估', () => {
  it('归一化中控姓名：去除首尾空格并合并连续空格', () => {
    assert.equal(normalizeControllerName('  张  三 '), '张 三')
    assert.equal(normalizeControllerName('李四'), '李四')
    assert.equal(normalizeControllerName(null), '')
  })

  it('正向协同：至少 2 场且增益 >= 10% 判定 good 并提升协同分', () => {
    const pair: PairStats = {
      anchorId: 1,
      anchorName: '主播A',
      controllerName: '中控甲',
      sessions: 3,
      avgGmv: 12000,
      avgOrders: 30,
      gmvPerHour: 4000,
    }
    const rec = scoreControllerCandidate({
      candidate: { id: 10, name: '中控甲', source: 'users' },
      controllerSlot: stat('中控甲', 3, 12000),
      controllerOverall: stat('中控甲', 3, 12000),
      pair,
      anchorBaselineGmv: 10000,
      maxSlotAvgGmv: 12000,
      maxOverallAvgGmv: 12000,
      alreadyAssignedInBatch: false,
      hasAnyAlternative: true,
      conflict: false,
    })
    assert.equal(rec.pairingStatus, 'good')
    assert.equal(rec.pairLiftPct, 20)
    assert.equal(rec.dataSource, 'historical_pair')
    assert.equal(rec.confidence, 'high')
    // perf=100, synergy=70, exp=30 => 50+21+6=77
    assert.equal(rec.score, 77)
    assert.match(rec.reason, /\+20%/)
  })

  it('负向协同：至少 2 场且增益 <= -10% 判定 bad 并扣 15 分', () => {
    const pair: PairStats = {
      anchorId: 1,
      anchorName: '主播A',
      controllerName: '中控乙',
      sessions: 2,
      avgGmv: 8000,
      avgOrders: 20,
      gmvPerHour: 2600,
    }
    const rec = scoreControllerCandidate({
      candidate: { id: 11, name: '中控乙', source: 'users' },
      controllerSlot: stat('中控乙', 2, 8000),
      controllerOverall: stat('中控乙', 2, 8000),
      pair,
      anchorBaselineGmv: 10000,
      maxSlotAvgGmv: 10000,
      maxOverallAvgGmv: 10000,
      alreadyAssignedInBatch: false,
      hasAnyAlternative: true,
      conflict: false,
    })
    assert.equal(rec.pairingStatus, 'bad')
    assert.equal(rec.pairLiftPct, -20)
    // perf=80, synergy=30, exp=20 => raw=40+9+4=53; bad -15 => 38
    assert.equal(rec.score, 38)
    assert.match(rec.reason, /协同表现偏弱/)
  })

  it('样本不足：仅 1 场协同判定 unknown 且不按协同分加权', () => {
    const pair: PairStats = {
      anchorId: 1,
      anchorName: '主播A',
      controllerName: '中控丙',
      sessions: 1,
      avgGmv: 20000,
      avgOrders: 50,
      gmvPerHour: 6600,
    }
    const rec = scoreControllerCandidate({
      candidate: { id: 12, name: '中控丙', source: 'users' },
      controllerSlot: stat('中控丙', 1, 20000),
      controllerOverall: stat('中控丙', 1, 20000),
      pair,
      anchorBaselineGmv: 10000,
      maxSlotAvgGmv: 20000,
      maxOverallAvgGmv: 20000,
      alreadyAssignedInBatch: false,
      hasAnyAlternative: true,
      conflict: false,
    })
    assert.equal(rec.pairingStatus, 'unknown')
    assert.equal(rec.dataSource, 'historical_slot')
    assert.equal(rec.confidence, 'medium')
    // perf=100, synergy=50, exp=10 => 50+15+2=67
    assert.equal(rec.score, 67)
    assert.match(rec.reason, /样本不足/)
  })

  it('无历史中控：可用性兜底 score=60 / confidence=low / availability_fallback', () => {
    const rec = scoreControllerCandidate({
      candidate: { id: 13, name: '中控丁', source: 'users' },
      anchorBaselineGmv: 10000,
      maxSlotAvgGmv: 0,
      maxOverallAvgGmv: 0,
      alreadyAssignedInBatch: false,
      hasAnyAlternative: true,
      conflict: false,
    })
    assert.equal(rec.score, 60)
    assert.equal(rec.confidence, 'low')
    assert.equal(rec.dataSource, 'availability_fallback')
    assert.equal(rec.pairingStatus, 'unknown')
    assert.match(rec.reason, /暂无历史协同数据/)
  })

  it('选择中控：冲突中控被排除；全部冲突时返回最高分并标记 conflictWarning', () => {
    const candidates: ControllerCandidate[] = [
      { id: 1, name: '中控甲', source: 'users' },
      { id: 2, name: '中控乙', source: 'users' },
    ]
    const slotStats = new Map<string, ControllerStats>([
      [controllerSlotKey('中控甲', 'prime'), stat('中控甲', 5, 15000)],
      [controllerSlotKey('中控乙', 'prime'), stat('中控乙', 5, 10000)],
    ])
    const overallStats = new Map<string, ControllerStats>([
      [controllerOverallKey('中控甲'), stat('中控甲', 5, 15000)],
      [controllerOverallKey('中控乙'), stat('中控乙', 5, 10000)],
    ])

    const normal = selectControllerForSlot({
      candidates,
      anchorId: 1,
      anchorBaselineGmv: 10000,
      expectedGmv: 10000,
      slotKey: 'prime',
      controllerSlotStats: slotStats,
      controllerOverallStats: overallStats,
      pairStats: new Map(),
      assignedControllerNames: new Set(),
      conflictControllerNames: new Set(['中控甲']),
    })
    assert.equal(normal.controller?.name, '中控乙')
    assert.equal(normal.conflictWarning, false)

    const allConflict = selectControllerForSlot({
      candidates,
      anchorId: 1,
      anchorBaselineGmv: 10000,
      expectedGmv: 10000,
      slotKey: 'prime',
      controllerSlotStats: slotStats,
      controllerOverallStats: overallStats,
      pairStats: new Map(),
      assignedControllerNames: new Set(),
      conflictControllerNames: new Set(['中控甲', '中控乙']),
    })
    assert.equal(allConflict.controller?.name, '中控甲')
    assert.equal(allConflict.controller?.conflict, true)
    assert.equal(allConflict.conflictWarning, true)
  })

  it('预估产出修正：协同增益封顶 ±20%，样本不足不修正', () => {
    const candidates: ControllerCandidate[] = [{ id: 1, name: '中控甲', source: 'users' }]
    const overallStats = new Map<string, ControllerStats>([
      [controllerOverallKey('中控甲'), stat('中控甲', 5, 12000)],
    ])
    const strongPair = new Map<string, PairStats>([
      [anchorControllerPairKey(1, '中控甲'), {
        anchorId: 1,
        anchorName: '主播A',
        controllerName: '中控甲',
        sessions: 3,
        avgGmv: 15000,
        avgOrders: 30,
        gmvPerHour: 5000,
      }],
    ])
    const up = selectControllerForSlot({
      candidates,
      anchorId: 1,
      anchorBaselineGmv: 10000,
      expectedGmv: 10000,
      slotKey: 'prime',
      controllerSlotStats: new Map(),
      controllerOverallStats: overallStats,
      pairStats: strongPair,
      assignedControllerNames: new Set(),
      conflictControllerNames: new Set(),
    })
    assert.equal(up.controllerImpactPct, 20)
    assert.equal(up.expectedGmvAdjusted, 12000)

    const weakPair = new Map<string, PairStats>([
      [anchorControllerPairKey(1, '中控甲'), {
        anchorId: 1,
        anchorName: '主播A',
        controllerName: '中控甲',
        sessions: 2,
        avgGmv: 5000,
        avgOrders: 10,
        gmvPerHour: 1600,
      }],
    ])
    const down = selectControllerForSlot({
      candidates,
      anchorId: 1,
      anchorBaselineGmv: 10000,
      expectedGmv: 10000,
      slotKey: 'prime',
      controllerSlotStats: new Map(),
      controllerOverallStats: overallStats,
      pairStats: weakPair,
      assignedControllerNames: new Set(),
      conflictControllerNames: new Set(),
    })
    assert.equal(down.controllerImpactPct, -20)
    assert.equal(down.expectedGmvAdjusted, 8000)

    const single = new Map<string, PairStats>([
      [anchorControllerPairKey(1, '中控甲'), {
        anchorId: 1,
        anchorName: '主播A',
        controllerName: '中控甲',
        sessions: 1,
        avgGmv: 15000,
        avgOrders: 30,
        gmvPerHour: 5000,
      }],
    ])
    const noAdjust = selectControllerForSlot({
      candidates,
      anchorId: 1,
      anchorBaselineGmv: 10000,
      expectedGmv: 10000,
      slotKey: 'prime',
      controllerSlotStats: new Map(),
      controllerOverallStats: overallStats,
      pairStats: single,
      assignedControllerNames: new Set(),
      conflictControllerNames: new Set(),
    })
    assert.equal(noAdjust.controllerImpactPct, null)
    assert.equal(noAdjust.expectedGmvAdjusted, 10000)
  })

  it('协同洞察：bestPairs / worstPairs 按样本门槛过滤与排序', () => {
    const candidates: ControllerCandidate[] = [
      { id: 1, name: '中控甲', source: 'users' },
      { id: 2, name: '中控乙', source: 'users' },
    ]
    const overallStats = new Map<string, ControllerStats>([
      [controllerOverallKey('中控甲'), stat('中控甲', 4, 12000)],
      [controllerOverallKey('中控乙'), stat('中控乙', 3, 7000)],
    ])
    const pairs: PairStats[] = [
      { anchorId: 1, anchorName: '主播A', controllerName: '中控甲', sessions: 3, avgGmv: 12000, avgOrders: 30, gmvPerHour: 4000 },
      { anchorId: 1, anchorName: '主播A', controllerName: '中控乙', sessions: 2, avgGmv: 7000, avgOrders: 15, gmvPerHour: 2300 },
      { anchorId: 2, anchorName: '主播B', controllerName: '中控丙', sessions: 1, avgGmv: 30000, avgOrders: 60, gmvPerHour: 10000 },
    ]
    const insights = buildControllerInsights({
      candidates,
      controllerOverallStats: overallStats,
      pairStats: pairs,
      anchorBaselineMap: new Map([[1, 10000], [2, 10000]]),
      controllerSessionCount: 7,
      hasSlotData: true,
    })
    assert.equal(insights.dataAvailability.controllerCount, 2)
    assert.equal(insights.dataAvailability.controllersWithHistory, 2)
    assert.equal(insights.dataAvailability.pairCount, 3)
    assert.equal(insights.dataAvailability.hasPairData, true)
    assert.equal(insights.bestPairs.length, 2)
    assert.equal(insights.bestPairs[0].controllerName, '中控甲')
    assert.equal(insights.bestPairs[0].liftPct, 20)
    assert.equal(insights.worstPairs.length, 1)
    assert.equal(insights.worstPairs[0].controllerName, '中控乙')
    assert.equal(insights.worstPairs[0].liftPct, -30)
    assert.equal(insights.controllers[0].name, '中控甲')
  })
})
