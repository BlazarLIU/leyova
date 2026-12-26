/**
 * AssistantBlocks.tsx — 对话内嵌受控业务卡片（AG-UI ui.block / hitl.request）
 *
 * 复用在完整副驾 ChatPage 与全局悬浮窗 GlobalFloatingCopilot。
 * HITL 审批操作严格回走 Fastify RLS 写接口（withRlsContext 二次鉴权）。
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, Check, ExternalLink, Loader2, ShieldAlert, X } from 'lucide-react'
import { TrendChart } from '@/components/charts'
import { api } from '@/services/api'
import { toast } from '@/utils/toast'
import { cn } from '@/utils/cn'
import type { ChatHitlRequest, ChatUiBlock } from '@/types'

function toTrendSeries(block: ChatUiBlock) {
  if (!block.columns || block.columns.length < 2 || !block.rows?.length) return null
  const [xCol, ...valueCols] = block.columns
  const numericCols = valueCols.filter((_col, idx) =>
    block.rows!.some((row) => {
      const n = Number(String(row[idx + 1] ?? '').replace(/[,%¥万]/g, ''))
      return Number.isFinite(n) && row[idx + 1] !== '' && row[idx + 1] !== null
    })
  )
  if (numericCols.length === 0) return null
  const data = block.rows.map((row) => {
    const point: Record<string, any> = { [xCol]: String(row[0] ?? '') }
    valueCols.forEach((col, idx) => {
      const cleaned = Number(String(row[idx + 1] ?? '').replace(/[,%¥]/g, ''))
      if (Number.isFinite(cleaned)) point[col] = cleaned
    })
    return point
  })
  return {
    xKey: xCol,
    series: numericCols.slice(0, 3).map((col, idx) => ({
      key: col,
      label: col,
      variant: (idx === 0 ? 'area' : 'line') as 'area' | 'line',
    })),
    data,
  }
}

export function UiBlockCard({ block }: { block: ChatUiBlock }) {
  if (block.type === 'alert') {
    return (
      <div
        className={cn(
          'my-2 rounded-xl border px-3 py-2.5',
          block.tone === 'warning'
            ? 'border-status-warning/40 bg-status-warning/5'
            : 'border-orbit-border bg-orbit-surface2'
        )}
      >
        <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)]">
          <AlertTriangle className="w-3.5 h-3.5 text-status-warning" />
          {block.title}
        </div>
        <ul className="mt-1.5 space-y-1">
          {block.items?.map((item, index) => (
            <li key={index} className="text-[12px] text-[var(--text-muted)]">· {item}</li>
          ))}
        </ul>
      </div>
    )
  }

  const trend = block.type === 'chart' ? toTrendSeries(block) : null
  if (trend) {
    return (
      <div className="my-2">
        <TrendChart
          title={block.title}
          data={trend.data}
          xKey={trend.xKey}
          series={trend.series}
          height={175}
        />
      </div>
    )
  }

  return (
    <div className="my-2 rounded-xl border border-orbit-border bg-orbit-surface2 overflow-hidden">
      <div className="px-3 py-2 border-b border-orbit-border text-xs font-semibold text-[var(--text-secondary)]">
        {block.title}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          {block.columns && (
            <thead>
              <tr className="bg-orbit-surface3/50">
                {block.columns.map((column) => (
                  <th key={column} className="px-3 py-1.5 text-left font-medium text-[var(--text-muted)]">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {block.rows?.map((row, index) => (
              <tr key={index} className="border-t border-orbit-border/60">
                {row.map((cell, cellIndex) => (
                  <td key={cellIndex} className="px-3 py-1.5 text-[var(--text-secondary)]">{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

export function HitlCard({
  request,
  domain = 'live',
  onActionSuccess,
}: {
  request: ChatHitlRequest
  domain?: string
  onActionSuccess?: () => void
}) {
  const [submitting, setSubmitting] = useState(false)
  const [state, setState] = useState<'pending' | 'approved' | 'submitted' | 'dismissed'>('pending')
  const [caseNo, setCaseNo] = useState<string | null>(null)

  // 就地审批动作：直调既有审批实体的 Fastify RLS 写接口（服务端二次校验角色与数据范围）
  const approvalAction = request.approvalAction
  // 有效性：必须携带对应实体 id；缺失时兜底为草稿送审，避免渲染出必失败的按钮
  const hasValidApprovalAction = !!approvalAction && (
    (approvalAction.type === 'decision_case' && !!approvalAction.caseId) ||
    (approvalAction.type === 'ai_action' && !!approvalAction.toolLogId) ||
    (approvalAction.type === 'compliance_ingest' && !!approvalAction.inboxItemId)
  )

  const handleInlineAction = async (decision: 'approve' | 'reject') => {
    if (submitting || state !== 'pending' || !approvalAction) return
    setSubmitting(true)
    try {
      if (approvalAction.type === 'decision_case' && approvalAction.caseId) {
        // 决策案状态机：approve / reject 均为既有动作端点（APPROVE_ROLES 角色门禁）
        const res = await api.post<{ case?: { caseNo?: string } }>(
          `/decision-cases/${approvalAction.caseId}/${decision}`,
        )
        setCaseNo(res?.case?.caseNo || `#${approvalAction.caseId}`)
      } else if (approvalAction.type === 'ai_action' && approvalAction.toolLogId) {
        // AI 写操作审批：approve 执行回执 / reject 拒绝
        await api.post(`/ai/${decision}/${approvalAction.toolLogId}`)
      } else if (approvalAction.type === 'compliance_ingest' && approvalAction.inboxItemId) {
        // 合规情报确认：approve 写入规则快照 / reject 驳回
        await api.post(`/compliance/inbox/${approvalAction.inboxItemId}/${decision === 'approve' ? 'approve' : 'reject'}`)
      } else {
        throw new Error('审批参数缺失，无法执行')
      }
      setState(decision === 'approve' ? 'approved' : 'dismissed')
      if (decision === 'approve') {
        toast.success('已通过 RLS 校验并就地审批通过')
      } else {
        toast.info('已驳回该操作，未做任何业务变更')
      }
      onActionSuccess?.()
    } catch (err) {
      toast.error(`${decision === 'approve' ? '审批' : '驳回'}失败：${(err as Error)?.message || '当前账号无权或状态已变更'}`)
    } finally {
      setSubmitting(false)
    }
  }

  const handleSubmitDraft = async () => {
    if (submitting || state !== 'pending') return
    setSubmitting(true)
    try {
      const cleanQuestion = String(request.question || 'AI 写操作草案').split('\n\n[页面参考：')[0].slice(0, 140)
      const res = await api.post<{ case: { id: number; caseNo?: string } }>('/decision-cases', {
        title: `AI 写操作送审 · ${cleanQuestion}`.slice(0, 180),
        problemStatement: `${request.reason}\n原始指令：${cleanQuestion}`.slice(0, 2000),
        domain: domain === 'ads' || domain === 'merchandising' || domain === 'finance' ? domain : 'live',
        evidence: [],
        options: [
          { key: 'act', label: '按审批草案执行', riskLevel: request.riskTier || 'R2' },
          { key: 'no_action', label: '暂不执行（维持现状）', riskLevel: 'R1' },
        ],
        chosenOption: 'act',
        expectedImpact: {},
        riskLevel: request.riskTier || 'R2',
        measureAfterDays: 3,
        submit: true,
      })
      setCaseNo(res?.case?.caseNo || `#${res?.case?.id || ''}`)
      setState('submitted')
      toast.success('已通过 RLS 校验并送审')
      onActionSuccess?.()
    } catch (err) {
      toast.error(`送审失败：${(err as Error)?.message || '当前账号无权或参数不足'}`)
    } finally {
      setSubmitting(false)
    }
  }

  const handleDismiss = () => {
    setState('dismissed')
    toast.info('已暂缓该操作，未做任何业务变更')
  }

  return (
    <div className="my-2 rounded-xl border border-status-warning/45 bg-status-warning/5 px-3 py-2.5">
      <div className="flex items-center justify-between gap-2 text-xs font-semibold text-[var(--text-secondary)]">
        <span className="inline-flex items-center gap-1.5">
          <ShieldAlert className="w-3.5 h-3.5 text-status-warning" />
          需要人工确认 · 风险 {request.riskTier}
        </span>
        <Link
          to="/ai-ops/inbox"
          className="inline-flex items-center gap-0.5 text-[11px] font-medium text-orbit-primary hover:underline"
        >
          审批中心
          <ExternalLink className="w-3 h-3" />
        </Link>
      </div>
      {approvalAction?.label && (
        <p className="mt-1 text-[11.5px] font-semibold text-[var(--text-secondary)]">{approvalAction.label}</p>
      )}
      <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--text-muted)]">{request.reason}</p>
      {request.tool && (
        <p className="mt-0.5 text-[10.5px] font-mono text-[var(--text-subtle)]">工具：{request.tool}</p>
      )}

      {state === 'pending' ? (
        <div className="mt-2.5 flex items-center gap-2">
          {hasValidApprovalAction ? (
            // 就地审批：直接对既有审批实体执行，不经审批中心中转
            <>
              <button
                type="button"
                onClick={() => void handleInlineAction('approve')}
                disabled={submitting}
                className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-orbit-ink px-2.5 py-1.5 text-[11px] font-bold text-orbit-accent transition-colors hover:bg-orbit-primary hover:text-white disabled:opacity-50"
              >
                {submitting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
                确认执行
              </button>
              <button
                type="button"
                onClick={() => void handleInlineAction('reject')}
                disabled={submitting}
                className="inline-flex items-center gap-1 rounded-lg border border-orbit-border bg-orbit-surface px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:bg-orbit-surface2 disabled:opacity-50"
              >
                <X className="w-3 h-3" />
                驳回
              </button>
            </>
          ) : (
            // 兜底：无既有审批实体时，生成决策案送审
            <>
              <button
                type="button"
                onClick={() => void handleSubmitDraft()}
                disabled={submitting}
                className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-orbit-ink px-2.5 py-1.5 text-[11px] font-bold text-orbit-accent transition-colors hover:bg-orbit-primary hover:text-white disabled:opacity-50"
              >
                {submitting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
                确认生成并送审
              </button>
              <button
                type="button"
                onClick={handleDismiss}
                disabled={submitting}
                className="inline-flex items-center gap-1 rounded-lg border border-orbit-border bg-orbit-surface px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:bg-orbit-surface2 disabled:opacity-50"
              >
                <X className="w-3 h-3" />
                暂缓
              </button>
            </>
          )}
        </div>
      ) : state === 'approved' ? (
        <div className="mt-2 rounded-lg bg-orbit-success/15 px-2.5 py-1.5 text-[11px] font-semibold text-status-success">
          ✓ 已就地审批通过并写入执行回执
        </div>
      ) : state === 'submitted' ? (
        <div className="mt-2 rounded-lg bg-orbit-success/15 px-2.5 py-1.5 text-[11px] font-semibold text-status-success">
          ✓ 已创建决策案 {caseNo} 并进入待办审批
        </div>
      ) : (
        <div className="mt-2 rounded-lg bg-orbit-surface3 px-2.5 py-1.5 text-[11px] text-[var(--text-muted)]">
          已驳回/暂缓本次写操作
        </div>
      )}
    </div>
  )
}
