import React, { useState, useEffect } from 'react'
import { Trophy, Users, Building2 } from 'lucide-react'
import { api } from '@/services/api'

interface LeaderboardItem {
  id: string | number
  name: string
  subtitle: string
  gmv: number
  percentage: number
}

interface PerformanceLeaderboardProps {
  className?: string
}

export const PerformanceLeaderboard: React.FC<PerformanceLeaderboardProps> = ({ className = '' }) => {
  const [activeTab, setActiveTab] = useState<'anchor' | 'project'>('anchor')
  const [anchorItems, setAnchorItems] = useState<LeaderboardItem[]>([])
  const [projectItems, setProjectItems] = useState<LeaderboardItem[]>([])
  const [, setLoading] = useState(true)

  useEffect(() => {
    async function loadData() {
      setLoading(true)
      try {
        // 1. 获取主播排行数据
        const anchorData: any = await api.get('/anchors/rankings?limit=10').catch(() => null)
        if (anchorData) {
          const raw = anchorData.data?.items || anchorData.data || (Array.isArray(anchorData) ? anchorData : [])
          const maxGmv = raw.reduce((max: number, it: any) => Math.max(max, Number(it.gmv || it.sales_volume || 0)), 1)
          const mapped: LeaderboardItem[] = raw.slice(0, 10).map((it: any) => {
            const gmv = Number(it.gmv || it.sales_volume || 0)
            return {
              id: it.id || it.anchor_id,
              name: it.name || it.anchor_name || '签约主播',
              subtitle: it.room_name || it.project_name || it.shop_name || '核心直播间',
              gmv,
              percentage: Math.min(100, Math.round((gmv / maxGmv) * 100)),
            }
          })
          setAnchorItems(mapped)
        }

        // 2. 获取店铺/渠道排行数据（替代已下线的 agency 项目）
        const shopData: any = await api.get('/omnichannel/shops').catch(() => null)
        if (shopData) {
          const raw = shopData.data || (Array.isArray(shopData) ? shopData : [])
          const maxGmv = raw.reduce((max: number, it: any) => Math.max(max, Number(it.gmv || 0)), 1)
          const mapped: LeaderboardItem[] = raw.slice(0, 10).map((it: any) => {
            const gmv = Number(it.gmv || 0)
            return {
              id: it.shop_id || it.id,
              name: it.shop_name || it.name || '官方旗舰店',
              subtitle: it.platform_name || it.platformCode || '直播渠道',
              gmv,
              percentage: Math.min(100, Math.round((gmv / maxGmv) * 100)),
            }
          })
          setProjectItems(mapped)
        }
      } catch (err) {
        console.error('Failed to load leaderboard data', err)
      } finally {
        setLoading(false)
      }
    }

    loadData()
  }, [])

  // 接口无数据时直接展示空态，禁止编造排行数字
  const items = activeTab === 'anchor' ? anchorItems : projectItems

  return (
    <div className={`bg-orbit-surface rounded-2xl border border-orbit-border shadow-[0_1px_2px_rgba(20,20,20,0.03)] p-6 ${className}`}>
      {/* 头部与切换 */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 pb-4 border-b border-orbit-border">
        <div>
          <div className="flex items-center gap-2">
            <Trophy className="w-5 h-5 text-status-warning" />
            <h3 className="text-base font-semibold text-[var(--text-primary)]">业绩排行榜</h3>
          </div>
          <p className="text-xs text-[var(--text-muted)] mt-1">
            {activeTab === 'anchor' 
              ? '按已同步的主播直播间成交金额统计' 
              : '按各平台店铺及直播间周期汇总统计'}
          </p>
        </div>

        {/* Tab 切换按钮 */}
        <div className="flex items-center bg-[var(--surface2)]/80 p-1 rounded-lg">
          <button
            onClick={() => setActiveTab('anchor')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
              activeTab === 'anchor'
                ? 'bg-orbit-surface text-orbit-primary shadow-xs'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            主播 GMV
          </button>
          <button
            onClick={() => setActiveTab('project')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
              activeTab === 'project'
                ? 'bg-orbit-surface text-orbit-primary shadow-xs'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Building2 className="w-3.5 h-3.5" />
            项目
          </button>
        </div>
      </div>

      {/* 排行列表 */}
      <div className="mt-4 overflow-x-auto">
        {items.length === 0 ? (
          <div className="flex items-center justify-center py-12 text-[var(--text-muted)]">
            <p className="text-sm">暂无排行数据</p>
          </div>
        ) : (
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="text-[11px] font-medium text-[var(--text-muted)] border-b border-orbit-border">
              <th className="py-2.5 px-2 w-12 text-center">#</th>
              <th className="py-2.5 px-3">{activeTab === 'anchor' ? '主播' : '项目名称'}</th>
              <th className="py-2.5 px-3">{activeTab === 'anchor' ? '所属项目' : '平台与客户'}</th>
              <th className="py-2.5 px-3 text-right">GMV</th>
              <th className="py-2.5 px-3 w-40">占比</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-orbit-border text-xs">
            {items.map((item, index) => {
              const rank = index + 1
              let rankBadgeClass = 'bg-[var(--surface2)] text-[var(--text-muted)]'
              if (rank === 1) rankBadgeClass = 'bg-orbit-primary text-white font-bold shadow-xs'
              else if (rank === 2) rankBadgeClass = 'bg-orbit-info text-white font-medium'
              else if (rank === 3) rankBadgeClass = 'bg-orbit-info text-white font-medium'

              return (
                <tr key={item.id} className="hover:bg-orbit-info/30 transition-colors">
                  {/* 排名序号 */}
                  <td className="py-3 px-2 text-center">
                    <span
                      className={`inline-flex items-center justify-center w-5 h-5 rounded-md text-[11px] ${rankBadgeClass}`}
                    >
                      {rank}
                    </span>
                  </td>

                  {/* 名称 */}
                  <td className="py-3 px-3 font-medium text-[var(--text-primary)]">
                    {item.name}
                  </td>

                  {/* 所属项目 / 平台 */}
                  <td className="py-3 px-3 text-[var(--text-muted)]">
                    <span className="inline-block max-w-[180px] truncate" title={item.subtitle}>
                      {item.subtitle}
                    </span>
                  </td>

                  {/* 成交金额 */}
                  <td className="py-3 px-3 text-right font-semibold text-[var(--text-primary)] tabular-nums">
                    ¥{item.gmv.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </td>

                  {/* 占比可视化进度条 */}
                  <td className="py-3 px-3">
                    <div className="flex items-center gap-2">
                      <div className="flex-1 bg-[var(--surface2)] rounded-full h-1.5 overflow-hidden">
                        <div
                          className="bg-orbit-primary h-1.5 rounded-full transition-all duration-500"
                          style={{ width: `${item.percentage}%` }}
                        />
                      </div>
                      <span className="text-[10px] text-[var(--text-muted)] tabular-nums w-8 text-right">
                        {item.percentage}%
                      </span>
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        )}
      </div>
    </div>
  )
}
