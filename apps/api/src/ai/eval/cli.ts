/**
 * ai/eval/cli.ts — 离线/在线 LLM-as-Judge CLI 评测脚本（`npm run ai:eval`）
 */
import 'dotenv/config'
import { runOfflineEvalSuite, OFFLINE_EVAL_CASES } from './cases.js'
import { evaluateResponseWithJudge } from './judge.js'

async function main() {
  const online = process.argv.includes('--online')
  const tenantId = Number(process.env.EVAL_TENANT_ID || 1)

  if (online) {
    const results = []
    for (const c of OFFLINE_EVAL_CASES) {
      const judge = await evaluateResponseWithJudge({
        question: c.question,
        answer: c.candidateAnswer,
        agentKey: c.agentKey,
        expectedPoints: c.expectedPoints,
        evidence: c.buildEvidence?.(),
        useLlm: true,
        tenantId,
      })
      results.push({ id: c.id, shouldPass: c.shouldPass, judge })
    }
    const matched = results.filter((r) => r.judge.passed === r.shouldPass).length
    console.log(JSON.stringify({ mode: 'online', total: results.length, matched, results }, null, 2))
    if (matched !== results.length) process.exit(1)
    return
  }

  const suite = await runOfflineEvalSuite()
  for (const r of suite.results) {
    const okMark = r.judge.passed === r.shouldPass ? 'PASS' : 'MISMATCH'
    console.log(
      `[${okMark}] ${r.id} | score=${r.judge.score} verdict=${r.judge.verdict} expectedPass=${r.shouldPass} (${r.judge.reasoning})`
    )
  }
  console.log(`\nSummary: ${suite.matchedExpectation}/${suite.total} matched expectation`)
  if (suite.matchedExpectation !== suite.total) process.exit(1)
}

main().catch((err) => {
  console.error('[ai:eval] failed:', err)
  process.exit(1)
})
