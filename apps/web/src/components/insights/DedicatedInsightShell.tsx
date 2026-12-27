import { useEffect, useState, useCallback, useMemo } from 'react'
import { motion } from 'framer-motion'
import { RefreshCw, AlertTriangle, type LucideIcon, Search, Download, ChevronDown } from 'lucide-react'
import { Card, CardHeader, CardBody } from '@/components/ui/Card'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { api } from '@/services/api'
import { shanghaiToday } from '@/utils/date'
import { ShareChart, ComparisonBars, TrendChart, type TrendSeries } from '@/components/charts'

const fadeIn = { initial: { opacity: 0, y: 12 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.4 } }

export interface DedicatedColumn { key: string; label: string; align?: 'left' | 'right' | 'center' }
export interface DedicatedKpi { label: string; value: string | number; hint?: string; accent?: 'primary' | 'success' | 'warn' | 'danger' }
export interface DedicatedTable {
  title: string
  columns: DedicatedColumn[]
  rows: Record<string, unknown>[]
  emptyText?: string
}
export interface DedicatedChart {
  type: 'share' | 'bars' | 'trend'
  title: string
  subtitle?: string
  data: Array<Record<string, any>>
  nameKey?: string
  valueKey?: string
  categoryKey?: string
  xKey?: string
  series?: TrendSeries[]
  unit?: string
}
export interface DedicatedData {
  range: { from: string; to: string }
  kpis: DedicatedKpi[]
  tables: DedicatedTable[]
  charts?: DedicatedChart[]
  note: string
}

function extractCharts(raw: any): DedicatedChart[] {
  const charts: DedicatedChart[] = []
  if (Array.isArray(raw.charts)) {
    for (const c of raw.charts) {
      if (c && typeof c === 'object' && Array.isArray(c.data)) charts.push(c as DedicatedChart)
    }
  }
  // daily 时间序列 → TrendChart
  if (Array.isArray(raw.daily) && raw.daily.length > 0 && typeof raw.daily[0] === 'object' && raw.daily[0] !== null) {
    const sample = raw.daily[0]
    const xKey = Object.keys(sample).find((k) => /date|day|日期/i.test(k)) || Object.keys(sample)[0]
    const numericKeys = Object.keys(sample).filter((k) => k !== xKey && typeof sample[k] === 'number')
    if (xKey && numericKeys.length > 0) {
      charts.push({
        type: 'trend',
        title: '日趋势',
        data: raw.daily,
        xKey,
        series: numericKeys.slice(0, 4).map((k) => ({ key: k, label: k })),
      })
    }
  }
  // buckets：数组或对象 → ShareChart
  if (Array.isArray(raw.buckets) && raw.buckets.length > 0 && typeof raw.buckets[0] === 'object' && raw.buckets[0] !== null) {
    const sample = raw.buckets[0]
    const nameKey = Object.keys(sample).find((k) => typeof sample[k] === 'string') || 'name'
    const valueKey =
      Object.keys(sample).find((k) => typeof sample[k] === 'number' && /gmv|value|amount|count/i.test(k)) ||
      Object.keys(sample).find((k) => typeof sample[k] === 'number')
    if (valueKey) {
      charts.push({ type: 'share', title: '构成占比', data: raw.buckets, nameKey, valueKey, unit: '元' })
    }
  } else if (raw.buckets && typeof raw.buckets === 'object' && !Array.isArray(raw.buckets)) {
    const data = Object.entries(raw.buckets).map(([name, v]: [string, any]) => ({
      name,
      value: Number(v?.gmv ?? v?.value ?? (typeof v === 'number' ? v : 0)) || 0,
    }))
    if (data.some((d) => d.value > 0)) {
      charts.push({ type: 'share', title: '构成占比', data, unit: '元' })
    }
  }
  // channels：对象数组 → ComparisonBars
  if (Array.isArray(raw.channels) && raw.channels.length > 0 && typeof raw.channels[0] === 'object' && raw.channels[0] !== null) {
    const sample = raw.channels[0]
    const categoryKey = Object.keys(sample).find((k) => typeof sample[k] === 'string') || Object.keys(sample)[0]
    const numericKeys = Object.keys(sample).filter((k) => typeof sample[k] === 'number').slice(0, 3)
    if (categoryKey && numericKeys.length > 0) {
      charts.push({
        type: 'bars',
        title: '渠道对比',
        data: raw.channels,
        categoryKey,
        series: numericKeys.map((k) => ({ key: k, label: k })),
      })
    }
  }
  return charts
}

