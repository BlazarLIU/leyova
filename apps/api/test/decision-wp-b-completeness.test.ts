import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MEMO_TAGS,
  buildReviewCheckpoints,
  describeAttributionGrade,
  validateMemoTriState,
} from '../src/services/decision-cases.js'

describe('WP-B 决策完整性：Memo 三态标签 / 归因 A-D / D7-D14-D30 复核', () => {
  test('三态标签逐段逐行完整时通过', () => {
    const result = validateMemoTriState({
      facts: ['【事实】场次 GMV 100000 元'],
      hypotheses: ['【假设】投放节奏偏离导致转化下滑'],
      forecasts: ['【预测】按方案调整后 GMV 提升 5%'],
    })
    assert.equal(result.ok, true)
    assert.deepEqual(result.missing, [])
    assert.deepEqual(result.untagged, [])
  })

  test('缺段或未打标签时禁止提交，并定位到具体段', () => {
    const result = validateMemoTriState({
      facts: ['场次 GMV 100000 元'],
      hypotheses: ['【假设】投放偏离'],
      forecasts: [],
    })
    assert.equal(result.ok, false)
    assert.deepEqual(result.missing, [MEMO_TAGS.forecast])
    assert.equal(result.untagged.length, 1)
    assert.equal(result.untagged[0].section, '事实')
  })

  test('三态标签集中在一段不能替代另外两段', () => {
    const result = validateMemoTriState({
      facts: ['【事实】GMV 10 万；【假设】投放偏离；【预测】提升 5%'],
      hypotheses: [],
      forecasts: [],
    })
    assert.equal(result.ok, false)
    assert.deepEqual(result.missing, [MEMO_TAGS.hypothesis, MEMO_TAGS.forecast])
  })

  test('归因等级统一归一化为 A-D，历史别名可展示', () => {
    assert.equal(describeAttributionGrade('GRADE_A').level, 'A')
    assert.equal(describeAttributionGrade('GRADE_D').level, 'D')
    assert.equal(describeAttributionGrade('OBSERVED').level, 'C')
    assert.equal(describeAttributionGrade('ADJUSTED').level, 'B')
    assert.equal(describeAttributionGrade('EXPERIMENTAL').level, 'A')
    assert.equal(describeAttributionGrade(null).level, 'C')
    assert.match(describeAttributionGrade('GRADE_B').label, /^B级/)
  })

  test('复核排期按执行日推导 D7/D14/D30 并标记逾期', () => {
    const checkpoints = buildReviewCheckpoints(
      '2026-01-01',
      [{ id: 9, reviewStage: 'D7', status: 'COMPLETED' }],
      new Date('2026-01-20T12:00:00.000Z'),
    )
    assert.deepEqual(
      checkpoints.map((c) => c.stage),
      ['D7', 'D14', 'D30'],
    )
    assert.equal(checkpoints[0].status, 'DONE')
    assert.equal(checkpoints[0].reviewId, 9)
    assert.equal(checkpoints[1].status, 'OVERDUE')
    assert.equal(checkpoints[1].daysUntil, -5)
    assert.equal(checkpoints[2].status, 'PENDING')
    assert.equal(checkpoints[2].dueDate, '2026-01-31')
  })
})