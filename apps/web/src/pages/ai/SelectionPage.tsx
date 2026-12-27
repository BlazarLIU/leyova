import React, { useState, useEffect } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  Sparkles,
  CloudSun,
  CheckCircle2,
  ArrowRight,
  History,
  Layers,
  Thermometer,
  Percent,
  AlertTriangle,
} from 'lucide-react'
import { api } from '../../services/api'
import { ComparisonBars, ShareChart, DistributionChart, ProgressChart } from '@/components/charts'
import { usePlatform } from '@/hooks/usePlatform'

interface Category {
  code: string
  parent_code: string | null
  level: number
  name: string
  weather_sensitivity: 'high' | 'medium' | 'low'
  lifecycle_days: number
}

interface SelectionItem {
  rankNo: number
  productId: number | null
  suggestedName: string
  suggestedSpecs: string
  matchScore: number
  reason: string
  suggestedPrice: number
  estimatedMarginRate: number
  riskFlags: string[]
}

interface RecommendationResult {
  id?: number
  recommendationNo: string
  categoryCode: string
  categoryName: string
  city: string
  weather: {
    city: string
    weather: string
    tempCurrent: number
    tempMin: number
    tempMax: number
    humidity: number
    wind: string
    source?: string
  }
  strategy: 'weather_led' | 'trend_led' | 'degraded'
  status: string
  insufficientReason?: string
  signalsSnapshot: {
    weights: Record<string, number>
  }
  items: SelectionItem[]
}

interface SelectionPageProps {
  onViewHistory?: () => void
}

const SIGNAL_LABELS: Record<string, string> = {
  weather: '气象信号',
  sales_trend: '销售趋势',
  refund_rate_inverse: '低退款率',
  inventory_health: '库存深度',
  keyword_demand: '搜索热词',
  price_band: '价格带',
  competition: '竞争度',
  margin: '毛利空间',
  seasonality: '季节性',
}

const STRATEGY_LABELS: Record<string, string> = {
  weather_led: '气象主导',
  trend_led: '趋势主导',
  degraded: '降级策略',
}

const WEATHER_SOURCE_LABELS: Record<string, string> = {
  'china-weather': '中国天气网',
  'open-meteo': 'Open-Meteo',
  'wttr.in': 'wttr.in',
  fallback: '本地季节模型',
}