/**
 * 后端专属端点的原生返回结构（如 /wechat/* 等）
 * 形如 { summary: {...}, brands: [...], note }，与 Shell 的 kpis/tables 不同。
 * 这里做一层通用适配，避免为每个新端点重复写前端渲染。
 */
function adaptNativeShape(raw: any): DedicatedData | null {
  if (!raw || typeof raw !== 'object') return null
  if (Array.isArray(raw.kpis) && Array.isArray(raw.tables)) {
    return { ...raw, charts: extractCharts(raw) } as DedicatedData
  }

  const summary = raw.summary || {}
  const kpis: DedicatedKpi[] = Object.entries(summary)
    .filter(([, v]) => typeof v === 'number' || typeof v === 'string')
    .slice(0, 8)
    .map(([k, v]) => ({
      label: k,
      value: typeof v === 'number' && Number.isFinite(v) ? Number(v).toLocaleString('zh-CN') : String(v),
    }))

  // 找出数组字段作为表格（排除已知非表格字段）
  const SKIP = new Set(['range', 'summary', 'note', 'buckets', 'channels', 'daily', 'simulation'])
  const tables: DedicatedTable[] = []
  for (const [key, val] of Object.entries(raw)) {
    if (SKIP.has(key) || !Array.isArray(val) || val.length === 0) continue
    const first = val[0]
    if (typeof first !== 'object' || first === null) continue
    const columns = Object.keys(first).slice(0, 10).map((c) => ({
      key: c,
      label: c,
      align: typeof (first as any)[c] === 'number' ? ('right' as const) : ('left' as const),
    }))
    tables.push({
      title: key,
      columns,
      rows: (val as any[]).map((r) => {
        const o: Record<string, unknown> = {}
        for (const c of columns) {
          const v = r[c.key]
          o[c.key] = typeof v === 'number' ? Number(v).toLocaleString('zh-CN') : (v ?? '—')
        }
        return o
      }),
    })
  }

  return { range: raw.range || { from: '', to: '' }, kpis, tables, charts: extractCharts(raw), note: raw.note || '' }
}

interface Props {
  /** 页面标题 */
  title: string
  /** 副标题（业务解释） */
  subtitle: string
  /** 图标 */
  icon: LucideIcon
  /** 后端端点，如 /insights/douyin/three-pools */
  endpoint: string
  /** 是否显示时间区间选择器（无时间维度的页面传 false） */
  withRange?: boolean
}

/**
 * 平台专属洞察通用渲染器（S7-B）
 *
 * 后端统一返回 { range, kpis[], tables[], note }，本组件负责渲染。
 * 10 个平台专属页共用此壳，避免重复代码。
 */
