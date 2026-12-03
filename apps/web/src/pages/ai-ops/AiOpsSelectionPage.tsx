import { useState } from 'react'
import { SelectionPage } from '@/pages/ai/SelectionPage'
import { SelectionHistoryPage } from '@/pages/ai/SelectionHistoryPage'
import { History, ShoppingBag } from 'lucide-react'
import { cn } from '@/utils/cn'
import { useCopilotPageContext } from '@/contexts/CopilotContext'

export function AiOpsSelectionPage() {
  const [subTab, setSubTab] = useState<'selection' | 'history'>('selection')

  useCopilotPageContext({
    domain: 'merchandising',
    label: 'AI 全品类选品与智能提案',
    contextLabel: subTab === 'selection' ? '选品提案工作台' : '历史生成归档',
    summary: `当前处于选品工作面：${subTab === 'selection' ? '选品提案工作台' : '历史生成归档'}`,
    quickPrompts: [
      '结合当前库存与近期售后退货原因，推荐优先主推的 SKU 类型',
      '哪些库存偏低的爆品需要先补货再排品？',
      '如何平衡引流款与利润款的货盘配比？',
    ],
  })

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-orbit-bg h-full">
      <div className="px-6 py-3 border-b border-[var(--border)] bg-orbit-surface/95 backdrop-blur-md flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-orbit-success/20 text-status-ai border border-orbit-success/30">
            工作面 3 · 货与内容
          </span>
          <span className="text-sm text-[var(--text-secondary)] font-bold flex items-center gap-1.5">
            <ShoppingBag className="w-4 h-4 text-status-ai" />
            <span>AI 全品类选品与智能提案</span>
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setSubTab('selection')}
            className={cn(
              "px-3 py-1 rounded-lg text-xs font-semibold transition-all",
              subTab === 'selection'
                ? "bg-orbit-success/20 text-status-ai border border-orbit-success/40"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            )}
          >
            选品提案工作台
          </button>
          <button
            onClick={() => setSubTab('history')}
            className={cn(
              "px-3 py-1 rounded-lg text-xs font-semibold transition-all flex items-center gap-1",
              subTab === 'history'
                ? "bg-orbit-success/20 text-status-ai border border-orbit-success/40"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            )}
          >
            <History className="w-3.5 h-3.5" />
            <span>历史生成归档</span>
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
        {subTab === 'selection' ? <SelectionPage onViewHistory={() => setSubTab('history')} /> : <SelectionHistoryPage />}
      </div>
    </div>
  )
}
