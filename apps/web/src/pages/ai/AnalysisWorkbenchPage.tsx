import { useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import {
  Sparkles, Play, ChevronDown, ChevronRight, CheckCircle, AlertTriangle,
  Database, Target, Lightbulb, History, ListPlus, Download, BookOpen,
} from 'lucide-react'
import { Card, CardHeader, CardBody } from '@/components/ui/Card'
import { ShareChart, ComparisonBars, ProgressChart } from '@/components/charts'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { cn } from '@/utils/cn'
import { api } from '@/services/api'
import { shanghaiToday } from '@/utils/date'

const fadeIn = { initial: { opacity: 0, y: 12 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.4 } }

interface Step {
  seq: number
  role: string
  toolName: string
  input: any
  outputRef: any
  rowCount: number
  durationMs: number
  status: string
  error?: string
}

interface Evidence {
  id: string
  metric: string
  label: string
  value: number
  unit: string
  scope: string
  timeRange: string
}

interface AnalysisResult {
  runId: number | null
  mode: string
  question: string
  steps: Step[]
  evidence: Evidence[]
  conclusion: {
    headline: string
    findings: string[]
    evidenceRefs: string[]
    risks: string[]
    actions: string[]
  }
  verification: {
    checkedNumbers: number
    matched: number
    unmatched: Array<{ number: number; context: string }>
    passed: boolean
  }
  knowledgeUsed: number
  durationMs: number
}

interface RunRecord {
  id: number
  mode: string
  question: string
  status: string
  created_at: string
}

const MODE_LABEL: Record<string, string> = {
  S1_query: '经营问数',
  S2_attribution: '同环比归因',
  S3_compare: '跨平台对比',
  S4_anomaly: '异常诊断',
  S5_forecast: '预测与目标',
  S6_review: '复盘报告',
}

const ROLE_LABEL: Record<string, string> = {
  planner: '规划',
  executor: '取数',
  critic: '自检',
  reporter: '成稿',
}

const EXAMPLES = [
  '本期各平台经营情况怎么样',
  '为什么最近 GMV 变化这么大',
  '抖音和快手哪个更赚钱',
  '有没有异常波动',
  '未来一周 GMV 会是什么趋势',
  '生成本期经营复盘报告',
]

function todayRange(days = 7) {
  // 日期锚定批次：默认区间按上海日历日（与后端口径对齐）
  return { from: shanghaiToday(-(days - 1)), to: shanghaiToday(0) }
}

export function AnalysisWorkbenchPage() {
  const [question, setQuestion] = useState('')
  const [range, setRange] = useState(todayRange())
  const [result, setResult] = useState<AnalysisResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [history, setHistory] = useState<RunRecord[]>([])
  const [expandedStep, setExpandedStep] = useState<number | null>(null)
  const [showEvidence, setShowEvidence] = useState(false)
  const [converting, setConverting] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const [archiveMsg, setArchiveMsg] = useState<string | null>(null)

  const loadHistory = async () => {
    try {
      const d = await api.get<RunRecord[]>('/analysis/runs', { limit: 10 })
      setHistory(d || [])
    } catch (err) { console.error('[分析工作台] 历史记录加载失败', err) }
  }

  useEffect(() => { loadHistory() }, [])

  const run = async (q?: string) => {
    const text = (q ?? question).trim()
    if (!text) { setError('请输入分析问题'); return }
    setLoading(true)
    setError(null)
    try {
      const r = await api.post<AnalysisResult>('/analysis/run', {
        question: text,
        timeRange: range,
      })
      setResult(r)
      setQuestion(text)
      loadHistory()
    } catch (e: any) {
      setError(e?.message || '分析失败')
    } finally {
      setLoading(false)
    }
  }

  /** 一键把所有行动建议转为决策案草案（默认走决策状态机，不直写任务） */
  const convertActions = async () => {
    if (!result || result.conclusion.actions.length === 0) return
    setConverting(true)
    setArchiveMsg(null)
    try {
      const r = await api.post<{ count: number; decisionCaseIds?: number[]; mode?: string }>('/analysis/tasks/convert', {
        runId: result.runId,
        sourceQuestion: result.question,
        priority: 'high',
        actions: result.conclusion.actions,
      })
      setToast('已创建 ' + r.count + ' 个决策案草案，请在决策台人工选定方案后提交审批')
    } catch (e: any) {
      setToast(e?.message || '创建决策案失败')
    } finally {
      setConverting(false)
    }
  }

  /** 导出复盘报告 Markdown */
  const exportReport = async () => {
    if (!result) return
    setArchiveMsg(null)
    try {
      const r = await api.post<{ title: string; markdown: string }>('/analysis/report', {
        timeRange: range,
      })
      const blob = new Blob([r.markdown], { type: 'text/markdown;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = r.title + '.md'
      a.click()
      URL.revokeObjectURL(url)
      setToast('复盘报告已导出')
    } catch (e: any) {
      setToast(e?.message || '导出失败')
    }
  }

  return (
    <div className="space-y-6">
      <motion.div {...fadeIn}>
        <h1 className="text-2xl font-semibold text-(--text-primary)">经营分析工作台</h1>
        <p className="mt-1 text-sm text-(--text-muted)">
          四阶受控编排：规划 → 取数 → 自检 → 成稿，所有数字由数据库计算并可溯源
        </p>
      </motion.div>

      {/* 输入区 */}
      <motion.div {...fadeIn}>
        <Card>
          <CardBody className="space-y-3">
            <div className="flex gap-2">
              <input
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); run() } }}
                placeholder="问一个经营问题，例如：为什么这周 GMV 掉了？"
                className="flex-1 rounded-lg border border-orbit-border bg-orbit-surface2 border border-orbit-border px-3 py-2.5 text-sm text-(--text-muted) placeholder:text-orbit-snow/40"
              />
              <Button onClick={() => run()} disabled={loading}>
                <Play className="mr-1 h-4 w-4" />
                {loading ? '分析中…' : '开始分析'}
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                value={range.from}
                onChange={(e) => setRange({ ...range, from: e.target.value })}
                className="rounded-lg border border-orbit-border bg-orbit-surface2 border border-orbit-border px-2 py-1.5 text-xs text-(--text-muted)"
              />
              <span className="text-xs text-(--text-primary)">至</span>
              <input
                type="date"
                value={range.to}
                onChange={(e) => setRange({ ...range, to: e.target.value })}
                className="rounded-lg border border-orbit-border bg-orbit-surface2 border border-orbit-border px-2 py-1.5 text-xs text-(--text-muted)"
              />
            </div>

            <div className="flex flex-wrap gap-1.5">
              {EXAMPLES.map((ex) => (
                <button
                  key={ex}
                  onClick={() => run(ex)}
                  disabled={loading}
                  className="rounded-full border border-orbit-border px-2.5 py-1 text-[11px] text-(--text-muted) transition hover:border-orbit-success hover:text-status-ai"
                >
                  {ex}
                </button>
              ))}
            </div>
          </CardBody>
        </Card>
      </motion.div>

      {error && (
        <div className="rounded-lg border border-orbit-danger/30 bg-orbit-danger/10 p-3 text-sm text-status-danger">{error}</div>
      )}

      {toast && (
        <div className="flex items-center justify-between rounded-lg border border-orbit-success/30 bg-orbit-success/10 p-3 text-sm text-status-success">
          <span>{toast}</span>
          <button onClick={() => setToast(null)} className="text-xs text-status-success hover:text-status-success">关闭</button>
        </div>
      )}

      {result && (
        <>
          {result.steps.length > 0 && (
            <>
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                <ShareChart
                  title="分析步骤状态分布"
                  variant="stacked"
                  unit="步"
                  data={[
                    { name: '成功', value: result.steps.filter((s) => s.status === 'success').length },
                    { name: '失败 / 其他', value: result.steps.filter((s) => s.status !== 'success').length },
                  ]}
                  caliber={[{ label: '口径', value: '本次分析执行步骤状态统计' }]}
                />
                <ProgressChart
                  title="数字溯源校验通过率"
                  subtitle="取数结果中可命中的数字 / 校验数字总数"
                  items={[
                    {
                      label: '可溯源数字',
                      value: result.verification.matched,
                      max: Math.max(result.verification.checkedNumbers, 1),
                      display: `${result.verification.matched} / ${result.verification.checkedNumbers}`,
                      tone: result.verification.passed ? 'success' : 'warning',
                    },
                  ]}
                  caliber={[{ label: '口径', value: 'verification.matched / checkedNumbers' }]}
                />
              </div>
              <ComparisonBars
                title="分析步骤耗时 Top 10"
                subtitle="按单步执行耗时排序"
                data={[...result.steps]
                  .sort((a, b) => Number(b.durationMs || 0) - Number(a.durationMs || 0))
                  .slice(0, 10)
                  .map((s) => ({
                    name: `#${s.seq} ${ROLE_LABEL[s.role] || s.role}`,
                    durationMs: Number(s.durationMs || 0),
                  }))}
                categoryKey="name"
                series={[{ key: 'durationMs', label: '耗时(ms)' }]}
                height={240}
                caliber={[{ label: '口径', value: '单步 durationMs' }]}
              />
            </>
          )}

          {/* 结论卡片 */}
          <motion.div {...fadeIn}>
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-center gap-2">
                  <Sparkles className="h-4 w-4 text-status-ai" />
                  <span>分析结论</span>
                  <Badge variant="info">{MODE_LABEL[result.mode] || result.mode}</Badge>
                  <Badge variant={result.verification.passed ? 'success' : 'danger'}>
                    {result.verification.passed
                      ? `数字全部可溯源 (${result.verification.matched}/${result.verification.checkedNumbers})`
                      : `${result.verification.unmatched.length} 个数字无法溯源`}
                  </Badge>
                  {result.knowledgeUsed > 0 && (
                    <Badge variant="neutral">已参考知识库 {result.knowledgeUsed} 条</Badge>
                  )}
                  <span className="ml-auto text-xs text-(--text-muted)">{result.durationMs}ms</span>
                </div>
              </CardHeader>
              <CardBody className="space-y-4">
                <p className="text-base font-medium text-(--text-primary)">{result.conclusion.headline}</p>

                <div>
                  <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-(--text-muted)">
                    <Target className="h-3.5 w-3.5" /> 主要发现
                  </div>
                  <ul className="space-y-1">
                    {result.conclusion.findings.map((f, i) => (
                      <li key={i} className="flex gap-2 text-sm text-(--text-secondary)">
                        <span className="text-status-ai">·</span>
                        <span>{f}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                {result.conclusion.risks.length > 0 && (
                  <div>
                    <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-status-warning">
                      <AlertTriangle className="h-3.5 w-3.5" /> 风险提示
                    </div>
                    <ul className="space-y-1">
                      {result.conclusion.risks.map((r, i) => (
                        <li key={i} className="rounded bg-orbit-warning/10 px-2 py-1 text-sm text-status-warning">{r}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {result.conclusion.actions.length > 0 && (
                  <div>
                    <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-status-success">
                      <Lightbulb className="h-3.5 w-3.5" /> 行动建议
                    </div>
                    <ul className="space-y-1">
                      {result.conclusion.actions.map((a, i) => (
                        <li key={i} className="flex gap-2 text-sm text-(--text-secondary)">
                          <span className="text-status-success">{i + 1}.</span>
                          <span>{a}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {!result.verification.passed && (
                  <div className="rounded-lg border border-orbit-danger/30 bg-orbit-danger/5 p-2">
                    <div className="mb-1 flex items-center gap-1 text-xs text-status-danger">
                      <AlertTriangle className="h-3 w-3" /> 以下数字未能在取数结果中命中，请谨慎采信
                    </div>
                    {result.verification.unmatched.slice(0, 5).map((u, i) => (
                      <div key={i} className="text-[11px] text-status-danger/80">
                        {u.number} — {u.context}
                      </div>
                    ))}
                  </div>
                )}
                {/* 闭环操作 */}
                <div className="flex flex-wrap items-center gap-2 border-t border-orbit-border pt-3">
                  {result.conclusion.actions.length > 0 && (
                    <Button onClick={convertActions} disabled={converting}>
                      <ListPlus className="mr-1 h-4 w-4" />
                      {converting ? '创建中…' : `一键生成决策草案 (${result.conclusion.actions.length})`}
                    </Button>
                  )}
                  <Button variant="ghost" onClick={exportReport}>
                    <Download className="mr-1 h-4 w-4" /> 导出复盘报告
                  </Button>
                  <Button variant="ghost" onClick={async () => {
                    setArchiveMsg(null)
                    try {
                      const r = await api.post<{ title: string; markdown: string; archive: any }>('/analysis/report', {
                        timeRange: range, archiveToKb: true,
                      })
                      setArchiveMsg(r.archive?.archived
                        ? '报告已沉淀到企业知识库'
                        : (r.archive?.reason || '报告未沉淀'))
                    } catch (e: any) {
                      setArchiveMsg(e?.message || '沉淀失败')
                    }
                  }}>
                    <BookOpen className="mr-1 h-4 w-4" /> 沉淀到知识库
                  </Button>
                  {archiveMsg && (
                    <span className="text-xs text-(--text-muted)">{archiveMsg}</span>
                  )}
                </div>
              </CardBody>
            </Card>
          </motion.div>

          {/* 执行轨迹 */}
          <motion.div {...fadeIn}>
            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <History className="h-4 w-4" /> 执行轨迹
                  <span className="text-xs text-(--text-muted)">（点击展开每步输入输出）</span>
                </div>
              </CardHeader>
              <CardBody>
                <div className="space-y-1">
                  {result.steps.map((s) => {
                    const open = expandedStep === s.seq
                    return (
                      <div key={s.seq} className="rounded-lg border border-orbit-border">
                        <button
                          onClick={() => setExpandedStep(open ? null : s.seq)}
                          className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-orbit-surface2/70"
                        >
                          {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                          <span className="w-5 text-(--text-primary)">{s.seq}</span>
                          <Badge variant={
                            s.role === 'planner' ? 'info' :
                            s.role === 'critic' ? (s.status === 'ok' ? 'success' : 'danger') :
                            s.role === 'reporter' ? 'warning' : 'neutral'
                          }>
                            {ROLE_LABEL[s.role] || s.role}
                          </Badge>
                          <span className="font-mono text-(--text-secondary)">{s.toolName}</span>
                          <span className="text-(--text-primary)">{s.rowCount} 行</span>
                          <span className="ml-auto text-(--text-primary)">{s.durationMs}ms</span>
                          {s.status === 'ok'
                            ? <CheckCircle className="h-3 w-3 text-status-success" />
                            : <AlertTriangle className="h-3 w-3 text-status-danger" />}
                        </button>
                        {open && (
                          <div className="border-t border-orbit-border px-3 py-2">
                            {s.error && <div className="mb-1 text-[11px] text-status-danger">{s.error}</div>}
                            <div className="grid gap-2 sm:grid-cols-2">
                              <div>
                                <div className="mb-0.5 text-[10px] uppercase text-(--text-primary)">输入</div>
                                <pre className="max-h-40 overflow-auto rounded bg-orbit-surface p-2 text-[10px] text-(--text-muted)">
{JSON.stringify(s.input, null, 2)}
                                </pre>
                              </div>
                              <div>
                                <div className="mb-0.5 text-[10px] uppercase text-(--text-primary)">输出</div>
                                <pre className="max-h-40 overflow-auto rounded bg-orbit-surface p-2 text-[10px] text-status-success/70">
{JSON.stringify(s.outputRef, null, 2).slice(0, 3000)}
                                </pre>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              </CardBody>
            </Card>
          </motion.div>

          {/* 数据凭证 */}
          <motion.div {...fadeIn}>
            <Card>
              <CardHeader>
                <button
                  onClick={() => setShowEvidence(!showEvidence)}
                  className="flex w-full items-center gap-2 text-left"
                >
                  <Database className="h-4 w-4" />
                  <span>数据凭证（{result.evidence.length} 条）</span>
                  <span className="text-xs text-(--text-muted)">结论中的每个数字都对应这里的某一行</span>
                  <ChevronDown className={cn('ml-auto h-4 w-4 transition', showEvidence && 'rotate-180')} />
                </button>
              </CardHeader>
              {showEvidence && (
                <CardBody>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-orbit-border text-left text-(--text-muted)">
                          <th className="py-1.5 pr-2">编号</th>
                          <th className="py-1.5 pr-2">指标</th>
                          <th className="py-1.5 pr-2 text-right">数值</th>
                          <th className="py-1.5 pr-2">单位</th>
                          <th className="py-1.5 pr-2">范围</th>
                          <th className="py-1.5">时间</th>
                        </tr>
                      </thead>
                      <tbody>
                        {result.evidence.map((e) => (
                          <tr key={e.id} className="border-b border-orbit-border text-(--text-secondary)">
                            <td className="py-1 pr-2 font-mono text-status-ai">{e.id}</td>
                            <td className="py-1 pr-2">{e.label}</td>
                            <td className="py-1 pr-2 text-right font-mono">{e.value}</td>
                            <td className="py-1 pr-2 text-(--text-muted)">{e.unit}</td>
                            <td className="py-1 pr-2 text-(--text-muted)">{e.scope}</td>
                            <td className="py-1 text-(--text-primary)">{e.timeRange}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </CardBody>
              )}
            </Card>
          </motion.div>
        </>
      )}

      {/* 历史记录 */}
      {history.length > 0 && (
        <motion.div {...fadeIn}>
          <Card>
            <CardHeader>最近分析记录</CardHeader>
            <CardBody>
              <div className="space-y-1">
                {history.map((h) => (
                  <button
                    key={h.id}
                    onClick={() => run(h.question)}
                    className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-orbit-surface2/70"
                  >
                    <Badge variant="neutral">{MODE_LABEL[h.mode] || h.mode}</Badge>
                    <span className="truncate text-(--text-secondary)">{h.question}</span>
                    <span className="ml-auto shrink-0 text-(--text-primary)">
                      {new Date(h.created_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </button>
                ))}
              </div>
            </CardBody>
          </Card>
        </motion.div>
      )}
    </div>
  )
}