export const SelectionPage: React.FC<SelectionPageProps> = ({ onViewHistory }) => {
  const navigate = useNavigate()
  const { currentPlatform } = usePlatform()
  const [searchParams] = useSearchParams()
  const initialCategory = searchParams.get('category') || 'APPAREL'

  const [categories, setCategories] = useState<Category[]>([])
  const [selectedCategory, setSelectedCategory] = useState<string>(initialCategory)
  const [selectedCity, setSelectedCity] = useState<string>('杭州')
  const [selectedPlatform, setSelectedPlatform] = useState<string>(() => currentPlatform?.platform_code || '')
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<RecommendationResult | null>(null)
  const [adopted, setAdopted] = useState(false)

  useEffect(() => {
    if (currentPlatform?.platform_code) {
      setSelectedPlatform(currentPlatform.platform_code)
    }
  }, [currentPlatform?.platform_code])

  const presetCities = ['杭州', '上海', '北京', '广州', '深圳', '成都', '武汉', '西安', '全国']
  const platforms = [
    { code: '', name: '全部全网平台' },
    { code: 'douyin', name: '抖音电商' },
    { code: 'kuaishou', name: '快手电商' },
    { code: 'wechat', name: '视频号小店' },
  ]

  useEffect(() => {
    async function fetchCategories() {
      try {
        const res = await api.get<any>('/selection/categories')
        const list = Array.isArray(res) ? res : res?.data || []
        if (list.length > 0) {
          setCategories(list)
        }
      } catch (err) {
        console.error('Failed to load categories', err)
      }
    }
    fetchCategories()
  }, [])

  const handleRunRecommend = async () => {
    if (!selectedCategory) return
    setLoading(true)
    setAdopted(false)
    try {
      const res = await api.post<any>('/selection/recommend', {
        categoryCode: selectedCategory,
        city: selectedCity,
        platformCode: selectedPlatform || undefined,
        persist: true,
      })
      const rec = res?.recommendationNo ? res : res?.data
      if (rec) {
        setResult(rec)
      }
    } catch (err) {
      console.error('Recommendation failed', err)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    handleRunRecommend()
  }, [selectedCategory])

  const handleAdopt = async () => {
    if (!result?.id) return
    try {
      await api.post(`/selection/recommendations/${result.id}/adopt`, {})
      setAdopted(true)
    } catch (err) {
      console.error('Failed to adopt', err)
    }
  }

  const curCat = categories.find((c) => c.code === selectedCategory)
  const items = result?.items || []
  const avgScore = items.length > 0 ? items.reduce((s, i) => s + Number(i.matchScore || 0), 0) / items.length : 0
  const avgMargin = items.length > 0 ? items.reduce((s, i) => s + Number(i.estimatedMarginRate || 0), 0) / items.length : 0
  const avgPrice = items.length > 0 ? items.reduce((s, i) => s + Number(i.suggestedPrice || 0), 0) / items.length : 0
  const highMatchCount = items.filter((i) => Number(i.matchScore || 0) >= 80).length
  const weightData = Object.entries(result?.signalsSnapshot?.weights || {}).map(([name, value]) => ({
    name: SIGNAL_LABELS[name] || name,
    value: Math.round(Number(value) * 100),
  }))

  return (
    <div className="flex-1 bg-orbit-bg text-(--text-primary) min-h-0 p-6 lg:p-8 space-y-6">
      {/* 顶部标题 */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-orbit-success/15 text-status-ai border border-orbit-success/25">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-(--text-primary) flex items-center gap-2">
                AI 全品类选品与趋势
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-orbit-success/15 text-status-ai border border-orbit-success/25">
                  9 信号多因子引擎
                </span>
              </h1>
              <p className="text-xs text-(--text-muted) mt-1">
                融合实时气象与站内趋势信号，按类目动态计算权重，输出可承接的优选货盘
              </p>
            </div>
          </div>
        </div>

        <button
          onClick={() => (onViewHistory ? onViewHistory() : navigate('/ai-ops/assortment/selection'))}
          className="flex items-center justify-center gap-1.5 px-4 py-2 border border-orbit-border rounded-lg text-sm text-(--text-secondary) hover:bg-orbit-surface2 transition-colors"
        >
          <History className="w-4 h-4 text-(--text-muted)" />
          选品历史复盘
        </button>
      </div>

      {/* 实时天气（置顶） */}
      {result ? (
        <div className="rounded-2xl border border-orbit-border bg-linear-to-r from-orbit-surface via-orbit-surface to-orbit-info/5 p-5 shadow-sm">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <div className="p-3 rounded-xl bg-orbit-info/10 border border-orbit-info/20 text-status-info">
                <CloudSun className="w-7 h-7" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-(--text-muted)">
                  <span className="font-semibold text-(--text-secondary)">实时天气</span>
                  <span className="px-1.5 py-0.5 rounded bg-orbit-surface2 border border-orbit-border">
                    数据源：{WEATHER_SOURCE_LABELS[result.weather?.source || 'china-weather'] || result.weather?.source}
                  </span>
                  <span>
                    {result.city === '全国'
                      ? '全国参考（杭州）'
                      : result.weather?.city || result.city}
                  </span>
                </div>
                <div className="flex items-baseline gap-2 mt-1">
                  <span className="text-3xl font-extrabold tabular-nums text-(--text-primary)">
                    {result.weather?.tempCurrent ?? 22}°C
                  </span>
                  <span className="text-base text-(--text-secondary)">{result.weather?.weather || '晴'}</span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-(--text-secondary)">
              <span className="flex items-center gap-1.5">
                <Thermometer className="w-3.5 h-3.5 text-status-info" />
                {result.weather?.tempMin ?? 18} ~ {result.weather?.tempMax ?? 26}°C
              </span>
              <span>湿度 {result.weather?.humidity ?? 55}%</span>
              <span>{result.weather?.wind || '微风'}</span>
              <span className="px-2 py-0.5 rounded bg-orbit-success/15 text-status-ai border border-orbit-success/25 font-semibold">
                {STRATEGY_LABELS[result.strategy] || result.strategy}
              </span>
              <span className="font-mono text-(--text-muted)">{result.recommendationNo}</span>
            </div>
          </div>
        </div>
      ) : loading ? (
        <div className="rounded-2xl border border-orbit-border bg-orbit-surface p-5 text-sm text-(--text-muted)">
          正在获取实时天气与选品信号…
        </div>
      ) : null}

      {/* 选品条件 */}
      <div className="rounded-xl border border-orbit-border bg-orbit-surface p-4 shadow-sm space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-(--text-muted) mb-1.5">商品类目</label>
            <select
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              className="w-full h-10 px-3 bg-orbit-surface2 border border-orbit-border rounded-lg text-sm text-(--text-primary) outline-none focus:border-orbit-primary/50"
            >
              <optgroup label="一级主类目">
                {categories.filter((c) => c.level === 1).map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.name} ({c.weather_sensitivity === 'high' ? '强气象' : c.weather_sensitivity === 'medium' ? '中气象' : '弱气象'})
                  </option>
                ))}
              </optgroup>
              <optgroup label="二级精细类目">
                {categories.filter((c) => c.level === 2).map((c) => (
                  <option key={c.code} value={c.code}>
                    └─ {c.name}
                  </option>
                ))}
              </optgroup>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-(--text-muted) mb-1.5">目标城市（实时天气）</label>
            <select
              value={selectedCity}
              onChange={(e) => setSelectedCity(e.target.value)}
              className="w-full h-10 px-3 bg-orbit-surface2 border border-orbit-border rounded-lg text-sm text-(--text-primary) outline-none focus:border-orbit-primary/50"
            >
              {presetCities.map((ct) => (
                <option key={ct} value={ct}>
                  {ct}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-(--text-muted) mb-1.5">销售平台偏好</label>
            <select
              value={selectedPlatform}
              onChange={(e) => setSelectedPlatform(e.target.value)}
              className="w-full h-10 px-3 bg-orbit-surface2 border border-orbit-border rounded-lg text-sm text-(--text-primary) outline-none focus:border-orbit-primary/50"
            >
              {platforms.map((p) => (
                <option key={p.code} value={p.code}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex items-center gap-2 text-xs text-(--text-muted)">
            <span>当前类目敏感度：</span>
            <span
              className={`font-semibold px-2 py-0.5 rounded ${
                curCat?.weather_sensitivity === 'high'
                  ? 'bg-orbit-danger/10 text-status-danger'
                  : curCat?.weather_sensitivity === 'medium'
                    ? 'bg-orbit-warning/10 text-status-warning'
                    : 'bg-orbit-info/10 text-status-info'
              }`}
            >
              {curCat?.weather_sensitivity === 'high'
                ? '强气象敏感 (天气主导)'
                : curCat?.weather_sensitivity === 'medium'
                  ? '中度相关 (辅助信号)'
                  : '弱/无相关 (趋势主导)'}
            </span>
          </div>

          <button
            onClick={handleRunRecommend}
            disabled={loading}
            className="px-5 py-2 bg-orbit-primary hover:bg-orbit-primary-dark text-white font-medium text-sm rounded-lg shadow-sm flex items-center gap-2 transition disabled:opacity-50"
          >
            <Sparkles className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            {loading ? '多因子计算中...' : '重新推演选品'}
          </button>
        </div>
      </div>

      {/* 选品结果 */}
      {result && (
        <div className="space-y-5">
          {/* KPI 速览 */}
          <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
            <div className="rounded-xl border border-orbit-border bg-orbit-surface p-4">
              <div className="text-[11px] text-(--text-muted)">候选优选品</div>
              <div className="mt-1 text-2xl font-bold tabular-nums text-(--text-primary)">{items.length}</div>
              <div className="text-[11px] text-(--text-muted) mt-0.5">{result.categoryName}</div>
            </div>
            <div className="rounded-xl border border-orbit-border bg-orbit-surface p-4">
              <div className="text-[11px] text-(--text-muted)">平均匹配分</div>
              <div className="mt-1 text-2xl font-bold tabular-nums text-status-ai">{avgScore.toFixed(1)}</div>
              <div className="text-[11px] text-(--text-muted) mt-0.5">满分 100</div>
            </div>
            <div className="rounded-xl border border-orbit-border bg-orbit-surface p-4">
              <div className="text-[11px] text-(--text-muted)">平均预估毛利率</div>
              <div className="mt-1 text-2xl font-bold tabular-nums text-status-success">{(avgMargin * 100).toFixed(1)}%</div>
              <div className="text-[11px] text-(--text-muted) mt-0.5">按建议售价估算</div>
            </div>
            <div className="rounded-xl border border-orbit-border bg-orbit-surface p-4">
              <div className="text-[11px] text-(--text-muted)">建议均价</div>
              <div className="mt-1 text-2xl font-bold tabular-nums text-(--text-primary)">¥{avgPrice.toFixed(0)}</div>
              <div className="text-[11px] text-(--text-muted) mt-0.5">候选商品均值</div>
            </div>
            <div className="rounded-xl border border-orbit-border bg-orbit-surface p-4">
              <div className="text-[11px] text-(--text-muted)">高匹配商品</div>
              <div className="mt-1 text-2xl font-bold tabular-nums text-status-success">{highMatchCount}</div>
              <div className="text-[11px] text-(--text-muted) mt-0.5">匹配分 ≥ 80</div>
            </div>
            <div className="rounded-xl border border-orbit-border bg-orbit-surface p-4">
              <div className="text-[11px] text-(--text-muted)">推演策略</div>
              <div className="mt-1 text-lg font-bold text-(--text-primary)">
                {STRATEGY_LABELS[result.strategy] || result.strategy}
              </div>
              <div className="text-[11px] text-(--text-muted) mt-0.5 font-mono truncate">{result.recommendationNo}</div>
            </div>
          </div>

          {/* 权重与匹配分 */}
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            <ShareChart
              title="信号权重构成"
              subtitle="当前类目下多因子打分权重（总和 100%）"
              variant="stacked"
              unit="%"
              data={weightData}
              caliber={[{ label: '口径', value: 'signal_source 驱动的动态权重' }]}
            />
            <div className="xl:col-span-2">
              <ComparisonBars
                title="候选商品匹配分 Top 10"
                subtitle="按多因子综合匹配分排序"
                data={[...items]
                  .sort((a, b) => Number(b.matchScore || 0) - Number(a.matchScore || 0))
                  .slice(0, 10)
                  .map((item) => ({
                    name: item.suggestedName,
                    matchScore: Number(item.matchScore || 0),
                  }))}
                categoryKey="name"
                series={[{ key: 'matchScore', label: '匹配分' }]}
                height={280}
                caliber={[{ label: '口径', value: '9 信号多因子引擎评分' }]}
              />
            </div>
          </div>

          {/* 分布与气象 */}
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            <div className="xl:col-span-2">
              <DistributionChart
                variant="scatter"
                title="匹配分 × 预估毛利率分布"
                subtitle="识别高分且高毛利的主推候选"
                data={items.map((item) => ({
                  name: item.suggestedName,
                  matchScore: Number(item.matchScore || 0),
                  marginRate: Number((Number(item.estimatedMarginRate || 0) * 100).toFixed(1)),
                }))}
                xKey="matchScore"
                yKey="marginRate"
                labelKey="name"
                xLabel="匹配分"
                yLabel="预估毛利率(%)"
                height={300}
                caliber={[{ label: '口径', value: '匹配分 × 预估毛利率' }]}
              />
            </div>
            <div className="space-y-4">
              <ProgressChart
                title="高匹配商品占比"
                subtitle="匹配分 ≥ 80 的候选商品"
                items={[
                  {
                    label: '高匹配候选',
                    value: highMatchCount,
                    max: Math.max(items.length, 1),
                    display: `${highMatchCount} / ${items.length} 款`,
                    tone: highMatchCount / Math.max(items.length, 1) >= 0.5 ? 'success' : 'warning',
                  },
                ]}
                caliber={[{ label: '口径', value: '匹配分 ≥ 80 的候选数 / 候选总数' }]}
              />
              <div className="rounded-xl border border-orbit-border bg-orbit-surface p-4 space-y-2.5">
                <div className="text-[11px] font-semibold text-(--text-muted)">本次推演摘要</div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-(--text-muted)">商品类目</span>
                  <span className="font-medium text-(--text-secondary)">{result.categoryName}</span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-(--text-muted)">类目气象敏感度</span>
                  <span className="font-medium text-(--text-secondary)">
                    {curCat?.weather_sensitivity === 'high'
                      ? '强气象敏感'
                      : curCat?.weather_sensitivity === 'medium'
                        ? '中度相关'
                        : '弱/无相关'}
                  </span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-(--text-muted)">推演策略</span>
                  <span className="font-medium text-status-ai">{STRATEGY_LABELS[result.strategy] || result.strategy}</span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-(--text-muted)">推演编号</span>
                  <span className="font-mono text-(--text-muted)">{result.recommendationNo}</span>
                </div>
              </div>
            </div>
          </div>

          {/* 推荐清单 */}
          <div className="rounded-xl border border-orbit-border bg-orbit-surface overflow-hidden">
            <div className="px-5 py-4 border-b border-orbit-border flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-(--text-primary) flex items-center gap-2">
                  <Layers className="w-4 h-4 text-status-ai" />
                  优选推荐货盘清单
                  <span className="text-[11px] font-medium text-(--text-muted)">({items.length} 款)</span>
                </h2>
                <p className="text-[11px] text-(--text-muted) mt-0.5">按排名展示匹配分、建议售价与预估毛利率</p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={handleAdopt}
                  disabled={adopted || !result.id}
                  className={`px-3.5 py-2 rounded-lg text-xs font-medium flex items-center gap-1.5 transition ${
                    adopted
                      ? 'bg-orbit-success/10 text-status-success border border-orbit-success/25'
                      : 'border border-orbit-border text-(--text-secondary) hover:bg-orbit-surface2'
                  }`}
                >
                  <CheckCircle2 className="w-3.5 h-3.5 text-status-success" />
                  {adopted ? '已采纳此方案' : '采纳选品结果'}
                </button>

                <button
                  onClick={() => navigate('/ai-ops/session/planning')}
                  className="px-4 py-2 bg-orbit-primary hover:bg-orbit-primary-dark text-white font-medium text-xs rounded-lg shadow-sm flex items-center gap-1.5 transition"
                >
                  去场次排品承接
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {items.length === 0 ? (
              <div className="py-12 text-center text-sm text-(--text-muted)">当前类目暂无符合条件的候选商品</div>
            ) : (
              <div className="divide-y divide-orbit-border">
                {items.map((item) => {
                  const margin = Math.round(Number(item.estimatedMarginRate || 0) * 100)
                  return (
                    <div
                      key={item.rankNo}
                      className="flex flex-col lg:flex-row lg:items-center gap-3 px-5 py-4 hover:bg-orbit-surface2/40 transition-colors"
                    >
                      <div className="flex items-center gap-3 lg:w-10 shrink-0">
                        <span className="flex items-center justify-center w-7 h-7 rounded-full bg-orbit-primary/15 text-status-brand text-xs font-bold">
                          {item.rankNo}
                        </span>
                      </div>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="text-sm font-semibold text-(--text-primary)">{item.suggestedName}</h4>
                          {item.riskFlags?.map((flag) => (
                            <span
                              key={flag}
                              className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-orbit-warning/10 text-status-warning border border-orbit-warning/20"
                            >
                              <AlertTriangle className="w-2.5 h-2.5" />
                              {flag}
                            </span>
                          ))}
                        </div>
                        <p className="text-xs text-(--text-muted) line-clamp-2">{item.reason}</p>
                        {item.suggestedSpecs && (
                          <p className="text-[11px] font-mono text-(--text-muted) truncate">{item.suggestedSpecs}</p>
                        )}
                      </div>

                      <div className="lg:w-40 shrink-0">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-(--text-muted)">匹配分</span>
                          <span className="font-bold tabular-nums text-status-ai">{item.matchScore}</span>
                        </div>
                        <div className="mt-1 h-1.5 rounded-full bg-orbit-surface3 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-orbit-success"
                            style={{ width: `${Math.min(100, Math.max(0, Number(item.matchScore || 0)))}%` }}
                          />
                        </div>
                      </div>

                      <div className="lg:w-28 shrink-0 lg:text-right">
                        <div className="text-[11px] text-(--text-muted)">建议售价</div>
                        <div className="text-base font-bold tabular-nums text-status-danger">
                          ¥{Number(item.suggestedPrice ?? 0).toFixed(2)}
                        </div>
                      </div>

                      <div className="lg:w-24 shrink-0 lg:text-right">
                        <div className="text-[11px] text-(--text-muted) flex items-center gap-1 lg:justify-end">
                          <Percent className="w-3 h-3" /> 毛利率
                        </div>
                        <div className="text-sm font-semibold tabular-nums text-status-success">{margin}%</div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
