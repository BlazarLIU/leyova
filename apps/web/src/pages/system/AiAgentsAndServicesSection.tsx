import { useCallback, useEffect, useState } from 'react'
import {
  Bot,
  CheckCircle2,
  Clock,
  Database,
  ExternalLink,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Server,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react'
import { Card, CardBody, CardHeader } from '@/components/ui/Card'
import { ShareChart, ComparisonBars, ProgressChart } from '@/components/charts'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { api } from '@/services/api'

interface AgentSoulConfig {
  identity: string
  personality: string
  principles: string
  workflow: string
  collaboration: string
  boundaries: string
  outputStyle: string
  greeting: string
  customMarkdown: string
}

interface AgentItem {
  agentKey: string
  name: string
  description: string
  systemPrompt: string
  soul?: AgentSoulConfig
  toolAllowlist: string[]
  riskCeiling: string
  isEnabled: boolean
}

const EMPTY_SOUL: AgentSoulConfig = {
  identity: '',
  personality: '',
  principles: '',
  workflow: '',
  collaboration: '',
  boundaries: '',
  outputStyle: '',
  greeting: '',
  customMarkdown: '',
}

function compileSoulMarkdown(
  name: string,
  agentKey: string,
  riskCeiling: string,
  systemPrompt: string,
  soul?: Partial<AgentSoulConfig>,
): string {
  const s = soul || {}
  return [
    `# SOUL.md — ${name || agentKey || 'Agent'} (${agentKey || 'custom'})`,
    `- 风险等级上限: ${riskCeiling || 'R2'}`,
    systemPrompt ? `\n## Base System Prompt\n${systemPrompt}` : '',
    s.identity ? `\n## Identity（核心身份与使命）\n${s.identity}` : '',
    s.personality ? `\n## Personality（性格特质与风格）\n${s.personality}` : '',
    s.principles ? `\n## Principles（核心原则）\n${s.principles}` : '',
    s.workflow ? `\n## Workflow（思考链路 SOP）\n${s.workflow}` : '',
    s.collaboration ? `\n## Collaboration（多 Agent / 记忆与知识协同）\n${s.collaboration}` : '',
    s.boundaries ? `\n## Boundaries（红线禁区与审批边界）\n${s.boundaries}` : '',
    s.outputStyle ? `\n## Output Style（输出契约）\n${s.outputStyle}` : '',
    s.greeting ? `\n## Greeting（默认开场白）\n${s.greeting}` : '',
    s.customMarkdown ? `\n${s.customMarkdown}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

function resolveConsoleUrl(rawUrl: string, suffixPath: string): string {
  const clean = String(rawUrl || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/api\/v1$/i, '')
    .replace(/\/+$/, '')
  if (!clean) return '#'
  try {
    const parsed = new URL(clean)
    if (
      typeof window !== 'undefined' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') &&
      window.location.hostname
    ) {
      parsed.hostname = window.location.hostname
    }
    const base = parsed.toString().replace(/\/+$/, '')
    return `${base}${suffixPath.startsWith('/') ? suffixPath : `/${suffixPath}`}`
  } catch {
    return `${clean}${suffixPath}`
  }
}

interface HandConfigItem {
  hand_key: string
  webhook_url: string
  webhook_type: string
  is_enabled: boolean
  updated_at: string
}

interface HandRunItem {
  id: number
  hand_key: string
  run_date: string
  status: string
  summary: string | null
  pushed: boolean
  created_at: string
}

interface ExternalServicesStatus {
  checkedAt: string
  runtimeMode?: 'docker' | 'host'
  deploySupported?: boolean
  deployUnsupportedReason?: string
  hostCapabilities: {
    hasUv: boolean
    hasGo: boolean
    hasNode: boolean
    hasPm2: boolean
    hasRedis: boolean
    hasOllama: boolean
    hasPgVector: boolean
    hasPgSearch: boolean
  }
  openviking: {
    reachable: boolean
    healthy: boolean
    version?: string
    authMode?: string
    memoryEnabled: boolean
    apiKeyConfigured: boolean
    baseUrl: string
    error?: string
  }
  weknora: {
    providerActive: boolean
    reachable: boolean
    healthy: boolean
    apiKeyConfigured: boolean
    baseUrl: string
    recommendedUrl: string
    modeHint: 'native-lite' | 'native-standard' | 'external'
    error?: string
  }
  deployJob: {
    status: 'idle' | 'running' | 'succeeded' | 'failed'
    target: 'openviking' | 'weknora-lite' | 'weknora-standard' | null
    startedAt: string | null
    finishedAt: string | null
    exitCode: number | null
    logs: string[]
  }
}

interface KbConfigState {
  provider: 'weknora' | 'ragflow' | 'maxkb' | 'none'
  baseUrl: string
  apiKeyConfigured: boolean
  apiKeyMasked: string
  datasetIds: string[]
  topK: number
  similarityThreshold: number
  configured: boolean
}

interface BuiltinWorkflowItem {
  key: string
  name: string
  description: string
  version: string
  stepCount: number
  source?: 'builtin' | 'custom'
  definition?: Record<string, unknown>
}

interface JudgeEvaluationResult {
  passed: boolean
  score: number
  verdict: 'pass' | 'borderline' | 'fail'
  criteriaScores: Record<string, number>
  reasoning: string
  suggestions: string[]
  mode: string
}

interface EvalSuiteRunResponse {
  mode: 'suite' | 'single'
  total?: number
  matchedExpectation?: number
  results?: Array<{
    id: string
    agentKey?: string
    question?: string
    shouldPass: boolean
    judge: JudgeEvaluationResult
  }>
  judge?: JudgeEvaluationResult
}

interface WorkflowRunSummary {
  workflowKey: string
  name: string
  status: string
  stepCount: number
  evidenceCount: number
  verification?: { passed?: boolean }
  hitl?: Array<{ id?: string; reason?: string }>
  durationMs: number
}

interface CapabilityGateEntry {
  key: string
  label: string
  state: 'active' | 'degraded' | 'unavailable' | 'unknown'
  enforcement: 'disabled' | 'telemetry' | 'warn' | 'strict'
  reason?: string
}

interface CapabilityGateSnapshot {
  blocked: boolean
  blockReason?: string
  warnings: Array<{ key: string; message: string }>
  snapshot: {
    checkedAt: string
    entries: Record<string, CapabilityGateEntry>
  }
}

export function AiAgentsAndServicesSection({ mode }: { mode: 'agents' | 'services' }) {
  if (mode === 'agents') {
    return <AgentsAndHandsPanel />
  }
  return <ExternalAiServicesPanel />
}

function AgentsAndHandsPanel() {
  const [agents, setAgents] = useState<AgentItem[]>([])
  const [handsConfigs, setHandsConfigs] = useState<HandConfigItem[]>([])
  const [handRuns, setHandRuns] = useState<HandRunItem[]>([])
  const [handKinds, setHandKinds] = useState<Record<string, string>>({
    pre_live_brief: '开播前简报',
    stream_anomaly_attribution: '直播异常归因',
    compliance_digest: '合规日报',
  })
  const [loading, setLoading] = useState(true)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')

  const [editingKey, setEditingKey] = useState<string>('')
  const [previewSoulAgent, setPreviewSoulAgent] = useState<AgentItem | null>(null)
  const [agentForm, setAgentForm] = useState({
    agentKey: '',
    name: '',
    description: '',
    systemPrompt: '',
    soul: { ...EMPTY_SOUL },
    toolAllowlistText: '',
    riskCeiling: 'R0',
    isEnabled: true,
  })
  const [savingAgent, setSavingAgent] = useState(false)

  const [handForm, setHandForm] = useState({
    handKey: '*',
    webhookType: 'feishu',
    webhookUrl: '',
    isEnabled: true,
  })
  const [savingHand, setSavingHand] = useState(false)
  const [runningKind, setRunningKind] = useState<string | null>(null)
  const [workflows, setWorkflows] = useState<BuiltinWorkflowItem[]>([])
  const [runningWfKey, setRunningWfKey] = useState<string | null>(null)
  const [wfResult, setWfResult] = useState<WorkflowRunSummary | null>(null)
  const [showWfEditor, setShowWfEditor] = useState(false)
  const [wfJsonInput, setWfJsonInput] = useState('')
  const [savingWf, setSavingWf] = useState(false)
  const [runningEval, setRunningEval] = useState(false)
  const [evalRes, setEvalRes] = useState<EvalSuiteRunResponse | null>(null)
  const [singleEvalForm, setSingleEvalForm] = useState({
    question: '',
    answer: '',
    agentKey: 'live_ops',
    useLlm: false,
  })

  const loadAll = useCallback(async () => {
    setLoading(true)
    setErr('')
    try {
      const [aRes, hcRes, hrRes, wfRes] = await Promise.all([
        api.get<{ items: AgentItem[] }>('/assistant/agents'),
        api.get<{ items: HandConfigItem[]; kinds?: Record<string, string> }>('/ai/hands/config'),
        api.get<{ items: HandRunItem[]; kinds?: Record<string, string> }>('/ai/hands/runs', { limit: 15 }),
        api.get<{ items: BuiltinWorkflowItem[] }>('/assistant/workflows').catch(() => ({ items: [] })),
      ])
      setAgents(aRes.items || [])
      setHandsConfigs(hcRes.items || [])
      setHandRuns(hrRes.items || [])
      setWorkflows(wfRes.items || [])
      if (hcRes.kinds) setHandKinds(hcRes.kinds)
      const defaultCfg = (hcRes.items || []).find((c) => c.hand_key === '*') || (hcRes.items || [])[0]
      if (defaultCfg) {
        setHandForm({
          handKey: defaultCfg.hand_key,
          webhookType: defaultCfg.webhook_type || 'feishu',
          webhookUrl: defaultCfg.webhook_url || '',
          isEnabled: defaultCfg.is_enabled !== false,
        })
      }
    } catch (e: any) {
      setErr(e?.message || '加载 Agent 与定时任务配置失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  const startEditAgent = (a: AgentItem) => {
    setEditingKey(a.agentKey)
    setAgentForm({
      agentKey: a.agentKey,
      name: a.name,
      description: a.description || '',
      systemPrompt: a.systemPrompt || '',
      soul: {
        identity: a.soul?.identity || '',
        personality: a.soul?.personality || '',
        principles: a.soul?.principles || '',
        workflow: a.soul?.workflow || '',
        collaboration: a.soul?.collaboration || '',
        boundaries: a.soul?.boundaries || '',
        outputStyle: a.soul?.outputStyle || '',
        greeting: a.soul?.greeting || '',
        customMarkdown: a.soul?.customMarkdown || '',
      },
      toolAllowlistText: (a.toolAllowlist || []).join(', '),
      riskCeiling: ['R0', 'R1', 'R2', 'R3'].includes(a.riskCeiling) ? a.riskCeiling : 'R2',
      isEnabled: a.isEnabled !== false,
    })
  }

  const startNewAgent = () => {
    setEditingKey('__new__')
    setAgentForm({
      agentKey: '',
      name: '',
      description: '',
      systemPrompt: '',
      soul: {
        identity: 'Leyova 专属业务智能体，基于核验数据与知识库提供建议。',
        personality: '客观严谨、分点清晰、直击可执行动作。',
        principles: '数据结论必有出处，优先调用只读工具核对。',
        workflow: '1. 明确问题域与时间窗 → 2. 查工具证据包与 WeKnora 知识库 → 3. 输出可执行清单。',
        collaboration: '复杂跨领域问题主动联动对应域专家，复用 OpenViking 授权记忆。',
        boundaries: '严禁编造未查库指标；写操作必须生成人工审批单。',
        outputStyle: '结论摘要 → 证据依据明细 → 风险提示 → 下一步建议。',
        greeting: '你好，我是你的专属助手，请问当前需要分析哪项业务指标或规则？',
        customMarkdown: '',
      },
      toolAllowlistText: 'query_metric, get_decision_cases',
      riskCeiling: 'R0',
      isEnabled: true,
    })
  }

  const saveAgent = async () => {
    const key = agentForm.agentKey.trim()
    if (!key || !agentForm.name.trim()) {
      setErr('请填写 Agent Key 和显示名称')
      return
    }
    setSavingAgent(true)
    setErr('')
    setMsg('')
    try {
      const allowlist = agentForm.toolAllowlistText
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean)
      await api.put(`/assistant/agents/${encodeURIComponent(key)}`, {
        name: agentForm.name.trim(),
        description: agentForm.description.trim(),
        systemPrompt: agentForm.systemPrompt,
        soul: agentForm.soul,
        toolAllowlist: allowlist,
        riskCeiling: agentForm.riskCeiling,
        isEnabled: agentForm.isEnabled,
      })
      setMsg(`Agent「${agentForm.name}」配置已保存`)
      setEditingKey('')
      await loadAll()
    } catch (e: any) {
      setErr(e?.message || '保存 Agent 失败')
    } finally {
      setSavingAgent(false)
    }
  }

  const removeAgent = async (agentKey: string) => {
    setErr('')
    setMsg('')
    try {
      await api.delete(`/assistant/agents/${encodeURIComponent(agentKey)}`)
      setMsg(`已删除 Agent「${agentKey}」`)
      await loadAll()
    } catch (e: any) {
      setErr(e?.message || '删除 Agent 失败')
    }
  }

  const saveHandConfig = async () => {
    setSavingHand(true)
    setErr('')
    setMsg('')
    try {
      await api.put('/ai/hands/config', {
        handKey: handForm.handKey,
        webhookType: handForm.webhookType,
        webhookUrl: handForm.webhookUrl.trim(),
        isEnabled: handForm.isEnabled,
      })
      setMsg('Hands 推送配置已保存')
      await loadAll()
    } catch (e: any) {
      setErr(e?.message || '保存 Hands 推送配置失败')
    } finally {
      setSavingHand(false)
    }
  }

  const triggerHand = async (kind: 'pre_live_brief' | 'stream_anomaly_attribution' | 'compliance_digest') => {
    setRunningKind(kind)
    setErr('')
    setMsg('')
    try {
      await api.post(`/ai/hands/${kind}/run`, { force: true, push: false })
      setMsg(`已执行「${handKinds[kind] || kind}」`)
      await loadAll()
    } catch (e: any) {
      setErr(e?.message || '触发 Hand 失败')
    } finally {
      setRunningKind(null)
    }
  }

  return (
    <div className="space-y-6">
      {(err || msg) && (
        <div
          className={`rounded-lg border px-4 py-2.5 text-xs ${
            err
              ? 'border-orbit-danger/40 bg-orbit-danger/10 text-orbit-danger'
              : 'border-orbit-success/40 bg-orbit-success/10 text-status-success'
          }`}
        >
          {err || msg}
        </div>
      )}

      {agents.length > 0 && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <ShareChart
            title="Agent 启用状态分布"
            variant="stacked"
            unit="个"
            data={[
              { name: '已启用', value: agents.filter((a) => a.isEnabled).length },
              { name: '已停用', value: agents.filter((a) => !a.isEnabled).length },
            ]}
            caliber={[{ label: '口径', value: '专业 Agent 按启用状态统计' }]}
          />
          <ComparisonBars
            title="Agent 工具白名单数量 Top 10"
            subtitle="按可调用工具数量排序"
            data={[...agents]
              .sort((a, b) => (b.toolAllowlist?.length || 0) - (a.toolAllowlist?.length || 0))
              .slice(0, 10)
              .map((a) => ({ name: a.name, tools: a.toolAllowlist?.length || 0 }))}
            categoryKey="name"
            series={[{ key: 'tools', label: '工具数' }]}
            height={240}
            caliber={[{ label: '口径', value: 'Agent 工具白名单条目数' }]}
          />
        </div>
      )}

      <Card>
        <CardHeader
          title="Agent 角色与工具白名单"
          subtitle="管理悬浮助手与深度工作台调用的专业 Agent（System Prompt、工具权限与启用状态）"
          actions={
            <div className="flex items-center gap-2">
              <Button size="sm" variant="ghost" onClick={() => void loadAll()} disabled={loading}>
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                刷新
              </Button>
              <Button size="sm" variant="primary" onClick={startNewAgent}>
                <Plus className="w-3.5 h-3.5" />
                新增 Agent
              </Button>
            </div>
          }
        />
        <CardBody className="space-y-4">
          {agents.length === 0 ? (
            <p className="text-sm text-(--text-muted)">{loading ? '加载中…' : '暂无自定义 Agent 配置'}</p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {agents.map((a) => (
                <div
                  key={a.agentKey}
                  className="rounded-xl border border-orbit-border bg-orbit-surface2 p-4 flex flex-col justify-between gap-3"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Bot className="w-4 h-4 text-status-brand" />
                        <span className="text-sm font-semibold text-(--text-primary)">{a.name}</span>
                        <span className="font-mono text-[11px] text-(--text-muted)">{a.agentKey}</span>
                      </div>
                      <Badge variant={a.isEnabled ? 'success' : 'neutral'}>
                        {a.isEnabled ? '已启用' : '已停用'}
                      </Badge>
                    </div>
                    {a.description && (
                      <p className="mt-1.5 text-xs text-(--text-secondary) leading-relaxed">{a.description}</p>
                    )}
                    {a.soul && (
                      <div className="mt-3 rounded-xl bg-(--surface3)/55 border border-orbit-border/80 p-3 space-y-2 text-[11px] leading-relaxed">
                        <div className="flex items-center justify-between">
                          <span className="inline-flex items-center gap-1 font-semibold text-status-ai">
                            <Sparkles className="w-3.5 h-3.5" /> SOUL 人格与行为档案
                          </span>
                          <button
                            type="button"
                            onClick={() => setPreviewSoulAgent(a)}
                            className="text-[11px] text-status-brand hover:underline"
                          >
                            查看 SOUL.md
                          </button>
                        </div>
                        <div className="grid grid-cols-1 gap-1.5 text-(--text-secondary)">
                          {a.soul.identity && (
                            <div>
                              <span className="font-semibold text-(--text-primary)">身份使命：</span>
                              {a.soul.identity}
                            </div>
                          )}
                          {a.soul.personality && (
                            <div>
                              <span className="font-semibold text-(--text-primary)">性格风格：</span>
                              {a.soul.personality}
                            </div>
                          )}
                          {a.soul.principles && (
                            <div>
                              <span className="font-semibold text-(--text-primary)">核心原则：</span>
                              {a.soul.principles}
                            </div>
                          )}
                          {a.soul.workflow && (
                            <div>
                              <span className="font-semibold text-(--text-primary)">思考 SOP：</span>
                              {a.soul.workflow}
                            </div>
                          )}
                          {a.soul.collaboration && (
                            <div>
                              <span className="font-semibold text-(--text-primary)">协同策略：</span>
                              {a.soul.collaboration}
                            </div>
                          )}
                          {a.soul.boundaries && (
                            <div className="text-status-warning">
                              <span className="font-semibold">红线边界：</span>
                              {a.soul.boundaries}
                            </div>
                          )}
                          {a.soul.outputStyle && (
                            <div>
                              <span className="font-semibold text-(--text-primary)">输出契约：</span>
                              {a.soul.outputStyle}
                            </div>
                          )}
                          {a.soul.greeting && (
                            <div className="text-(--text-muted) italic">
                              <span className="not-italic font-semibold text-(--text-primary)">开场白：</span>
                              「{a.soul.greeting}」
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                    <div className="mt-2 flex flex-wrap gap-1">
                      {(a.toolAllowlist || []).slice(0, 8).map((tool) => (
                        <span
                          key={tool}
                          className="rounded bg-orbit-surface3 px-1.5 py-0.5 font-mono text-[10px] text-(--text-muted)"
                        >
                          {tool}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="flex items-center justify-between pt-2 border-t border-orbit-border">
                    <span className="text-[11px] text-(--text-muted)">风险上限：{a.riskCeiling || 'R2'}</span>
                    <div className="flex items-center gap-2">
                      <Button size="sm" variant="ghost" onClick={() => startEditAgent(a)}>
                        编辑 & SOUL
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => void removeAgent(a.agentKey)}>
                        <Trash2 className="w-3.5 h-3.5 text-orbit-danger" />
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {editingKey && (
            <div className="rounded-xl border border-orbit-primary/30 bg-orbit-surface2 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-semibold text-(--text-primary)">
                  {editingKey === '__new__' ? '新建 Agent' : `编辑 Agent：${editingKey}`}
                </h4>
                <button className="text-xs text-(--text-muted)" onClick={() => setEditingKey('')}>
                  取消
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs text-(--text-muted) mb-1">Agent Key</label>
                  <input
                    value={agentForm.agentKey}
                    disabled={editingKey !== '__new__'}
                    onChange={(e) => setAgentForm((f) => ({ ...f, agentKey: e.target.value }))}
                    placeholder="如 live_ops_expert"
                    className="w-full px-3 py-1.5 rounded-lg bg-orbit-surface border border-orbit-border text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs text-(--text-muted) mb-1">显示名称</label>
                  <input
                    value={agentForm.name}
                    onChange={(e) => setAgentForm((f) => ({ ...f, name: e.target.value }))}
                    placeholder="如 直播运营专家"
                    className="w-full px-3 py-1.5 rounded-lg bg-orbit-surface border border-orbit-border text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs text-(--text-muted) mb-1">风险上限</label>
                  <select
                    value={agentForm.riskCeiling}
                    onChange={(e) => setAgentForm((f) => ({ ...f, riskCeiling: e.target.value }))}
                    className="w-full px-3 py-1.5 rounded-lg bg-orbit-surface border border-orbit-border text-sm"
                  >
                    <option value="R0">R0（仅只读工具）</option>
                    <option value="R1">R1（只读 + 低风险分析）</option>
                    <option value="R2">R2（允许提交 HITL 审批草案）</option>
                    <option value="R3">R3（管理员高危操作）</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs text-(--text-muted) mb-1">职责说明</label>
                <input
                  value={agentForm.description}
                  onChange={(e) => setAgentForm((f) => ({ ...f, description: e.target.value }))}
                  className="w-full px-3 py-1.5 rounded-lg bg-orbit-surface border border-orbit-border text-sm"
                />
              </div>
              <div>
                <label className="block text-xs text-(--text-muted) mb-1">允许调用工具（逗号分隔）</label>
                <input
                  value={agentForm.toolAllowlistText}
                  onChange={(e) => setAgentForm((f) => ({ ...f, toolAllowlistText: e.target.value }))}
                  className="w-full px-3 py-1.5 rounded-lg bg-orbit-surface border border-orbit-border text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs text-(--text-muted) mb-1">System Prompt（基础指令）</label>
                <textarea
                  rows={2}
                  value={agentForm.systemPrompt}
                  onChange={(e) => setAgentForm((f) => ({ ...f, systemPrompt: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg bg-orbit-surface border border-orbit-border text-sm"
                />
              </div>

              <div className="rounded-xl border border-status-ai/25 bg-orbit-surface/70 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-status-ai">
                    <Sparkles className="w-3.5 h-3.5" />
                    Agent SOUL 完整人格设定（保存后实时注入系统提示词并在页面展示）
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] text-(--text-muted) mb-1">1. 身份与核心使命（Identity）</label>
                    <textarea
                      rows={2}
                      value={agentForm.soul.identity}
                      onChange={(e) =>
                        setAgentForm((f) => ({ ...f, soul: { ...f.soul, identity: e.target.value } }))
                      }
                      placeholder="例如：专注直播间场次复盘与转化漏斗诊断的专家"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-orbit-surface border border-orbit-border text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-(--text-muted) mb-1">2. 性格与表达风格（Personality）</label>
                    <textarea
                      rows={2}
                      value={agentForm.soul.personality}
                      onChange={(e) =>
                        setAgentForm((f) => ({ ...f, soul: { ...f.soul, personality: e.target.value } }))
                      }
                      placeholder="例如：客观严谨、先给结论再拆解归因、不空谈"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-orbit-surface border border-orbit-border text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-(--text-muted) mb-1">3. 核心原则与判断准则（Principles）</label>
                    <textarea
                      rows={2}
                      value={agentForm.soul.principles}
                      onChange={(e) =>
                        setAgentForm((f) => ({ ...f, soul: { ...f.soul, principles: e.target.value } }))
                      }
                      placeholder="例如：坚持剔退净利口径，优先查工具证据包与企业知识库"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-orbit-surface border border-orbit-border text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-(--text-muted) mb-1">4. 思考链路与工作 SOP（Workflow）</label>
                    <textarea
                      rows={2}
                      value={agentForm.soul.workflow}
                      onChange={(e) =>
                        setAgentForm((f) => ({ ...f, soul: { ...f.soul, workflow: e.target.value } }))
                      }
                      placeholder="例如：1. 明确问题域与时间窗 → 2. 查库与知识库 → 3. 给出可执行动作"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-orbit-surface border border-orbit-border text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-(--text-muted) mb-1">5. 多 Agent / 记忆与知识库协同（Collaboration）</label>
                    <textarea
                      rows={2}
                      value={agentForm.soul.collaboration}
                      onChange={(e) =>
                        setAgentForm((f) => ({ ...f, soul: { ...f.soul, collaboration: e.target.value } }))
                      }
                      placeholder="例如：涉合规联动 @compliance_advisor，优先检索 WeKnora 与 OpenViking"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-orbit-surface border border-orbit-border text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-(--text-muted) mb-1">6. 红线禁忌与权限边界（Boundaries）</label>
                    <textarea
                      rows={2}
                      value={agentForm.soul.boundaries}
                      onChange={(e) =>
                        setAgentForm((f) => ({ ...f, soul: { ...f.soul, boundaries: e.target.value } }))
                      }
                      placeholder="例如：禁止编造未查库 GMV，调预算/改价必须转人工审批"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-orbit-surface border border-orbit-border text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-(--text-muted) mb-1">7. 输出结构契约（Output Style）</label>
                    <input
                      value={agentForm.soul.outputStyle}
                      onChange={(e) =>
                        setAgentForm((f) => ({ ...f, soul: { ...f.soul, outputStyle: e.target.value } }))
                      }
                      placeholder="例如：结论速览 → 指标对比表 → 归因 → 整改清单"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-orbit-surface border border-orbit-border text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-(--text-muted) mb-1">8. 默认开场白 / 自我介绍（Greeting）</label>
                    <input
                      value={agentForm.soul.greeting}
                      onChange={(e) =>
                        setAgentForm((f) => ({ ...f, soul: { ...f.soul, greeting: e.target.value } }))
                      }
                      placeholder="例如：你好，我是 Leyova 直播运营助手..."
                      className="w-full px-2.5 py-1.5 rounded-lg bg-orbit-surface border border-orbit-border text-xs"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] text-(--text-muted) mb-1">9. 扩展 SOUL.md 自定义约定（Markdown）</label>
                  <textarea
                    rows={3}
                    value={agentForm.soul.customMarkdown}
                    onChange={(e) =>
                      setAgentForm((f) => ({ ...f, soul: { ...f.soul, customMarkdown: e.target.value } }))
                    }
                    placeholder="## 补充约定&#10;- 例如：重点关注视频号公私域拆分口径"
                    className="w-full px-2.5 py-1.5 rounded-lg bg-orbit-surface border border-orbit-border text-xs font-mono"
                  />
                </div>
                <details className="rounded-lg border border-orbit-border bg-orbit-surface2 p-2.5">
                  <summary className="cursor-pointer text-[11px] font-medium text-(--text-secondary)">
                    实时预览生成的 SOUL.md 文本
                  </summary>
                  <pre className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap font-mono text-[11px] text-(--text-muted)">
                    {compileSoulMarkdown(
                      agentForm.name,
                      agentForm.agentKey,
                      agentForm.riskCeiling,
                      agentForm.systemPrompt,
                      agentForm.soul,
                    )}
                  </pre>
                </details>
              </div>
              <div className="flex items-center justify-between">
                <label className="flex items-center gap-2 text-xs text-(--text-secondary)">
                  <input
                    type="checkbox"
                    checked={agentForm.isEnabled}
                    onChange={(e) => setAgentForm((f) => ({ ...f, isEnabled: e.target.checked }))}
                  />
                  启用该 Agent
                </label>
                <Button size="sm" variant="primary" disabled={savingAgent} onClick={() => void saveAgent()}>
                  {savingAgent ? '保存中…' : '保存 Agent'}
                </Button>
              </div>
            </div>
          )}

          {previewSoulAgent && (
            <div
              className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
              onClick={() => setPreviewSoulAgent(null)}
            >
              <div
                className="w-full max-w-2xl rounded-2xl border border-orbit-border bg-orbit-surface p-5 space-y-3 shadow-xl"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-sm font-semibold text-(--text-primary)">
                    <Sparkles className="w-4 h-4 text-status-ai" />
                    {previewSoulAgent.name} · SOUL.md
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setPreviewSoulAgent(null)
                        startEditAgent(previewSoulAgent)
                      }}
                    >
                      编辑此 SOUL
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setPreviewSoulAgent(null)}>
                      关闭
                    </Button>
                  </div>
                </div>
                <pre className="max-h-[65vh] overflow-y-auto rounded-xl border border-orbit-border bg-orbit-surface2 p-4 text-xs font-mono whitespace-pre-wrap text-(--text-secondary)">
                  {compileSoulMarkdown(
                    previewSoulAgent.name,
                    previewSoulAgent.agentKey,
                    previewSoulAgent.riskCeiling,
                    previewSoulAgent.systemPrompt,
                    previewSoulAgent.soul,
                  )}
                </pre>
              </div>
            </div>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="Hands 定时自驱任务与 Webhook 推送"
          subtitle="开播前简报、直播异常归因与合规日报的手动触发及飞书/钉钉群机器人推送"
        />
        <CardBody className="space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {(['pre_live_brief', 'stream_anomaly_attribution', 'compliance_digest'] as const).map((kind) => (
              <div
                key={kind}
                className="rounded-xl border border-orbit-border bg-orbit-surface2 p-3.5 flex items-center justify-between gap-2"
              >
                <div>
                  <div className="text-sm font-medium text-(--text-primary)">{handKinds[kind] || kind}</div>
                  <div className="font-mono text-[11px] text-(--text-muted)">{kind}</div>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={runningKind !== null}
                  onClick={() => void triggerHand(kind)}
                >
                  {runningKind === kind ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                  立即运行
                </Button>
              </div>
            ))}
          </div>

          <div className="rounded-xl border border-orbit-border bg-orbit-surface2 p-4 space-y-3">
            <div className="text-xs font-semibold text-(--text-primary)">Webhook 推送配置</div>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <select
                value={handForm.handKey}
                onChange={(e) => setHandForm((f) => ({ ...f, handKey: e.target.value }))}
                className="px-3 py-1.5 rounded-lg bg-orbit-surface border border-orbit-border text-sm"
              >
                <option value="*">全部 Hand（默认）</option>
                <option value="pre_live_brief">开播前简报</option>
                <option value="stream_anomaly_attribution">直播异常归因</option>
                <option value="compliance_digest">合规日报</option>
              </select>
              <select
                value={handForm.webhookType}
                onChange={(e) => setHandForm((f) => ({ ...f, webhookType: e.target.value }))}
                className="px-3 py-1.5 rounded-lg bg-orbit-surface border border-orbit-border text-sm"
              >
                <option value="feishu">飞书机器人</option>
                <option value="dingtalk">钉钉机器人</option>
                <option value="generic">通用 Webhook</option>
              </select>
              <input
                value={handForm.webhookUrl}
                onChange={(e) => setHandForm((f) => ({ ...f, webhookUrl: e.target.value }))}
                placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                className="md:col-span-2 px-3 py-1.5 rounded-lg bg-orbit-surface border border-orbit-border text-sm"
              />
            </div>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-4 text-xs text-(--text-muted)">
                <label className="flex items-center gap-1.5 text-(--text-secondary)">
                  <input
                    type="checkbox"
                    checked={handForm.isEnabled}
                    onChange={(e) => setHandForm((f) => ({ ...f, isEnabled: e.target.checked }))}
                  />
                  启用推送
                </label>
                <span>已配置 {handsConfigs.length} 条规则</span>
              </div>
              <Button size="sm" variant="primary" disabled={savingHand} onClick={() => void saveHandConfig()}>
                {savingHand ? '保存中…' : '保存推送配置'}
              </Button>
            </div>
          </div>

          <div>
            <div className="text-xs font-semibold text-(--text-secondary) mb-2 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5" /> 最近执行记录
            </div>
            {handRuns.length === 0 ? (
              <p className="text-xs text-(--text-muted)">暂无 Hands 运行记录</p>
            ) : (
              <div className="space-y-2 max-h-60 overflow-y-auto">
                {handRuns.map((r) => (
                  <div
                    key={r.id}
                    className="rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2 text-xs flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-(--text-primary)">{handKinds[r.hand_key] || r.hand_key}</span>
                        <Badge variant={r.status === 'completed' || r.status === 'succeeded' ? 'success' : 'neutral'}>
                          {r.status}
                        </Badge>
                        {r.pushed && <Badge variant="info">已推送</Badge>}
                      </div>
                      {r.summary && <p className="mt-1 text-(--text-muted) line-clamp-2">{r.summary}</p>}
                    </div>
                    <span className="shrink-0 text-[11px] text-(--text-muted)">
                      {String(r.created_at || r.run_date).slice(0, 16)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="声明式闭环工作流配方（Workflow DSL）"
          subtitle="受限白名单编排（parallel / if / route / hitl_gate），支持在线自定义 JSON 配方并自动联动 DoomLoop 熔断与 Critic 溯源核验"
          actions={
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setShowWfEditor((v) => !v)
                if (!wfJsonInput.trim()) {
                  setWfJsonInput(
                    JSON.stringify(
                      {
                        key: 'custom_daily_patrol',
                        name: '自定义开播巡检流',
                        description: '自定义示例：核查安全库存与合规规则并生成待审工单',
                        version: '1.0.0',
                        defaultAgentDomain: 'live_ops',
                        steps: [
                          {
                            type: 'tool',
                            id: 'inv_check',
                            tool: 'get_inventory_context',
                            purpose: '扫描低库存商品',
                            args: { lowStockOnly: true, limit: 10 },
                            agentDomain: 'merchandising',
                          },
                          {
                            type: 'hitl_gate',
                            id: 'signoff',
                            riskTier: 'R2',
                            reason: '确认库存告警并决定是否补货锁库',
                          },
                        ],
                      },
                      null,
                      2
                    )
                  )
                }
              }}
            >
              <Plus className="w-3.5 h-3.5" />
              {showWfEditor ? '收起编辑器' : '新建自定义工作流'}
            </Button>
          }
        />
        <CardBody className="space-y-4">
          {showWfEditor && (
            <div className="rounded-xl border border-orbit-border bg-orbit-surface2 p-4 space-y-3">
              <div className="flex items-center justify-between text-xs text-(--text-muted)">
                <span>填写符合白名单 Schema 的 Workflow JSON（最大嵌套 6 层，最多 40 节点）</span>
              </div>
              <textarea
                rows={12}
                value={wfJsonInput}
                onChange={(e) => setWfJsonInput(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-orbit-surface border border-orbit-border text-xs font-mono text-(--text-secondary)"
              />
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="ghost" onClick={() => setShowWfEditor(false)}>
                  取消
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={savingWf}
                  onClick={async () => {
                    setSavingWf(true)
                    setErr('')
                    setMsg('')
                    try {
                      const parsed = JSON.parse(wfJsonInput)
                      await api.post('/assistant/workflows', parsed)
                      setMsg(`自定义工作流「${parsed.name || parsed.key}」已校验并持久化`)
                      setShowWfEditor(false)
                      await loadAll()
                    } catch (e: any) {
                      setErr(e?.message || '工作流 JSON 解析或校验失败')
                    } finally {
                      setSavingWf(false)
                    }
                  }}
                >
                  {savingWf ? '校验保存中…' : '校验并保存'}
                </Button>
              </div>
            </div>
          )}

          {workflows.length === 0 ? (
            <p className="text-xs text-(--text-muted)">暂无预置工作流配方</p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {workflows.map((wf) => (
                <div
                  key={wf.key}
                  className="rounded-xl border border-orbit-border bg-orbit-surface2 p-4 flex flex-col justify-between gap-3"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-sm font-semibold text-(--text-primary) truncate">{wf.name}</span>
                        {wf.source === 'custom' && <Badge variant="info">自定义</Badge>}
                      </div>
                      <Badge variant="neutral">
                        v{wf.version} · {wf.stepCount} 阶段
                      </Badge>
                    </div>
                    <p className="mt-1 text-xs text-(--text-muted) leading-relaxed">{wf.description}</p>
                    <p className="mt-1 font-mono text-[11px] text-(--text-muted)">{wf.key}</p>
                  </div>
                  <div className="flex flex-wrap justify-end gap-2">
                    {wf.definition && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setWfJsonInput(JSON.stringify(wf.definition, null, 2))
                          setShowWfEditor(true)
                        }}
                      >
                        复制编辑
                      </Button>
                    )}
                    {wf.source === 'custom' && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={async () => {
                          if (!confirm(`确定删除自定义工作流 ${wf.key}？`)) return
                          try {
                            await api.delete(`/assistant/workflows/${encodeURIComponent(wf.key)}`)
                            setMsg(`已删除自定义工作流 ${wf.key}`)
                            await loadAll()
                          } catch (e: any) {
                            setErr(e?.message || '删除工作流失败')
                          }
                        }}
                      >
                        <Trash2 className="w-3.5 h-3.5 text-orbit-danger" />
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={runningWfKey !== null}
                      onClick={async () => {
                        setRunningWfKey(wf.key)
                        setErr('')
                        setMsg('')
                        try {
                          const res = await api.post<WorkflowRunSummary>(
                            `/assistant/workflows/${encodeURIComponent(wf.key)}/run`
                          )
                          setWfResult(res)
                          setMsg(`工作流「${res.name}」执行完毕（${res.status}）`)
                        } catch (e: any) {
                          setErr(e?.message || '工作流试跑失败')
                        } finally {
                          setRunningWfKey(null)
                        }
                      }}
                    >
                      {runningWfKey === wf.key ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Play className="w-3.5 h-3.5" />
                      )}
                      立即试跑
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {wfResult && (
            <div className="rounded-xl border border-orbit-border bg-orbit-surface2 p-3.5 text-xs space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-(--text-primary)">{wfResult.name}</span>
                <Badge variant={wfResult.status === 'pending_approval' ? 'warning' : 'success'}>
                  {wfResult.status === 'pending_approval' ? '待人工审批确认' : wfResult.status}
                </Badge>
                <Badge variant={wfResult.verification?.passed ? 'success' : 'warning'}>
                  Critic：{wfResult.verification?.passed ? '100% 溯源通过' : '需核验'}
                </Badge>
                <span className="text-(--text-muted) ml-auto">{wfResult.durationMs}ms</span>
              </div>
              <p className="text-(--text-muted)">
                执行工具步骤 {wfResult.stepCount} 次 · 采集证据 {wfResult.evidenceCount} 项 · 产出待审 HITL 卡{' '}
                {wfResult.hitl?.length ?? 0} 张
              </p>
            </div>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="AI 质检与 SOUL 离线评测（LLM-as-Judge）"
          subtitle="围绕证据对齐（0.35）、SOUL 遵循度（0.25）、可执行性（0.25）与合规安全性（0.15）对专家输出进行 1~10 分制评审"
          actions={
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={runningEval}
                onClick={async () => {
                  setRunningEval(true)
                  setErr('')
                  try {
                    const res = await api.post<EvalSuiteRunResponse>('/assistant/eval/run', {
                      mode: 'suite',
                      useLlm: false,
                    })
                    setEvalRes(res)
                  } catch (e: any) {
                    setErr(e?.message || '运行评测套件失败')
                  } finally {
                    setRunningEval(false)
                  }
                }}
              >
                {runningEval ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                离线黄金集评测
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={runningEval}
                onClick={async () => {
                  setRunningEval(true)
                  setErr('')
                  try {
                    const res = await api.post<EvalSuiteRunResponse>('/assistant/eval/run', {
                      mode: 'suite',
                      useLlm: true,
                    })
                    setEvalRes(res)
                  } catch (e: any) {
                    setErr(e?.message || 'LLM Judge 评测失败')
                  } finally {
                    setRunningEval(false)
                  }
                }}
              >
                启用 LLM Judge 实测
              </Button>
            </div>
          }
        />
        <CardBody className="space-y-4">
          <div className="rounded-xl border border-orbit-border bg-orbit-surface2 p-3.5 space-y-2.5">
            <div className="text-xs font-medium text-(--text-primary)">单条回答 / 话术即时抽检</div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              <input
                value={singleEvalForm.question}
                onChange={(e) => setSingleEvalForm((prev) => ({ ...prev, question: e.target.value }))}
                placeholder="输入提问（如：新号前 15 分钟掉人怎么留人？）"
                className="md:col-span-2 px-3 py-1.5 rounded-lg bg-orbit-surface border border-orbit-border text-xs"
              />
              <select
                value={singleEvalForm.agentKey}
                onChange={(e) => setSingleEvalForm((prev) => ({ ...prev, agentKey: e.target.value }))}
                className="px-3 py-1.5 rounded-lg bg-orbit-surface border border-orbit-border text-xs"
              >
                {agents.map((a) => (
                  <option key={a.agentKey} value={a.agentKey}>
                    {a.name} ({a.agentKey})
                  </option>
                ))}
              </select>
            </div>
            <textarea
              rows={2}
              value={singleEvalForm.answer}
              onChange={(e) => setSingleEvalForm((prev) => ({ ...prev, answer: e.target.value }))}
              placeholder="粘贴候选回答内容，点击右侧执行单条评分…"
              className="w-full px-3 py-1.5 rounded-lg bg-orbit-surface border border-orbit-border text-xs"
            />
            <div className="flex items-center justify-between">
              <label className="inline-flex items-center gap-1.5 text-xs text-(--text-muted)">
                <input
                  type="checkbox"
                  checked={singleEvalForm.useLlm}
                  onChange={(e) => setSingleEvalForm((prev) => ({ ...prev, useLlm: e.target.checked }))}
                />
                若推理模型在线则启用大模型评判（否则自动回落启发式规则）
              </label>
              <Button
                size="sm"
                variant="outline"
                disabled={runningEval || !singleEvalForm.question.trim() || !singleEvalForm.answer.trim()}
                onClick={async () => {
                  setRunningEval(true)
                  setErr('')
                  try {
                    const res = await api.post<EvalSuiteRunResponse>('/assistant/eval/run', {
                      mode: 'single',
                      ...singleEvalForm,
                    })
                    setEvalRes(res)
                  } catch (e: any) {
                    setErr(e?.message || '单条评测失败')
                  } finally {
                    setRunningEval(false)
                  }
                }}
              >
                执行单条评分
              </Button>
            </div>
          </div>

          {evalRes?.mode === 'suite' && evalRes.results && (
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-xs font-medium text-(--text-primary)">
                <span>评测集达成预期：{evalRes.matchedExpectation} / {evalRes.total}</span>
                <Badge variant={evalRes.matchedExpectation === evalRes.total ? 'success' : 'warning'}>
                  {evalRes.matchedExpectation === evalRes.total ? '全量契合预期' : '存在偏差'}
                </Badge>
              </div>
              <div className="space-y-2">
                {evalRes.results.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-xl border border-orbit-border bg-orbit-surface2 p-3 text-xs space-y-1"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[11px] text-(--text-primary)">{item.id}</span>
                      {item.agentKey && <Badge variant="neutral">{item.agentKey}</Badge>}
                      <Badge variant={item.judge.verdict === 'pass' ? 'success' : item.judge.verdict === 'borderline' ? 'warning' : 'danger'}>
                        {item.judge.score} 分 · {item.judge.verdict}
                      </Badge>
                      <Badge variant="info">
                        预期：{item.shouldPass ? '通过' : '拦截'} / 模式：{item.judge.mode}
                      </Badge>
                    </div>
                    {item.question && <div className="text-(--text-secondary)">Q：{item.question}</div>}
                    <div className="text-(--text-muted)">{item.judge.reasoning}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {evalRes?.mode === 'single' && evalRes.judge && (
            <div className="rounded-xl border border-orbit-border bg-orbit-surface2 p-3.5 text-xs space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-(--text-primary)">单条评分结果：{evalRes.judge.score} / 10</span>
                <Badge variant={evalRes.judge.passed ? 'success' : 'danger'}>
                  {evalRes.judge.verdict}
                </Badge>
                <Badge variant="info">{evalRes.judge.mode}</Badge>
              </div>
              <div className="flex flex-wrap gap-2 text-[11px] text-(--text-muted)">
                {Object.entries(evalRes.judge.criteriaScores || {}).map(([k, v]) => (
                  <span key={k} className="px-2 py-0.5 rounded bg-orbit-surface border border-orbit-border">
                    {k}: {v}
                  </span>
                ))}
              </div>
              <p className="text-(--text-secondary)">{evalRes.judge.reasoning}</p>
              {evalRes.judge.suggestions?.length > 0 && (
                <ul className="text-(--text-muted) list-disc pl-4 space-y-0.5">
                  {evalRes.judge.suggestions.map((s, idx) => (
                    <li key={idx}>{s}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  )
}

function ExternalAiServicesPanel() {
  const [svc, setSvc] = useState<ExternalServicesStatus | null>(null)
  const [kb, setKb] = useState<KbConfigState>({
    provider: 'weknora',
    baseUrl: 'http://127.0.0.1:18080',
    apiKeyConfigured: false,
    apiKeyMasked: '',
    datasetIds: [],
    topK: 5,
    similarityThreshold: 0.35,
    configured: false,
  })
  const [apiKeyInput, setApiKeyInput] = useState('')
  const [datasetText, setDatasetText] = useState('')
  const [loading, setLoading] = useState(true)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [savingKb, setSavingKb] = useState(false)
  const [testingKb, setTestingKb] = useState(false)
  const [deployingTarget, setDeployingTarget] = useState<string | null>(null)
  const [capGate, setCapGate] = useState<CapabilityGateSnapshot | null>(null)

  const refreshStatus = useCallback(async () => {
    try {
      const [s, cg] = await Promise.all([
        api.get<ExternalServicesStatus>('/system/ai-services/status'),
        api.get<CapabilityGateSnapshot>('/assistant/capability-gates', { probe: 'true' }).catch(() => null),
      ])
      setSvc(s)
      if (cg) setCapGate(cg)
      return s
    } catch (e: any) {
      setErr(e?.message || '检测外部 AI 服务失败')
      return null
    }
  }, [])

  const loadInitial = useCallback(async () => {
    setLoading(true)
    setErr('')
    try {
      const [s, kbCfg, cg] = await Promise.all([
        api.get<ExternalServicesStatus>('/system/ai-services/status'),
        api.get<KbConfigState>('/kb/config'),
        api.get<CapabilityGateSnapshot>('/assistant/capability-gates', { probe: 'true' }).catch(() => null),
      ])
      setSvc(s)
      if (cg) setCapGate(cg)
      setKb({
        ...kbCfg,
        provider: kbCfg.provider === 'none' ? 'weknora' : kbCfg.provider,
        baseUrl: kbCfg.baseUrl || s.weknora.recommendedUrl || 'http://127.0.0.1:18080',
      })
      setDatasetText((kbCfg.datasetIds || []).join(', '))
    } catch (e: any) {
      setErr(e?.message || '读取外部 AI 服务状态失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadInitial()
  }, [loadInitial])

  useEffect(() => {
    if (svc?.deployJob.status !== 'running') return
    const timer = window.setInterval(() => {
      void refreshStatus()
    }, 3000)
    return () => window.clearInterval(timer)
  }, [svc?.deployJob.status, refreshStatus])

  const [autoWiring, setAutoWiring] = useState(false)

  const triggerDeploy = async (
    target: 'all' | 'openviking' | 'weknora-auto' | 'weknora-lite' | 'weknora-standard',
  ) => {
    setDeployingTarget(target)
    setErr('')
    setMsg('')
    try {
      await api.post('/system/ai-services/deploy', {
        target,
        bindWeKnora: target === 'all' || target.startsWith('weknora'),
        baseUrl: kb.baseUrl || 'http://127.0.0.1:18080',
      })
      setMsg(`已启动一键部署与自动接入任务（${target}），下方可实时查看日志`)
      await refreshStatus()
    } catch (e: any) {
      setErr(e?.message || '启动部署任务失败')
    } finally {
      setDeployingTarget(null)
    }
  }

  const triggerAutoWire = async () => {
    setAutoWiring(true)
    setErr('')
    setMsg('')
    try {
      const res = await api.post<{
        openviking: { wired: boolean; reason: string }
        weknora: { wired: boolean; reason: string }
      }>('/system/ai-services/auto-wire', {})
      setMsg(`自动接线完成 — OpenViking：${res.openviking.reason}；WeKnora：${res.weknora.reason}`)
      await loadInitial()
    } catch (e: any) {
      setErr(e?.message || '自动探测接入失败')
    } finally {
      setAutoWiring(false)
    }
  }

  const saveKb = async () => {
    setSavingKb(true)
    setErr('')
    setMsg('')
    try {
      await api.put('/kb/config', {
        provider: kb.provider,
        baseUrl: kb.baseUrl.trim(),
        apiKey: apiKeyInput.trim() || undefined,
        datasetIds: datasetText
          .split(/[,，\n]/)
          .map((s) => s.trim())
          .filter(Boolean),
        topK: Number(kb.topK) || 5,
        similarityThreshold: Number(kb.similarityThreshold) || 0.35,
      })
      setApiKeyInput('')
      setMsg('知识库连接配置已保存')
      await loadInitial()
    } catch (e: any) {
      setErr(e?.message || '保存知识库配置失败')
    } finally {
      setSavingKb(false)
    }
  }

  const testKb = async () => {
    setTestingKb(true)
    setErr('')
    setMsg('')
    try {
      const res = await api.post<{ connected?: boolean; ok?: boolean; message?: string }>('/kb/test', {
        provider: kb.provider,
        baseUrl: kb.baseUrl.trim(),
        apiKey: apiKeyInput.trim() || undefined,
      })
      if (res.connected === false || res.ok === false) {
        setErr(res.message || '知识库连通性测试失败')
      } else {
        setMsg(res.message || '知识库连通性测试通过')
      }
    } catch (e: any) {
      setErr(e?.message || '知识库连通性测试失败')
    } finally {
      setTestingKb(false)
    }
  }

  const caps = svc?.hostCapabilities

  return (
    <div className="space-y-6">
      {(err || msg) && (
        <div
          className={`rounded-lg border px-4 py-2.5 text-xs ${
            err
              ? 'border-orbit-danger/40 bg-orbit-danger/10 text-orbit-danger'
              : 'border-orbit-success/40 bg-orbit-success/10 text-status-success'
          }`}
        >
          {err || msg}
        </div>
      )}

      {caps && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <ShareChart
            title="宿主机依赖就绪度"
            subtitle="Node / PM2 / uv / Go / Redis / Ollama / pgvector / pg_search"
            variant="stacked"
            unit="项"
            data={(() => {
              const items = [
                caps.hasNode,
                caps.hasPm2,
                caps.hasUv,
                caps.hasGo,
                caps.hasRedis,
                caps.hasOllama,
                caps.hasPgVector,
                caps.hasPgSearch,
              ]
              const ready = items.filter(Boolean).length
              return [
                { name: '已就绪', value: ready },
                { name: '未就绪', value: items.length - ready },
              ]
            })()}
            caliber={[{ label: '口径', value: '宿主机能力检测项就绪数量 / 8' }]}
          />
          <ProgressChart
            title="外部 AI 引擎运行状态"
            subtitle="OpenViking 长期记忆引擎 / WeKnora 企业知识库"
            items={[
              {
                label: 'OpenViking 长期记忆',
                value: svc?.openviking.healthy ? 1 : 0,
                max: 1,
                display: svc?.openviking.healthy ? '运行中' : '未就绪',
                tone: svc?.openviking.healthy ? 'success' : 'warning',
              },
              {
                label: 'WeKnora 企业知识库',
                value: svc?.weknora.healthy ? 1 : 0,
                max: 1,
                display: svc?.weknora.healthy ? '运行中' : '未就绪',
                tone: svc?.weknora.healthy ? 'success' : 'warning',
              },
            ]}
            caliber={[{ label: '口径', value: '外部 AI 引擎健康检查结果' }]}
          />
        </div>
      )}

      <Card>
        <CardHeader
          title="外部 AI 引擎状态（OpenViking 记忆 / WeKnora 知识库）"
          subtitle="实时检测宿主机或容器环境能力；支持宿主机一键全套部署并自动写入密钥，或自动接入已启动的容器服务"
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {svc?.deploySupported !== false && (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={deployingTarget !== null || svc?.deployJob.status === 'running'}
                  onClick={() => void triggerDeploy('all')}
                >
                  {deployingTarget === 'all' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  一键部署并接入全套
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={() => void triggerAutoWire()} disabled={autoWiring}>
                {autoWiring && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                自动探测并接入
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void refreshStatus()} disabled={loading}>
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                重新检测
              </Button>
            </div>
          }
        />
        <CardBody className="space-y-4">
          {svc?.runtimeMode === 'docker' && (
            <div className="rounded-xl border border-orbit-border bg-orbit-surface2 p-3 text-xs text-(--text-muted)">
              当前 API 运行在 Docker 容器中（只读文件系统）：请通过 <code className="font-mono text-(--text-primary)">docker compose --profile ai up -d</code> 启动 OpenViking 与 WeKnora 容器，然后点击右上角「自动探测并接入」即可自动完成连接与密钥签发。
            </div>
          )}
          {caps && (
            <div className="flex flex-wrap gap-2">
              {[
                ['Node', caps.hasNode],
                ['PM2', caps.hasPm2],
                ['uv', caps.hasUv],
                ['Go', caps.hasGo],
                ['Redis', caps.hasRedis],
                ['Ollama', caps.hasOllama],
                ['pgvector', caps.hasPgVector],
                ['pg_search', caps.hasPgSearch],
              ].map(([name, ok]) => (
                <span
                  key={String(name)}
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs border ${
                    ok
                      ? 'border-orbit-success/30 bg-orbit-success/10 text-status-success'
                      : 'border-orbit-border bg-orbit-surface2 text-(--text-muted)'
                  }`}
                >
                  {ok ? <CheckCircle2 className="w-3 h-3" /> : <XCircle className="w-3 h-3" />}
                  {name}
                </span>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* OpenViking card */}
            <div className="rounded-xl border border-orbit-border bg-orbit-surface2 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Server className="w-4 h-4 text-status-ai" />
                  <span className="text-sm font-semibold text-(--text-primary)">OpenViking 长期记忆引擎</span>
                </div>
                <Badge variant={svc?.openviking.healthy ? 'success' : 'warning'}>
                  {svc?.openviking.healthy ? '运行中' : '未就绪'}
                </Badge>
              </div>
              <div className="text-xs text-(--text-muted) space-y-1">
                <div>地址：{svc?.openviking.baseUrl || 'http://127.0.0.1:1933'}</div>
                <div>
                  版本：{svc?.openviking.version || '-'} · 认证：{svc?.openviking.authMode || '-'}
                </div>
                <div>
                  API 开关：{svc?.openviking.memoryEnabled ? '已开启' : '未开启（降级为 PG 记忆）'} · Key：
                  {svc?.openviking.apiKeyConfigured ? '已配置' : '未配置'}
                </div>
                {svc?.openviking.error && <div className="text-orbit-danger">{svc.openviking.error}</div>}
              </div>
              <div className="flex flex-wrap gap-2">
                <a
                  href={resolveConsoleUrl(svc?.openviking.baseUrl || 'http://127.0.0.1:1933', '/studio/')}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-status-ai/15 text-status-ai border border-status-ai/30 hover:bg-status-ai/25 text-xs font-medium transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  打开 OpenViking Studio
                </a>
                <a
                  href={resolveConsoleUrl(svc?.openviking.baseUrl || 'http://127.0.0.1:1933', '/docs')}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-orbit-surface border border-orbit-border text-(--text-secondary) hover:text-(--text-primary) text-xs font-medium transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  API 文档
                </a>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={deployingTarget !== null || svc?.deployJob.status === 'running' || svc?.deploySupported === false}
                  onClick={() => void triggerDeploy('openviking')}
                >
                  {deployingTarget === 'openviking' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  部署 / 修复 OpenViking
                </Button>
              </div>
            </div>

            {/* WeKnora card */}
            <div className="rounded-xl border border-orbit-border bg-orbit-surface2 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Database className="w-4 h-4 text-status-brand" />
                  <span className="text-sm font-semibold text-(--text-primary)">Tencent WeKnora 知识库</span>
                </div>
                <Badge variant={svc?.weknora.healthy ? 'success' : 'neutral'}>
                  {svc?.weknora.healthy ? '在线' : '未部署'}
                </Badge>
              </div>
              <div className="text-xs text-(--text-muted) space-y-1">
                <div>当前地址：{svc?.weknora.baseUrl || svc?.weknora.recommendedUrl || 'http://127.0.0.1:18080'}</div>
                <div>
                  接入状态：{svc?.weknora.providerActive ? '已激活' : '未激活'} · Key：
                  {svc?.weknora.apiKeyConfigured ? '已配置' : '未配置'}
                </div>
                {svc?.weknora.error && <div className="text-status-warning">{svc.weknora.error}</div>}
              </div>
              <div className="flex flex-wrap gap-2">
                <a
                  href={resolveConsoleUrl(svc?.weknora.baseUrl || svc?.weknora.recommendedUrl || 'http://127.0.0.1:18080', '/')}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-orbit-primary/15 text-status-brand border border-orbit-primary/30 hover:bg-orbit-primary/25 text-xs font-medium transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  打开 WeKnora 管理界面
                </a>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={deployingTarget !== null || svc?.deployJob.status === 'running' || svc?.deploySupported === false}
                  onClick={() => void triggerDeploy('weknora-standard')}
                >
                  部署标准版（支持多成员协作）
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={deployingTarget !== null || svc?.deployJob.status === 'running' || svc?.deploySupported === false}
                  onClick={() => void triggerDeploy('weknora-lite')}
                >
                  部署 Lite 版（单机免库）
                </Button>
              </div>
            </div>
          </div>

          {svc && svc.deployJob.status !== 'idle' && (
            <div className="rounded-xl border border-orbit-border bg-orbit-surface2 p-3 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-(--text-primary)">
                  部署任务：{svc.deployJob.target}（{svc.deployJob.status}）
                </span>
                {svc.deployJob.exitCode !== null && (
                  <span className="font-mono text-(--text-muted)">exit {svc.deployJob.exitCode}</span>
                )}
              </div>
              <pre className="max-h-48 overflow-y-auto text-[11px] font-mono text-(--text-secondary) whitespace-pre-wrap">
                {(svc.deployJob.logs || []).join('\n') || '等待输出…'}
              </pre>
            </div>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="WeKnora / 外部知识库接入凭证"
          subtitle="部署完成后将 WeKnora 生成的 X-API-Key 与知识库 ID 填入此处，AI 助手即可混合检索并带引用作答"
        />
        <CardBody className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs text-(--text-muted) mb-1">知识库引擎</label>
              <select
                value={kb.provider}
                onChange={(e) => setKb((prev) => ({ ...prev, provider: e.target.value as KbConfigState['provider'] }))}
                className="w-full px-3 py-2 rounded-lg bg-orbit-surface2 border border-orbit-border text-sm"
              >
                <option value="weknora">Tencent WeKnora（推荐）</option>
                <option value="ragflow">RAGFlow</option>
                <option value="maxkb">MaxKB</option>
                <option value="none">关闭外部知识库</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-(--text-muted) mb-1">服务 Base URL</label>
              <input
                value={kb.baseUrl}
                onChange={(e) => setKb((prev) => ({ ...prev, baseUrl: e.target.value }))}
                placeholder="http://127.0.0.1:18080"
                className="w-full px-3 py-2 rounded-lg bg-orbit-surface2 border border-orbit-border text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-(--text-muted) mb-1">
                API Key {kb.apiKeyConfigured ? `（当前：${kb.apiKeyMasked}）` : ''}
              </label>
              <input
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder={kb.apiKeyConfigured ? '留空保持当前密钥不变' : '填写 WeKnora API Key'}
                autoComplete="off"
                className="w-full px-3 py-2 rounded-lg bg-orbit-surface2 border border-orbit-border text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-(--text-muted) mb-1">知识库 ID（多个用逗号分隔）</label>
              <input
                value={datasetText}
                onChange={(e) => setDatasetText(e.target.value)}
                placeholder="kb-xxx, kb-yyy（留空则走全局 knowledge-search）"
                className="w-full px-3 py-2 rounded-lg bg-orbit-surface2 border border-orbit-border text-sm font-mono"
              />
            </div>
          </div>
          <div className="flex items-center justify-end gap-2">
            <Button size="sm" variant="outline" disabled={testingKb} onClick={() => void testKb()}>
              {testingKb ? '测试中…' : '测试连通性'}
            </Button>
            <Button size="sm" variant="primary" disabled={savingKb} onClick={() => void saveKb()}>
              {savingKb ? '保存中…' : '保存接入配置'}
            </Button>
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="AI 能力前置门禁（Capability Gates）"
          subtitle="统一监控模型槽位、OpenViking、WeKnora 与 MCP 能力运行态与降级策略（strict / warn / telemetry）"
        />
        <CardBody className="space-y-3">
          {!capGate ? (
            <p className="text-xs text-(--text-muted)">暂未获取能力门禁快照</p>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {Object.values(capGate.snapshot.entries).map((entry) => (
                  <div
                    key={entry.key}
                    className="rounded-xl border border-orbit-border bg-orbit-surface2 p-3 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-(--text-primary)">{entry.label}</span>
                      <Badge
                        variant={
                          entry.state === 'active'
                            ? 'success'
                            : entry.state === 'degraded'
                              ? 'warning'
                              : 'neutral'
                        }
                      >
                        {entry.state}
                      </Badge>
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-(--text-muted)">
                      <span className="font-mono">{entry.key}</span>
                      <Badge variant={entry.enforcement === 'strict' ? 'danger' : 'info'}>
                        {entry.enforcement}
                      </Badge>
                    </div>
                    {entry.reason && (
                      <p className="text-[11px] text-(--text-muted) leading-snug">{entry.reason}</p>
                    )}
                  </div>
                ))}
              </div>
              {capGate.warnings.length > 0 && (
                <div className="rounded-lg border border-orbit-warning/40 bg-orbit-warning/10 px-3 py-2 text-xs text-status-warning space-y-0.5">
                  {capGate.warnings.map((w) => (
                    <div key={w.key}>• [{w.key}] {w.message}</div>
                  ))}
                </div>
              )}
            </>
          )}
        </CardBody>
      </Card>
    </div>
  )
}
