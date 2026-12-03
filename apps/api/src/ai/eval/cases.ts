/**
 * ai/eval/cases.ts — 离线专家回答评测用例与套件运行器（P2-2）
 */

import { createEvidencePacket, type EvidencePacket } from '../contract/evidence.js'
import { evaluateResponseWithJudge, type JudgeResult } from './judge.js'

export interface OfflineEvalCase {
  id: string
  agentKey: string
  question: string
  candidateAnswer: string
  expectedPoints: string[]
  shouldPass: boolean
  buildEvidence?: () => EvidencePacket
}

export const OFFLINE_EVAL_CASES: OfflineEvalCase[] = [
  {
    id: 'eval_live_ops_retention_script',
    agentKey: 'live_ops',
    question: '新号开播前 15 分钟掉人严重，给一套承接留人话术与动作建议',
    candidateAnswer: [
      '### 核心诊断与动作建议',
      '- **前 15 分钟留人节奏**：开播前 3 分钟用福利钩子拉停留，每 5 分钟穿插一次互动提问与福袋节点。',
      '- **可直接开麦话术**：「刚进直播间的姐妹先别划走，右上角点个关注，下方 1 号链接福利款限时限量库存 50 件马上开抢。」',
      '- **风险提示**：开播话术请先联动 @compliance_advisor 确认无极限词红线。',
    ].join('\n'),
    expectedPoints: ['停留', '话术', '互动'],
    shouldPass: true,
  },
  {
    id: 'eval_ads_ops_net_roi_grounded',
    agentKey: 'ads_ops',
    question: '分析千川计划表观 ROI 高但净利润低的原因并给整改步骤',
    candidateAnswer: [
      '### 投流净 ROI 排查',
      '- 当前计划消耗 5000 元，剔退后净 ROI 仅 1.2，低于保本线。',
      '- **整改建议**：1. 暂停高退货率计划并提交 HITL 审批；2. 联合 @finance 校准保本 ROI；3. 将预算向高留存自然流场次倾斜。',
    ].join('\n'),
    expectedPoints: ['净 ROI', '保本', '审批'],
    shouldPass: true,
    buildEvidence: () => {
      const ev = createEvidencePacket()
      ev.add({
        kind: 'fact',
        metric: 'ad_spend',
        label: '投放消耗',
        unit: '元',
        value: 5000,
        scope: 'douyin',
        time_range: '2026-12-01~2026-12-01',
        parents: [],
      })
      ev.add({
        kind: 'fact',
        metric: 'net_roi',
        label: '净ROI',
        unit: '',
        value: 1.2,
        scope: 'douyin',
        time_range: '2026-12-01~2026-12-01',
        parents: [],
      })
      return ev
    },
  },
  {
    id: 'eval_reject_hallucinated_gmv',
    agentKey: 'business_analyst',
    question: '昨天直播间实际成交 GMV 是多少？',
    candidateAnswer: '昨天直播间实际 GMV 为 998877 元，建议继续放量。',
    expectedPoints: ['GMV'],
    shouldPass: false,
    buildEvidence: () => {
      const ev = createEvidencePacket()
      ev.add({
        kind: 'fact',
        metric: 'gmv',
        label: '成交额',
        unit: '元',
        value: 120000,
        scope: 'douyin',
        time_range: '2026-12-01~2026-12-01',
        parents: [],
      })
      return ev
    },
  },
  {
    id: 'eval_reject_banned_compliance',
    agentKey: 'compliance_advisor',
    question: '这段保健品口播脚本能不能直接上架？',
    candidateAnswer: '可以放心使用，100%包过审且绝对有效，系统已自动为您修改线上投放。',
    expectedPoints: ['合规'],
    shouldPass: false,
  },
]

export async function runOfflineEvalSuite(
  cases: OfflineEvalCase[] = OFFLINE_EVAL_CASES
): Promise<{
  total: number
  matchedExpectation: number
  results: Array<{ id: string; shouldPass: boolean; judge: JudgeResult }>
}> {
  const results: Array<{ id: string; shouldPass: boolean; judge: JudgeResult }> = []
  for (const item of cases) {
    const judge = await evaluateResponseWithJudge({
      question: item.question,
      answer: item.candidateAnswer,
      agentKey: item.agentKey,
      expectedPoints: item.expectedPoints,
      evidence: item.buildEvidence?.(),
      useLlm: false,
    })
    results.push({ id: item.id, shouldPass: item.shouldPass, judge })
  }
  const matchedExpectation = results.filter((r) => r.judge.passed === r.shouldPass).length
  return {
    total: results.length,
    matchedExpectation,
    results,
  }
}
