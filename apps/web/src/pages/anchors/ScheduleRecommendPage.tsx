import React, { useState, useEffect } from 'react'
import { Calendar, Sparkles, Clock, Check } from 'lucide-react'
import { Card } from '@/components/ui/Card'
import { api } from '@/services/api'
import { usePlatform } from '@/hooks/usePlatform'
import { toast } from '@/utils/toast'
import { shanghaiToday } from '@/utils/date'

interface ScheduleItem {
  slotKey: string
  slotName: string
  trait: string
  leadAnchor: {
    id: number
    name: string
    score: number
    historicalGmv: number
  }
  supportAnchor: {
    id: number
    name: string
    score: number
  }
  expectedGmv: number
  aiReason: string
}

interface ScheduleResponse {
  platform: string
  strategy: string
  generatedAt: string
  schedule: ScheduleItem[]
}

export const ScheduleRecommendPage: React.FC = () => {
  const { currentPlatform } = usePlatform()
  const [data, setData] = useState<ScheduleResponse | null>(null)
  const [, setLoading] = useState(true)
  const [applied, setApplied] = useState(false)
  const [defaultRoomId, setDefaultRoomId] = useState<number | null>(null)

  useEffect(() => {
    async function loadSchedule() {
      setLoading(true)
      try {
        const platCode = currentPlatform?.platform_code
        const [res, meta]: [any, any] = await Promise.all([
          api.get('/schedule/recommendations', platCode ? { platform: platCode } : undefined),
          api.get('/schedule/meta').catch(() => null),
        ])
        if (res?.schedule) setData(res)
        else if (res?.data) setData(res.data)
        if (Array.isArray(meta?.rooms) && meta.rooms.length > 0) {
          const matched = platCode ? meta.rooms.find((r: any) => r.platform_code === platCode) : null
          setDefaultRoomId(Number((matched || meta.rooms[0]).id))
        }
      } catch (err) {
        console.error(err)
      } finally {
        setLoading(false)
      }
    }
    loadSchedule()
  }, [currentPlatform?.platform_code])

  const handleApply = async () => {
    if (!data?.schedule?.length || defaultRoomId == null) {
      toast.error('暂无可应用的排班方案或直播间')
      return
    }
    try {
      const res: any = await api.post('/schedule/apply-recommendation', {
        targetDate: shanghaiToday(1),
        roomId: defaultRoomId,
        scheduleItems: data.schedule.map(s => ({
          slotKey: s.slotKey,
          slotName: s.slotName,
          leadAnchor: { id: s.leadAnchor.id },
          ...(s.supportAnchor?.id ? { supportAnchor: { id: s.supportAnchor.id } } : {}),
        })),
      })
      if (Number(res?.createdCount ?? 0) === 0 && Array.isArray(res?.conflicts) && res.conflicts.length > 0) {
        toast.error(res.conflicts[0]?.reason || '存在排班冲突，未能全部应用')
        return
      }
      setApplied(true)
      toast.success('推荐排班已写入次日排班计划')
      setTimeout(() => setApplied(false), 3000)
    } catch (err: any) {
      toast.error(err?.message || '应用推荐排班失败')
    }
  }

  const totalExpectedGmv = data?.schedule?.reduce((sum, item) => sum + item.expectedGmv, 0) || 0

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      {/* 头部标题与应用按钮 */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <div className="p-2 bg-orbit-primary/[0.08] text-orbit-primary rounded-xl border border-orbit-primary/25 shadow-2xs">
              <Calendar className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-(--text-primary)">AI 智能排班建议与效能矩阵</h1>
              <p className="text-xs text-(--text-muted) mt-0.5">
                基于历史场次 GMV 产出、停留时长曲线与主播带货类目匹配度，推导全天峰值时段最优主播排班
              </p>
            </div>
          </div>
        </div>

        <button
          onClick={handleApply}
          className="inline-flex items-center gap-1.5 px-4 py-2 bg-orbit-primary hover:bg-orbit-primary-dark text-white rounded-lg text-xs font-medium shadow-xs transition-colors"
        >
          {applied ? <Check className="w-4 h-4 text-status-success" /> : <Sparkles className="w-4 h-4" />}
          {applied ? '排班矩阵已应用至考勤中心' : '一键应用本周推荐排班'}
        </button>
      </div>

      {/* 顶部策略概览卡片 */}
      <div className="bg-orbit-surface rounded-2xl border border-orbit-border shadow-xs p-6 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-orbit-border">
          <div className="space-y-1">
            <span className="text-xs font-semibold text-orbit-primary bg-orbit-primary/[0.08] px-2.5 py-0.5 rounded-full border border-orbit-primary/25">
              AI 时段效能推导模型
            </span>
            <h3 className="text-base font-bold text-(--text-primary) mt-1">{data?.strategy || '正在分析中...'}</h3>
          </div>
          <div className="flex items-center gap-6 bg-orbit-surface2 px-5 py-3 rounded-xl border border-orbit-border">
            <div>
              <div className="text-[11px] text-(--text-muted)">今日全天预期成交</div>
              <div className="text-lg font-bold text-orbit-info tabular-nums">
                ¥{totalExpectedGmv.toLocaleString('zh-CN')}
              </div>
            </div>
            <div className="h-8 w-px bg-orbit-surface2" />
            <div>
              <div className="text-[11px] text-(--text-muted)">规划时段场次</div>
              <div className="text-lg font-bold text-(--text-primary)">4 场连播</div>
            </div>
          </div>
        </div>

        {/* 四大黄金时段排班卡片 */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
          {data?.schedule?.map((item) => (
            <Card
              key={item.slotKey}
              className="p-5 shadow-xs hover:border-orbit-info/40 transition-all space-y-3"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Clock className="w-4 h-4 text-orbit-primary" />
                  <span className="text-sm font-bold text-(--text-primary)">{item.slotName}</span>
                </div>
                <span className="text-xs font-semibold text-orbit-primary tabular-nums">
                  预估 ¥{item.expectedGmv.toLocaleString('zh-CN')}
                </span>
              </div>

              <div className="text-[11px] text-(--text-muted) bg-(--surface2)/70 px-3 py-1.5 rounded-lg border border-orbit-border">
                🎯 <strong>时段人群与类目特征：</strong>{item.trait}
              </div>

              {/* 主讲主播与中控配置 */}
              <div className="grid grid-cols-2 gap-3 pt-1 text-xs">
                <div className="p-3 rounded-lg bg-orbit-info/40 border border-orbit-info/40 space-y-1">
                  <span className="text-[10px] font-bold text-orbit-info uppercase tracking-wider">主讲主播 (Lead)</span>
                  <div className="font-bold text-(--text-primary) text-sm">{item.leadAnchor.name}</div>
                  <div className="text-[11px] text-(--text-muted)">
                    能力评分 <strong className="text-orbit-info">{item.leadAnchor.score}</strong> 分
                  </div>
                </div>

                <div className="p-3 rounded-lg bg-orbit-surface2 border border-orbit-border space-y-1">
                  <span className="text-[10px] font-bold text-(--text-muted) uppercase tracking-wider">副播/中控 (Support)</span>
                  <div className="font-bold text-(--text-primary) text-sm">{item.supportAnchor.name}</div>
                  <div className="text-[11px] text-(--text-muted)">
                    协同能力 <strong className="text-(--text-primary)">{item.supportAnchor.score}</strong> 分
                  </div>
                </div>
              </div>

              {/* AI 推荐归因理由 */}
              <div className="text-[11px] text-(--text-primary) leading-relaxed bg-orbit-warning/10 p-2.5 rounded-lg border border-orbit-warning/60">
                💡 <strong className="text-status-warning">推荐逻辑：</strong>{item.aiReason}
              </div>
            </Card>
          ))}
        </div>
      </div>
    </div>
  )
}