export function DedicatedInsightShell({ title, subtitle, icon: Icon, endpoint, withRange = true }: Props) {
  const [data, setData] = useState<DedicatedData | null>(null)
  const [days, setDays] = useState(30)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')

  const load = useCallback(async () => {
    setLoading(true); setErr('')
    try {
      let url = endpoint
      if (withRange) {
        const to = shanghaiToday(0)
        const from = shanghaiToday(-days)
        url += `?from=${from}&to=${to}`
      }
      const raw: any = await api.get<any>(url)
      setData(adaptNativeShape(raw))
    } catch (e: any) {
      setErr(e?.message || '加载失败')
    } finally {
      setLoading(false)
    }
  }, [endpoint, days, withRange])

  useEffect(() => { load() }, [load])

  return (
    <div className="p-6 space-y-4 max-w-400 mx-auto">
      <motion.div {...fadeIn} className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-(--text-primary) flex items-center gap-2">
            <Icon className="w-6 h-6 text-orbit-primary" /> {title}
          </h1>
          <p className="text-(--text-muted) text-xs mt-1 max-w-3xl">{subtitle}</p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {withRange && (
            <select value={days} onChange={e => setDays(Number(e.target.value))}
              className="text-xs bg-orbit-bg border border-orbit-border rounded px-2 py-1.5 text-(--text-secondary)">
              <option value={7}>近 7 天</option>
              <option value={30}>近 30 天</option>
              <option value={90}>近 90 天</option>
            </select>
          )}
          <Button variant="secondary" onClick={load} disabled={loading}><RefreshCw className="w-4 h-4" /></Button>
        </div>
      </motion.div>

      {err && (
        <div className="rounded-lg border border-orbit-danger/30 bg-orbit-danger/10 px-3 py-2 text-xs text-status-danger flex items-center gap-2">
          <AlertTriangle className="w-4 h-4" /> {err}
        </div>
      )}

      {loading && !data && (
        <div className="flex items-center justify-center p-16">
          <div className="w-5 h-5 border-2 border-orbit-primary border-t-transparent rounded-full animate-spin" />
        </div>
      )}

      {data && (
        <>
          {/* KPI */}
          {data.kpis.length > 0 && (
            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3">
              {data.kpis.map((k, i) => (
                <Card key={i}><CardBody>
                  <div className="text-[11px] text-(--text-muted)">{k.label}</div>
                  <div className={`text-lg font-semibold mt-0.5 tabular-nums ${
                    k.accent === 'primary' ? 'text-orbit-primary'
                    : k.accent === 'success' ? 'text-status-success'
                    : k.accent === 'warn' ? 'text-status-warning'
                    : k.accent === 'danger' ? 'text-status-danger'
                    : 'text-(--text-primary)'
                  }`}>{k.value}</div>
                  {k.hint && <div className="text-[10px] text-(--text-muted) mt-0.5">{k.hint}</div>}
                </CardBody></Card>
              ))}
            </div>
          )}

          {/* 图表（优先展示可图形化维度） */}
          {data.charts && data.charts.length > 0 && (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
              {data.charts.map((c, ci) => {
                if (c.type === 'share') {
                  return (
                    <ShareChart
                      key={ci}
                      title={c.title}
                      subtitle={c.subtitle}
                      unit={c.unit}
                      data={c.data.map((d) => ({
                        name: String(d[c.nameKey || 'name'] ?? '—'),
                        value: Number(d[c.valueKey || 'value'] ?? 0),
                      }))}
                    />
                  )
                }
                if (c.type === 'bars') {
                  return (
                    <ComparisonBars
                      key={ci}
                      title={c.title}
                      subtitle={c.subtitle}
                      unit={c.unit}
                      data={c.data}
                      categoryKey={c.categoryKey || 'name'}
                      series={c.series || []}
                    />
                  )
                }
                return (
                  <TrendChart
                    key={ci}
                    title={c.title}
                    subtitle={c.subtitle}
                    unit={c.unit}
                    data={c.data}
                    xKey={c.xKey || 'date'}
                    series={c.series || []}
                  />
                )
              })}
            </div>
          )}

          {/* 表格（P1：加筛选 / 排序 / 导出）*/}
          {data.tables.map((t, ti) => (
            <EnhancedTable key={ti} table={t} title={title} />
          ))}

          {data.note && <p className="text-[11px] text-(--text-muted) leading-relaxed">{data.note}</p>}
        </>
      )}
    </div>
  )
}

/**
 * 增强表格（P1：专属页从「只读表格」升级为「运营工具」）
 *
 * 审计断点：20 个专属页此前都是 DedicatedInsightShell 的薄壳（16-17 行），
 *   只有一张静态表格，没有筛选、排序、导出 —— 运营拿到数据没法用。
 *
 * 本组件提供：
 *   · 关键词搜索（全列模糊匹配）
 *   · 点表头排序（升/降/原序三态）
 *   · 每页行数切换（20/50/100/全部）
 *   · CSV 导出（带 BOM，Excel 直接打开不乱码）
 */
