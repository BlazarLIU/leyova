/**
 * ComplianceSubscriptionsPage — 类目订阅（P1）
 *
 * 决定分角色合规视图与提醒的默认过滤范围：
 *   role / user / shop × category_code（* 表示全部类目）。
 */

import { useCallback, useEffect, useState } from 'react'
import { BellRing, Loader2, Plus, Save, Tag, Trash2 } from 'lucide-react'
import { api } from '@/services/api'
import { ShareChart } from '@/components/charts'
import { toast } from '@/utils/toast'
import { cn } from '@/utils/cn'

interface SubscriptionItem {
  id: number
  scopeType: 'role' | 'user' | 'shop'
  scopeKey: string
  categoryCode: string
  isEnabled: boolean
  createdAt: string
}

interface CategoryKeywordItem {
  code: string
  parentCode: string | null
  level: number
  name: string
  keywords: string[]
}

const SCOPE_LABEL: Record<SubscriptionItem['scopeType'], string> = {
  role: '角色',
  user: '用户',
  shop: '店铺',
}

export function ComplianceSubscriptionsPage() {
  const [items, setItems] = useState<SubscriptionItem[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [scopeType, setScopeType] = useState<SubscriptionItem['scopeType']>('role')
  const [scopeKey, setScopeKey] = useState('')
  const [categoryCode, setCategoryCode] = useState('*')
  const [catKeywords, setCatKeywords] = useState<CategoryKeywordItem[]>([])
  const [kwDrafts, setKwDrafts] = useState<Record<string, string>>({})
  const [savingKwCode, setSavingKwCode] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    const [subRes, kwRes] = await Promise.all([
      api.get<{ items: SubscriptionItem[] }>('/compliance/subscriptions').catch(() => null),
      api.get<{ items: CategoryKeywordItem[] }>('/compliance/category-keywords').catch(() => null),
    ])
    setLoading(false)
    if (subRes) setItems(subRes.items || [])
    if (kwRes?.items) {
      setCatKeywords(kwRes.items)
      setKwDrafts(Object.fromEntries(kwRes.items.map((it) => [it.code, (it.keywords || []).join('、')])))
    }
  }, [])

  const saveCategoryKeywords = async (code: string) => {
    const raw = kwDrafts[code] || ''
    const keywords = raw
      .split(/[、,，\n]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    setSavingKwCode(code)
    try {
      const updated = await api.put<{ code: string; name: string; keywords: string[] }>(
        `/compliance/category-keywords/${encodeURIComponent(code)}`,
        { keywords }
      )
      setCatKeywords((prev) => prev.map((it) => (it.code === code ? { ...it, keywords: updated.keywords } : it)))
      setKwDrafts((prev) => ({ ...prev, [code]: (updated.keywords || []).join('、') }))
      toast.success(`已保存类目「${updated.name}」的巡检关键词`)
    } catch (err) {
      toast.error((err as Error)?.message || '保存关键词失败')
    } finally {
      setSavingKwCode(null)
    }
  }

  useEffect(() => {
    void load()
  }, [load])

  const add = async () => {
    const key = scopeKey.trim()
    if (!key) {
      toast.error('请填写订阅对象（角色码 / 用户 ID / 店铺 ID）')
      return
    }
    setSaving(true)
    const saved = await api
      .post<SubscriptionItem>('/compliance/subscriptions', {
        scopeType,
        scopeKey: key,
        categoryCode: categoryCode.trim() || '*',
        isEnabled: true,
      })
      .catch(() => null)
    setSaving(false)
    if (!saved) {
      toast.error('保存订阅失败')
      return
    }
    toast.success('订阅已保存')
    setScopeKey('')
    setCategoryCode('*')
    void load()
  }

  const toggle = async (item: SubscriptionItem) => {
    const next = !item.isEnabled
    setItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, isEnabled: next } : it)))
    const ok = await api
      .patch<SubscriptionItem>(`/compliance/subscriptions/${item.id}`, { isEnabled: next })
      .catch(() => null)
    if (!ok) {
      setItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, isEnabled: !next } : it)))
      toast.error('更新订阅状态失败')
    }
  }

  const remove = async (item: SubscriptionItem) => {
    const ok = await api.delete<{ deleted: boolean }>(`/compliance/subscriptions/${item.id}`).catch(() => null)
    if (!ok) {
      toast.error('删除订阅失败')
      return
    }
    setItems((prev) => prev.filter((it) => it.id !== item.id))
  }

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-orbit-bg p-6 text-(--text-primary) lg:p-8">
      <div className="mx-auto max-w-275 space-y-6">
        <div className="border-b border-orbit-border pb-5">
          <div className="mb-2 flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-[4px] border border-orbit-accent-deep/40 bg-orbit-accent/35 px-2 py-0.5 text-[10.5px] font-bold tracking-[0.04em] text-orbit-ink dark:bg-orbit-accent/15 dark:text-orbit-accent">
              <BellRing className="h-3 w-3" />
              合规分角色视图
            </span>
          </div>
          <h1 className="text-[26px] font-extrabold leading-none tracking-[-0.04em]">类目订阅</h1>
          <p className="mt-2 max-w-2xl text-[12.5px] leading-relaxed text-(--text-muted)">
            订阅决定合规雷达与首页风控提醒的默认过滤范围。`*` 表示全部类目；角色码示例：ops_director、anchor、ad_buyer、finance。
          </p>
        </div>

        {items.length > 0 && (
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <ShareChart
              title="订阅范围分布"
              variant="stacked"
              unit="条"
              data={[
                { name: '角色', value: items.filter((i) => i.scopeType === 'role').length },
                { name: '用户', value: items.filter((i) => i.scopeType === 'user').length },
                { name: '店铺', value: items.filter((i) => i.scopeType === 'shop').length },
              ]}
              caliber={[{ label: '口径', value: '类目订阅按范围类型统计' }]}
            />
            <ShareChart
              title="订阅启用状态"
              variant="stacked"
              unit="条"
              data={[
                { name: '已启用', value: items.filter((i) => i.isEnabled).length },
                { name: '已停用', value: items.filter((i) => !i.isEnabled).length },
              ]}
              caliber={[{ label: '口径', value: '类目订阅按启用状态统计' }]}
            />
          </div>
        )}

        <section className="rounded-2xl border border-orbit-border bg-orbit-surface p-5">
          <h2 className="mb-3 text-sm font-bold">新增订阅</h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-[140px_1fr_180px_auto]">
            <select
              value={scopeType}
              onChange={(e) => setScopeType(e.target.value as SubscriptionItem['scopeType'])}
              className="rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2 text-xs outline-none focus:border-orbit-primary/60"
            >
              <option value="role">角色</option>
              <option value="user">用户</option>
              <option value="shop">店铺</option>
            </select>
            <input
              value={scopeKey}
              onChange={(e) => setScopeKey(e.target.value)}
              placeholder={
                scopeType === 'role' ? '角色码，例如 anchor' : scopeType === 'user' ? '用户 ID' : '店铺 ID'
              }
              className="rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2 text-xs outline-none placeholder:text-(--text-muted) focus:border-orbit-primary/60"
            />
            <input
              value={categoryCode}
              onChange={(e) => setCategoryCode(e.target.value)}
              placeholder="类目码，* 表示全部"
              className="rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2 text-xs outline-none placeholder:text-(--text-muted) focus:border-orbit-primary/60"
            />
            <button
              type="button"
              onClick={() => void add()}
              disabled={saving}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-orbit-ink px-4 py-2 text-xs font-bold text-orbit-snow transition-opacity hover:opacity-90 disabled:opacity-40 dark:bg-orbit-snow dark:text-orbit-ink"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              添加
            </button>
          </div>
        </section>

        <section className="overflow-hidden rounded-2xl border border-orbit-border bg-orbit-surface">
          <div className="grid grid-cols-[100px_1fr_1fr_100px_60px] gap-3 border-b border-orbit-border px-4 py-2.5 text-[10.5px] font-semibold uppercase tracking-wider text-(--text-subtle)">
            <span>范围</span>
            <span>订阅对象</span>
            <span>类目</span>
            <span>状态</span>
            <span className="text-right">操作</span>
          </div>
          {loading ? (
            <div className="px-4 py-10 text-center text-xs text-(--text-muted)">加载中…</div>
          ) : items.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-(--text-muted)">
              暂无订阅。默认使用角色与在售类目匹配；添加后可按类目收敛提醒。
            </div>
          ) : (
            items.map((item) => (
              <div
                key={item.id}
                className="grid grid-cols-[100px_1fr_1fr_100px_60px] items-center gap-3 border-b border-(--border)/60 px-4 py-2.5 text-[11.5px] last:border-b-0"
              >
                <span className="font-semibold">{SCOPE_LABEL[item.scopeType]}</span>
                <span className="font-mono">{item.scopeKey}</span>
                <span className="font-mono">{item.categoryCode}</span>
                <button
                  type="button"
                  onClick={() => void toggle(item)}
                  className={cn(
                    'w-fit rounded-full border px-2 py-0.5 text-[10.5px] font-semibold transition-colors',
                    item.isEnabled
                      ? 'border-orbit-success/40 bg-orbit-success/10 text-status-success'
                      : 'border-orbit-border bg-orbit-surface2 text-(--text-muted)',
                  )}
                >
                  {item.isEnabled ? '已启用' : '已停用'}
                </button>
                <button
                  type="button"
                  onClick={() => void remove(item)}
                  className="justify-self-end rounded p-1 text-(--text-muted) transition-colors hover:bg-status-danger/10 hover:text-status-danger"
                  aria-label="删除订阅"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))
          )}
        </section>

        <section className="rounded-2xl border border-orbit-border bg-orbit-surface p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-1.5 text-sm font-bold">
                <Tag className="h-4 w-4 text-orbit-primary" />
                类目巡检关键词映射
              </h2>
              <p className="mt-1 text-[11.5px] text-(--text-muted)">
                配置各商品类目在全网巡检粗筛时命中的关键词（多个关键词用顿号、`、` 或逗号分隔），命中后将自动标为对应类目并进入待审队列。
              </p>
            </div>
          </div>

          {catKeywords.length === 0 ? (
            <p className="py-4 text-xs text-(--text-muted)">暂无启用中的类目记录</p>
          ) : (
            <div className="divide-y divide-(--border)/60">
              {catKeywords.map((cat) => (
                <div
                  key={cat.code}
                  className="grid grid-cols-1 items-center gap-3 py-2.5 md:grid-cols-[180px_1fr_auto]"
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold text-(--text-primary)">
                      {cat.level > 1 ? `↳ ${cat.name}` : cat.name}
                    </div>
                    <div className="font-mono text-[10px] text-(--text-subtle)">{cat.code}</div>
                  </div>
                  <input
                    value={kwDrafts[cat.code] ?? ''}
                    onChange={(e) => setKwDrafts((prev) => ({ ...prev, [cat.code]: e.target.value }))}
                    placeholder="例如：美妆、护肤、化妆品、功效宣称"
                    className="w-full rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-1.5 text-xs outline-none focus:border-orbit-primary/60"
                  />
                  <button
                    type="button"
                    onClick={() => void saveCategoryKeywords(cat.code)}
                    disabled={savingKwCode === cat.code}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-1.5 text-xs font-semibold text-(--text-primary) hover:border-orbit-primary/50 hover:text-orbit-primary disabled:opacity-50"
                  >
                    {savingKwCode === cat.code ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Save className="h-3.5 w-3.5" />
                    )}
                    保存
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
