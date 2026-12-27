import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { UserCheck, Users, Check, RefreshCw, CalendarDays, ArrowRight } from 'lucide-react'
import { cn } from '@/utils/cn'
import { toast } from '@/utils/toast'
import { api } from '@/services/api'
import { usePlatform } from '@/hooks/usePlatform'
import { ComparisonBars } from '@/components/charts'
import { shanghaiToday } from '@/utils/date'

type PairingStatus = 'good' | 'neutral' | 'bad' | 'unknown'
type ControllerConfidence = 'high' | 'medium' | 'low' | 'none'

interface ControllerRecommendation {
  id: number | null
  name: string
  source: string
  score: number
  confidence: ControllerConfidence
  dataSource: string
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
  conflictWarning?: boolean
  reason: string
}

interface ControllerAlternative {
  id: number | null
  name: string
  source: string
  score: number
  pairSessions: number
  pairLiftPct: number | null
  pairingStatus: PairingStatus
}

interface ControllerInsightsPair {
  anchorName: string
  controllerName: string
  sessions: number
  avgGmv: number
  anchorBaselineGmv: number
  liftPct: number
}

interface ControllerInsights {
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

interface SchedulePlanItem {
  id: string
  slotKey: string
  slotName: string
  trait: string
  /** 推荐接口返回的主播 id，应用排班时作为 scheduleItems[].leadAnchor.id 传给后端 */
  leadAnchorId?: number
  supportAnchorId?: number
  recommendedAnchor: string
  supportAnchor?: string
  controller: ControllerRecommendation | null
  controllerAlternatives: ControllerAlternative[]
  controllerImpactPct: number | null
  expectedGmv: number
  expectedGmvAdjusted: number
  matchScore: number
  reason: string
  applied: boolean
}

interface RoomOption {
  id: number
  name: string
  platform?: string
  platform_code?: string
}

const PAIRING_LABEL: Record<PairingStatus, string> = {
  good: '协同良好',
  neutral: '协同一般',
  bad: '协同偏差',
  unknown: '样本不足',
}

const PAIRING_CLASS: Record<PairingStatus, string> = {
  good: 'bg-orbit-success/15 text-status-success border-orbit-success/30',
  neutral: 'bg-orbit-surface2 text-(--text-muted) border-orbit-border',
  bad: 'bg-orbit-danger/15 text-status-danger border-orbit-danger/30',
  unknown: 'bg-orbit-surface2 text-(--text-muted) border-orbit-border',
}

const CONFIDENCE_LABEL: Record<ControllerConfidence, string> = {
  high: '置信度高',
  medium: '置信度中',
  low: '置信度低',
  none: '无数据',
}

export function AiOpsScheduleRecommendPage() {
  const navigate = useNavigate()
  const { currentPlatform } = usePlatform()
  const [plans, setPlans] = useState<SchedulePlanItem[]>([])
  const [controllerInsights, setControllerInsights] = useState<ControllerInsights | null>(null)
  const [loading, setLoading] = useState(true)
  const [rooms, setRooms] = useState<RoomOption[]>([])
  const [selectedRoomId, setSelectedRoomId] = useState<number | null>(null)
  const [targetDate, setTargetDate] = useState<string>(() => shanghaiToday(1))

  const loadRecommendations = async (): Promise<boolean> => {
    setLoading(true)
    try {
      const platCode = currentPlatform?.platform_code
      const [res, meta]: [any, any] = await Promise.all([
        api.get('/schedule/recommendations', {
          ...(platCode ? { platform: platCode } : {}),
          date: targetDate,
        }),
        api.get('/schedule/meta').catch(() => null),
      ])
      if (Array.isArray(meta?.rooms) && meta.rooms.length > 0) {
        setRooms(meta.rooms)
        const matched = platCode
          ? meta.rooms.find((r: RoomOption) => r.platform_code === platCode || r.platform === currentPlatform?.platform_name)
          : null
        const picked = matched || meta.rooms[0]
        setSelectedRoomId((prev) => {
          if (prev && meta.rooms.some((r: RoomOption) => Number(r.id) === prev && (!platCode || r.platform_code === platCode))) {
            return prev
          }
          return Number(picked.id)
        })
      }
      const data = res?.data || res || {}
      const schedule = data.schedule || []
      setControllerInsights(data.controllerInsights || null)
      if (Array.isArray(schedule) && schedule.length > 0) {
        setPlans(schedule.map((s: any, idx: number) => ({
          id: `REC-${s.slotKey.toUpperCase()}-${idx + 1}`,
          slotKey: s.slotKey,
          slotName: s.slotName,
          trait: s.trait,
          leadAnchorId: s.leadAnchor?.id != null ? Number(s.leadAnchor.id) : undefined,
          supportAnchorId: s.supportAnchor?.id != null ? Number(s.supportAnchor.id) : undefined,
          recommendedAnchor: `${s.leadAnchor?.name || '签约主播'} (主讲)`,
          supportAnchor: s.supportAnchor?.name ? `${s.supportAnchor.name} (助播)` : undefined,
          controller: s.controller || null,
          controllerAlternatives: Array.isArray(s.controllerAlternatives) ? s.controllerAlternatives : [],
          controllerImpactPct: s.controllerImpactPct != null ? Number(s.controllerImpactPct) : null,
          expectedGmv: s.expectedGmv || 0,
          expectedGmvAdjusted: s.expectedGmvAdjusted != null ? Number(s.expectedGmvAdjusted) : (s.expectedGmv || 0),
          matchScore: Math.round(s.leadAnchor?.score || 85),
          reason: s.aiReason || '根据主播人效模型与该时段货盘风格画像匹配。',
          applied: false,
        })))
      } else {
        setPlans([])
      }
      return true
    } catch {
      setPlans([])
      setControllerInsights(null)
      toast.error('排班推荐加载失败，请稍后重试')
      return false
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadRecommendations()
  }, [currentPlatform?.platform_code, targetDate])

  const handleApply = async (id: string, plan: SchedulePlanItem) => {
    // 后端 apply-recommendation 契约：{ targetDate, roomId, scheduleItems: [{ slotKey, slotName, leadAnchor: { id }, supportAnchor?: { id }, controller?: { id, name, source } }] }
    if (plan.leadAnchorId == null) {
      toast.error('该推荐方案缺少主播信息，无法应用排班')
      return
    }
    if (selectedRoomId == null) {
      toast.error('暂无可用直播间，请先在直播间管理中创建后再应用排班')
      return
    }
    try {
      const res: any = await api.post('/schedule/apply-recommendation', {
        targetDate,
        roomId: selectedRoomId,
        scheduleItems: [
          {
            slotKey: plan.slotKey,
            slotName: plan.slotName,
            leadAnchor: { id: plan.leadAnchorId },
            ...(plan.supportAnchorId ? { supportAnchor: { id: plan.supportAnchorId } } : {}),
            ...(plan.controller
              ? {
                  controller: {
                    id: plan.controller.id,
                    name: plan.controller.name,
                    source: plan.controller.source,
                  },
                }
              : {}),
          },
        ],
      })
      const createdCount = Number(res?.createdCount ?? 0)
      const conflicts = Array.isArray(res?.conflicts) ? res.conflicts : []
      if (createdCount === 0 && conflicts.length > 0) {
        toast.error(conflicts[0]?.reason || '该时段主播/中控已有排班冲突，未能应用')
        return
      }
    } catch (err) {
      toast.error(`采纳推荐方案失败：${(err as Error).message || '请稍后重试'}`)
      return
    }
    setPlans(prev => prev.map(p => p.id === id ? { ...p, applied: true } : p))
    const roomName = rooms.find(r => Number(r.id) === selectedRoomId)?.name || '直播间'
    const controllerText = plan.controller ? `，中控：${plan.controller.name}` : ''
    toast.success(`已应用至 ${targetDate}（${roomName}）${controllerText}，可在排班日历查看。`)
  }

  const handleRecalculate = async () => {
    const ok = await loadRecommendations()
    if (ok) toast.success('已根据最新主播绩效、中控协同与场次动销重新运算排班推荐。')
  }

  const pairMap = new Map<string, ControllerInsightsPair>()
  for (const p of [...(controllerInsights?.bestPairs || []), ...(controllerInsights?.worstPairs || [])]) {
    pairMap.set(`${p.controllerName}::${p.anchorName}`, p)
  }
  const pairChartData = Array.from(pairMap.values()).map((p) => ({
    name: `${p.controllerName} × ${p.anchorName}`,
    liftPct: p.liftPct,
  }))
  const controllerScoreData = plans
    .filter((p) => p.controller)
    .map((p) => ({
      name: p.slotName,
      controllerScore: p.controller!.score,
      pairLiftPct: p.controller!.pairLiftPct ?? 0,
    }))
  const availability = controllerInsights?.dataAvailability

  return (
    <div className="flex-1 bg-orbit-bg text-(--text-primary) min-h-0 overflow-y-auto p-6 lg:p-8 space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-orbit-border">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-orbit-success/20 text-status-ai border border-orbit-success/30">
              工作面 4 · 人效与排班
            </span>
            <span className="text-xs text-(--text-muted) font-mono">HRBP 与运营协同专区</span>
          </div>
          <h1 className="text-2xl font-extrabold tracking-tight text-(--text-primary) flex items-center gap-2">
            AI 智能排班推荐
            <span className="text-xs px-2 py-0.5 rounded bg-orbit-success/10 text-status-success border border-orbit-success/20 font-normal">
              时段×货盘×主播×中控 四维匹配
            </span>
          </h1>
          <p className="text-sm text-(--text-muted) mt-0.5">
            结合场次规划货盘、历史时段承接数据与中控协同表现，智能匹配最适主播与中控并生成排班草案。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 rounded-xl border border-orbit-border bg-orbit-surface2 px-3 py-1.5 text-xs text-(--text-muted)">
            <CalendarDays className="w-3.5 h-3.5 text-orbit-primary" />
            <span>应用日期</span>
            <input
              type="date"
              value={targetDate}
              onChange={(e) => setTargetDate(e.target.value)}
              className="bg-transparent text-(--text-primary) outline-none"
            />
          </label>
          {rooms.length > 0 && (
            <select
              value={selectedRoomId ?? ''}
              onChange={(e) => setSelectedRoomId(Number(e.target.value))}
              className="rounded-xl border border-orbit-border bg-orbit-surface2 px-3 py-2 text-xs text-(--text-primary) outline-none"
            >
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
          )}
          <button
            onClick={() => navigate(`/anchors/live-schedule?date=${targetDate}`)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-orbit-border bg-orbit-surface2 hover:bg-(--hover-bg) text-xs font-medium text-(--text-secondary) transition-colors"
          >
            <span>查看排班日历</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={handleRecalculate}
            disabled={loading}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-orbit-surface2 border border-orbit-border hover:bg-(--hover-bg) text-xs font-semibold text-(--text-muted) transition-colors disabled:opacity-50"
          >
            <RefreshCw className={cn("w-3.5 h-3.5 text-status-ai", loading && "animate-spin")} />
            <span>重新运算排班推荐</span>
          </button>
        </div>
      </div>

      {!loading && controllerInsights && availability && (
        availability.controllerCount === 0 ? (
          <div className="rounded-xl border border-orbit-warning/30 bg-orbit-warning/10 px-4 py-3 text-xs text-status-warning">
            当前暂无中控档案，无法评估中控影响；请先在账号/人员管理中维护中控角色。
          </div>
        ) : availability.controllerSessionCount === 0 ? (
          <div className="rounded-xl border border-orbit-warning/30 bg-orbit-warning/10 px-4 py-3 text-xs text-status-warning">
            中控历史协同数据不足，以下推荐基于可用性均衡，不代表绩效结论；建议在排班中补充中控后积累数据。
          </div>
        ) : null
      )}

      {loading ? (
        <div className="flex items-center justify-center p-12 text-status-ai">
          <div className="w-8 h-8 border-2 border-orbit-success border-t-transparent rounded-full animate-spin" />
        </div>
      ) : plans.length === 0 ? (
        <div className="p-12 text-center rounded-2xl border border-orbit-border bg-orbit-surface text-(--text-muted)">
          暂无排班推荐数据
        </div>
      ) : (
        <div className="space-y-4">
          <ComparisonBars
            title="时段推荐匹配度与预估产出"
            subtitle="匹配度越高、预估产出越大，越建议优先采纳"
            data={plans.map((p) => ({
              name: p.slotName,
              matchScore: p.matchScore,
              expectedGmv: p.expectedGmv,
            }))}
            categoryKey="name"
            series={[
              { key: 'matchScore', label: '匹配度' },
              { key: 'expectedGmv', label: '预估产出' },
            ]}
            height={240}
            caliber={[{ label: '口径', value: '主播人效模型 × 时段货盘风格匹配' }]}
          />

          {availability && availability.controllerCount > 0 && (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              <ComparisonBars
                title="各时段推荐中控协同匹配度"
                subtitle="中控人效 × 与主讲主播的历史协同增益"
                data={controllerScoreData}
                categoryKey="name"
                series={[
                  { key: 'controllerScore', label: '中控匹配度' },
                  { key: 'pairLiftPct', label: '协同增益(%)' },
                ]}
                height={240}
                caliber={[{ label: '口径', value: '中控匹配分 0-100；协同增益为协同场均 GMV 相对主播基线的偏差（%），样本 ≥2 场才判定好坏' }]}
              />
              <ComparisonBars
                title="中控 × 主播历史协同增益"
                subtitle="协同场次 ≥ 2 的组合；正值高于主播基线，负值低于基线"
                data={pairChartData}
                categoryKey="name"
                series={[{ key: 'liftPct', label: '协同增益(%)' }]}
                height={240}
                caliber={[{ label: '口径', value: '仅统计协同场次 ≥ 2 的主播 × 中控组合，取最好/最差各 Top 5' }]}
              />
            </div>
          )}

          {controllerInsights && availability?.hasPairData && (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              <div className="rounded-2xl border border-orbit-border bg-orbit-surface p-4 space-y-2">
                <div className="text-sm font-bold text-(--text-primary)">中控协同表现较好 Top 5</div>
                {controllerInsights.bestPairs.length === 0 ? (
                  <div className="text-xs text-(--text-muted)">暂无满足样本门槛的协同组合</div>
                ) : (
                  controllerInsights.bestPairs.map((p) => (
                    <div key={`best-${p.controllerName}-${p.anchorName}`} className="flex items-center justify-between gap-2 text-xs">
                      <span className="truncate text-(--text-secondary)">{p.controllerName} × {p.anchorName}</span>
                      <span className="flex items-center gap-2 shrink-0 font-mono">
                        <span className="text-(--text-muted)">{p.sessions} 场</span>
                        <span className="text-status-success font-semibold">{p.liftPct > 0 ? '+' : ''}{p.liftPct}%</span>
                      </span>
                    </div>
                  ))
                )}
              </div>
              <div className="rounded-2xl border border-orbit-border bg-orbit-surface p-4 space-y-2">
                <div className="text-sm font-bold text-(--text-primary)">中控协同表现较差 Top 5</div>
                {controllerInsights.worstPairs.length === 0 ? (
                  <div className="text-xs text-(--text-muted)">暂无满足样本门槛的协同组合</div>
                ) : (
                  controllerInsights.worstPairs.map((p) => (
                    <div key={`worst-${p.controllerName}-${p.anchorName}`} className="flex items-center justify-between gap-2 text-xs">
                      <span className="truncate text-(--text-secondary)">{p.controllerName} × {p.anchorName}</span>
                      <span className="flex items-center gap-2 shrink-0 font-mono">
                        <span className="text-(--text-muted)">{p.sessions} 场</span>
                        <span className={p.liftPct < 0 ? 'text-status-danger font-semibold' : 'text-status-success font-semibold'}>
                          {p.liftPct > 0 ? '+' : ''}{p.liftPct}%
                        </span>
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {plans.map((p) => (
            <div
              key={p.id}
              className={cn(
                "p-6 rounded-2xl border backdrop-blur-xl transition-all shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-4",
                p.applied
                  ? "border-orbit-success/30 bg-orbit-success/15"
                  : "border-orbit-border bg-orbit-surface hover:border-orbit-success/30"
              )}
            >
              <div className="space-y-2 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-mono font-bold px-2 py-0.5 rounded bg-orbit-surface2 border border-orbit-border text-(--text-muted)">
                    {p.id}
                  </span>
                  <span className="text-sm font-bold text-(--text-primary)">{p.slotName}</span>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-orbit-success/10 text-status-ai border border-orbit-success/20 font-mono">
                    匹配度 {p.matchScore}%
                  </span>
                  {p.expectedGmv > 0 && (
                    <span className="text-xs font-mono text-status-success font-semibold">
                      主播基线预估: ¥{p.expectedGmv.toLocaleString()}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-4 text-sm text-(--text-secondary) font-medium">
                  <div className="flex items-center gap-1.5">
                    <UserCheck className="w-4 h-4 text-status-ai" />
                    <span>首发主讲：<strong className="text-(--text-primary)">{p.recommendedAnchor}</strong></span>
                  </div>
                  {p.supportAnchor && (
                    <div className="flex items-center gap-1 text-(--text-muted) text-xs">
                      <span>副播搭配：{p.supportAnchor}</span>
                    </div>
                  )}
                </div>

                <div className="space-y-2 rounded-xl border border-orbit-border bg-orbit-surface2/50 px-3 py-2.5">
                  <div className="flex flex-wrap items-center gap-2 text-sm text-(--text-secondary)">
                    <div className="flex items-center gap-1.5">
                      <Users className="w-4 h-4 text-orbit-primary" />
                      <span>
                        推荐中控：
                        {p.controller ? (
                          <strong className="text-(--text-primary)">{p.controller.name}</strong>
                        ) : (
                          <span className="text-(--text-muted)">暂无可用中控档案</span>
                        )}
                      </span>
                    </div>
                    {p.controller && (
                      <>
                        <span className="text-xs px-2 py-0.5 rounded-full bg-orbit-primary/10 text-orbit-primary border border-orbit-primary/20 font-mono">
                          协同匹配度 {p.controller.score}
                        </span>
                        <span className="text-xs px-2 py-0.5 rounded-full bg-orbit-surface border border-orbit-border text-(--text-muted) font-mono">
                          {CONFIDENCE_LABEL[p.controller.confidence]}
                        </span>
                        <span className={cn(
                          "text-xs px-2 py-0.5 rounded-full border font-mono",
                          PAIRING_CLASS[p.controller.pairingStatus],
                        )}>
                          {PAIRING_LABEL[p.controller.pairingStatus]}
                        </span>
                        {p.controller.conflictWarning && (
                          <span className="text-xs px-2 py-0.5 rounded-full bg-orbit-danger/15 text-status-danger border border-orbit-danger/30 font-mono">
                            时段冲突
                          </span>
                        )}
                      </>
                    )}
                  </div>

                  {p.controller && (
                    <>
                      <p className="text-xs text-(--text-muted)">
                        {p.controller.pairSessions > 0 && p.controller.pairLiftPct != null
                          ? `历史协同 ${p.controller.pairSessions} 场 · 协同场均 GMV ¥${p.controller.pairAvgGmv.toLocaleString()} · 较主播基线 ${p.controller.pairLiftPct > 0 ? '+' : ''}${p.controller.pairLiftPct}%`
                          : '暂无历史协同数据'}
                        {p.controller.slotSessions > 0
                          ? ` · 该时段 ${p.controller.slotSessions} 场，场均 ¥${p.controller.slotAvgGmv.toLocaleString()}`
                          : ''}
                      </p>
                      {p.controllerAlternatives.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-(--text-muted)">
                          <span>备选中控：</span>
                          {p.controllerAlternatives.map((a) => (
                            <span
                              key={`${a.name}-${a.source}`}
                              className="px-1.5 py-0.5 rounded bg-orbit-surface border border-orbit-border font-mono"
                            >
                              {a.name} {a.score}
                            </span>
                          ))}
                        </div>
                      )}
                      {p.controllerImpactPct != null && (
                        <div className="text-xs font-mono text-status-success font-semibold">
                          中控协同预估：¥{p.expectedGmvAdjusted.toLocaleString()}（{p.controllerImpactPct > 0 ? '+' : ''}{p.controllerImpactPct}%）
                        </div>
                      )}
                    </>
                  )}
                </div>

                <p className="text-xs text-(--text-muted) leading-relaxed max-w-3xl">
                  {p.reason}
                </p>
              </div>

              <div className="shrink-0">
                {p.applied ? (
                  <div className="flex items-center gap-2">
                    <span className="px-4 py-2 rounded-xl text-xs font-semibold bg-orbit-success/10 text-status-success border border-orbit-success/30 flex items-center gap-1.5">
                      <Check className="w-4 h-4" />
                      <span>已应用至 {targetDate} 排班</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => navigate(`/anchors/live-schedule?date=${targetDate}`)}
                      className="px-3 py-2 rounded-xl border border-orbit-border text-xs font-medium text-(--text-secondary) hover:text-(--text-primary) hover:bg-(--hover-bg) transition-colors"
                    >
                      去日历查看 →
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => handleApply(p.id, p)}
                    className="px-5 py-2.5 rounded-xl bg-linear-to-r from-orbit-success to-orbit-primary hover:from-orbit-success hover:to-orbit-primary text-white text-xs font-bold shadow-md transition-all"
                  >
                    采纳并更新排班
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