function EnhancedTable({
  table,
  title,
}: {
  table: DedicatedTable
  title: string
}) {
  const [keyword, setKeyword] = useState('')
  const [sortKey, setSortKey] = useState<string | null>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')
  const [pageSize, setPageSize] = useState(50)

  const filtered = useMemo(() => {
    let rows = table.rows
    if (keyword.trim()) {
      const kw = keyword.trim().toLowerCase()
      rows = rows.filter((r) =>
        table.columns.some((c) => String(r[c.key] ?? '').toLowerCase().includes(kw)),
      )
    }
    if (sortKey) {
      const isNum = table.columns.find((c) => c.key === sortKey)?.align === 'right'
      rows = [...rows].sort((a, b) => {
        const av = a[sortKey]
        const bv = b[sortKey]
        if (isNum) {
          // 去掉千分位逗号再比较
          const an = Number(String(av ?? '').replace(/,/g, ''))
          const bn = Number(String(bv ?? '').replace(/,/g, ''))
          const x = Number.isNaN(an) ? 0 : an
          const y = Number.isNaN(bn) ? 0 : bn
          return sortDir === 'asc' ? x - y : y - x
        }
        const as = String(av ?? '')
        const bs = String(bv ?? '')
        return sortDir === 'asc' ? as.localeCompare(bs, 'zh-CN') : bs.localeCompare(as, 'zh-CN')
      })
    }
    return rows
  }, [table, keyword, sortKey, sortDir])

  const visible = pageSize >= 999999 ? filtered : filtered.slice(0, pageSize)

  const toggleSort = (key: string) => {
    if (sortKey !== key) {
      setSortKey(key)
      setSortDir('desc')
    } else if (sortDir === 'desc') {
      setSortDir('asc')
    } else {
      setSortKey(null)
    }
  }

  const exportCsv = () => {
    const esc = (v: unknown) => {
      const s = String(v ?? '')
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
    }
    const header = table.columns.map((c) => esc(c.label)).join(',')
    const body = filtered
      .map((r) => table.columns.map((c) => esc(r[c.key])).join(','))
      .join('\n')
    // BOM 让 Excel 正确识别 UTF-8 中文
    const blob = new Blob(['\uFEFF' + header + '\n' + body], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${title}_${table.title}_${shanghaiToday(0)}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-sm font-semibold text-(--text-secondary) truncate">{table.title}</span>
          <Badge variant="neutral">
            {filtered.length === table.rows.length
              ? `${table.rows.length} 行`
              : `${filtered.length} / ${table.rows.length} 行`}
          </Badge>
        </div>
        <div className="flex items-center gap-1.5">
          <div className="relative">
            <Search className="w-3 h-3 absolute left-2 top-1/2 -translate-y-1/2 text-(--text-muted)" />
            <input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="筛选…"
              className="w-36 pl-6 pr-2 py-1 text-[11px] bg-orbit-bg border border-orbit-border rounded text-(--text-secondary) placeholder:text-(--text-primary) focus:outline-none focus:border-orbit-primary/50"
            />
          </div>
          <select
            value={pageSize}
            onChange={(e) => setPageSize(Number(e.target.value))}
            className="text-[11px] bg-orbit-bg border border-orbit-border rounded px-1.5 py-1 text-(--text-secondary)"
          >
            <option value={20}>20 行</option>
            <option value={50}>50 行</option>
            <option value={100}>100 行</option>
            <option value={999999}>全部</option>
          </select>
          <Button variant="secondary" onClick={exportCsv} title="导出 CSV">
            <Download className="w-3.5 h-3.5" />
          </Button>
        </div>
      </CardHeader>
      <CardBody className="p-0">
        <div className="overflow-x-auto max-h-130">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-orbit-surface border-b border-orbit-border">
              <tr className="text-(--text-muted)">
                {table.columns.map((c) => (
                  <th
                    key={c.key}
                    onClick={() => toggleSort(c.key)}
                    className={`px-3 py-2 cursor-pointer select-none hover:text-(--text-primary) ${
                      c.align === 'right' ? 'text-right' : c.align === 'center' ? 'text-center' : 'text-left'
                    }`}
                  >
                    <span className="inline-flex items-center gap-0.5">
                      {c.label}
                      {sortKey === c.key && (
                        <ChevronDown
                          className={`w-3 h-3 transition-transform ${sortDir === 'asc' ? 'rotate-180' : ''}`}
                        />
                      )}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((row, ri) => (
                <tr key={ri} className="border-b border-orbit-border/40 hover:bg-(--hover-bg3)">
                  {table.columns.map((c) => (
                    <td
                      key={c.key}
                      className={`px-3 py-1.5 ${
                        c.align === 'right'
                          ? 'text-right text-(--text-secondary) tabular-nums'
                          : c.align === 'center'
                            ? 'text-center text-(--text-secondary)'
                            : 'text-(--text-secondary)'
                      }`}
                    >
                      {String(row[c.key] ?? '—')}
                    </td>
                  ))}
                </tr>
              ))}
              {visible.length === 0 && (
                <tr>
                  <td colSpan={table.columns.length} className="px-4 py-6 text-center text-(--text-muted)">
                    {keyword ? `没有匹配「${keyword}」的数据` : table.emptyText || '暂无数据'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {pageSize < 999999 && filtered.length > pageSize && (
          <div className="px-3 py-1.5 text-[11px] text-(--text-muted) border-t border-orbit-border/40">
            显示前 {pageSize} 行，共 {filtered.length} 行（可切换「全部」或导出 CSV 查看完整数据）
          </div>
        )}
      </CardBody>
    </Card>
  )
}

export default DedicatedInsightShell
