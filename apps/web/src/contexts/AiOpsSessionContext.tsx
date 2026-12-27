import { createContext, useContext, useState, useEffect, useCallback, type ReactNode } from 'react'
import { api } from '@/services/api'
import { useAuth } from '@/hooks/useAuth'
import { shanghaiToday } from '@/utils/date'

export interface AiOpsSession {
  id: number
  title: string
  roomName: string
  anchorName: string
  date: string
  startTime: string
  endTime: string
  status: 'live' | 'scheduled' | 'completed' | 'ended'
  gmv: number
  roi?: number
  orders: number
  buyerCount: number
  gpm: number
  avgOnline: number
  onlinePeak: number
  views: number
  durationMin: number
}

interface AiOpsSessionContextValue {
  selectedSessionId: number | null
  currentSession: AiOpsSession | null
  sessionList: AiOpsSession[]
  loading: boolean
  selectSession: (id: number) => void
  refreshSessions: () => Promise<void>
}

const AiOpsSessionContext = createContext<AiOpsSessionContextValue | undefined>(undefined)

const STORAGE_KEY = 'ai_ops_active_session_id'

export function AiOpsSessionProvider({ children }: { children: ReactNode }) {
  const { loading: authLoading, hasModule } = useAuth()
  const canQuerySessions = hasModule('session')
  const [sessionList, setSessionList] = useState<AiOpsSession[]>([])
  const [selectedSessionId, setSelectedSessionId] = useState<number | null>(() => {
    const saved = localStorage.getItem(STORAGE_KEY)
    return saved ? parseInt(saved, 10) : null
  })
  const [loading, setLoading] = useState(true)

  const fetchSessions = useCallback(async () => {
    if (authLoading || !canQuerySessions) {
      setSessionList([])
      setLoading(false)
      return
    }
    setLoading(true)
    try {
      const res: any = await api.get('/overview/sessions')
      const items: any[] = res?.sessions || res?.data?.sessions || (Array.isArray(res) ? res : [])

      if (Array.isArray(items) && items.length > 0) {
        const mapped: AiOpsSession[] = items.map((s) => ({
          id: Number(s.id),
          title: s.title || `【${s.room || '官方直播间'}】${s.anchor || '主力主播'}专场`,
          roomName: s.room || s.roomName || '官方直播间',
          anchorName: s.anchor || s.anchorName || '签约主播',
          date: s.date || shanghaiToday(0),
          startTime: s.start_time || s.startTime || '19:00',
          endTime: s.end_time || s.endTime || '23:30',
          status: s.status === 'live' ? 'live' : s.status === 'scheduled' ? 'scheduled' : 'completed',
          gmv: Number(s.gmv || 0),
          roi: Number(s.roi || 0),
          orders: Number(s.orders || 0),
          buyerCount: Number(s.buyerCount || s.buyer_count || 0),
          gpm: Number(s.gpm || 0),
          avgOnline: Number(s.avgOnline || s.avg_online || 0),
          onlinePeak: Number(s.onlinePeak || s.online_peak || 0),
          views: Number(s.views || 0),
          durationMin: Number(s.durationMin || s.duration_min || 0),
        }))

        // 展示顺序：直播中 → 待开播 → 已结束；同状态按日期、ID 倒序
        const rank: Record<AiOpsSession['status'], number> = { live: 0, scheduled: 1, completed: 2, ended: 2 }
        const ordered = [...mapped].sort((a, b) => {
          if (rank[a.status] !== rank[b.status]) return rank[a.status] - rank[b.status]
          if (a.date !== b.date) return a.date < b.date ? 1 : -1
          return b.id - a.id
        })
        setSessionList(ordered)

        // 选定逻辑：恢复上次选择 → 今日直播 → 今日待开播 → 最近直播 → 最近待开播 → 最新一场
        setSelectedSessionId((prev) => {
          if (prev && ordered.some((m) => m.id === prev)) return prev
          const today = shanghaiToday(0)
          const pick =
            ordered.find((s) => s.status === 'live' && s.date === today) ||
            ordered.find((s) => s.status === 'scheduled' && s.date === today) ||
            ordered.find((s) => s.status === 'live') ||
            ordered.find((s) => s.status === 'scheduled') ||
            ordered[0]
          return pick?.id ?? null
        })
      } else {
        // 不伪造场次：无真实场次时保持空列表，页面自行展示空态
        setSessionList([])
        setSelectedSessionId(null)
      }
    } catch {
      setSessionList([])
      setSelectedSessionId(null)
    } finally {
      setLoading(false)
    }
  }, [authLoading, canQuerySessions])

  useEffect(() => {
    fetchSessions()
  }, [fetchSessions])

  useEffect(() => {
    if (selectedSessionId) localStorage.setItem(STORAGE_KEY, String(selectedSessionId))
  }, [selectedSessionId])

  const selectSession = useCallback((id: number) => {
    setSelectedSessionId(id)
    localStorage.setItem(STORAGE_KEY, String(id))
  }, [])

  const currentSession = sessionList.find((s) => s.id === selectedSessionId) || sessionList[0] || null

  return (
    <AiOpsSessionContext.Provider
      value={{
        selectedSessionId,
        currentSession,
        sessionList,
        loading,
        selectSession,
        refreshSessions: fetchSessions,
      }}
    >
      {children}
    </AiOpsSessionContext.Provider>
  )
}

export function useAiOpsSession() {
  const ctx = useContext(AiOpsSessionContext)
  if (!ctx) {
    throw new Error('useAiOpsSession must be used within an AiOpsSessionProvider')
  }
  return ctx
}
