export type Theme = 'dark' | 'light'

export interface NavItem {
  label: string
  icon?: React.ComponentType<{ className?: string }>
  href?: string
  children?: NavSubItem[]
  module?: string
  /** 多个模块任意命中即放行（与 route-manifest 的 anyModules 对齐） */
  anyModules?: string[]
}

export interface NavSubItem {
  label: string
  href: string
  module?: string
  anyModules?: string[]
}

export interface NavSection {
  title: string
  items: NavItem[]
  defaultCollapsed?: boolean
}

export interface StatCardData {
  id: string
  label: string
  value: string
  /** 环比涨跌（%）；后端无环比数据源时传 null，StatCard 不渲染涨跌角标，禁止伪造 0% */
  change: number | null
  changeLabel?: string
  icon: React.ComponentType<{ className?: string }>
  color: 'primary' | 'accent' | 'success' | 'warning'
  sparkData: { value: number }[]
}

export interface ChatUiBlock {
  type: 'table' | 'comparison' | 'alert' | 'chart'
  title: string
  columns?: string[]
  rows?: Array<Array<string | number>>
  items?: string[]
  tone?: 'neutral' | 'warning' | 'success'
}

export interface ChatHitlRequest {
  id: string
  question?: string
  tool?: string
  riskTier: string
  reason: string
  approvalUrl: string
  actions?: string[]
  /** 就地审批动作：存在时卡片直调既有审批实体的 Fastify RLS 写接口（决策案 / AI 写操作 / 合规确认） */
  approvalAction?: {
    type: 'decision_case' | 'ai_action' | 'compliance_ingest'
    caseId?: number
    toolLogId?: number
    inboxItemId?: number
    label?: string
  }
}

export interface ChatAttachment {
  name: string
  mimeType: string
  /** data URL（图片直传多模态模型；Excel 走导入接口） */
  dataUrl?: string
  sizeBytes?: number
}

export interface ChatVariant {
  content: string
  trace?: string[]
  blocks?: ChatUiBlock[]
  hitl?: ChatHitlRequest[]
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  timestamp: string
  /** 推理过程与工具调用轨迹（默认折叠） */
  trace?: string[]
  /** AG-UI 兼容受控卡片 */
  blocks?: ChatUiBlock[]
  /** 写操作审批卡 */
  hitl?: ChatHitlRequest[]
  /** 重新生成产生的消息分支 */
  variants?: ChatVariant[]
  activeVariant?: number
  attachments?: ChatAttachment[]
  /** 关联的后端 Run ID（用于时间线跳转与断点重放） */
  runId?: string
  /** 是否执行失败（展示从断点重放快捷按钮） */
  failed?: boolean
}

export interface Conversation {
  id: string
  title: string
  lastMessage: string
  timestamp: string
  unread?: boolean
  ownerName?: string
}

// ─── 业务通用类型 ───

// ─── 场次管理 ───
export interface Session {
  id: string
  title: string
  anchor: string
  startTime: string
  endTime: string
  status: 'scheduled' | 'live' | 'ended' | 'cancelled'
  revenue: number
  viewers: number
  products: number
}

// ─── 主播 ───
export interface Anchor {
  id: string
  name: string
  avatar?: string
  status: 'active' | 'inactive' | 'training'
  followers: number
  avgViewers: number
  conversionRate: number
  revenue: number
  skills: string[]
}

// ─── BI 仪表盘指标 ───
// ─── 退款分析 ───
export interface RefundRecord {
  id: string
  orderId: string
  amount: number
  reason: string
  status: 'pending' | 'approved' | 'rejected'
  createdAt: string
  anchor: string
}

// ─── 异常检测 ───
export interface AnomalyEvent {
  id: string
  type: string
  severity: 'low' | 'medium' | 'high' | 'critical'
  description: string
  detectedAt: string
  status: 'open' | 'acknowledged' | 'resolved'
}

// ─── 账号管理 ───
export interface UserAccount {
  id: number
  username: string
  realName: string
  role: string
  roleName: string
  roomIds?: number[]
  roomNames?: string[]
  status: number
  lastLogin: string | null
  createdAt: string
  modules?: string[]
}

export interface RoleInfo {
  code: string
  name: string
  description: string
  modules: string[]
}

export interface ModuleInfo {
  code: string
  name: string
  icon: string
  sort_order: number
  assigned_roles?: string[]
  /** 是否启用（模块热插拔） */
  is_enabled?: boolean
  /** 是否核心模块（核心模块不可关闭） */
  is_core?: boolean
}

export interface LiveRoom {
  id: number
  name: string
  platform: string
  status: string
  created_at: string
  updated_at?: string
}

// ─── 人员管理 ───
export interface PersonnelItem {
  id: number
  name: string
  type: 'anchor' | 'operator' | 'manager'
  employeeId?: string
  platform?: string
  status: number
  createdAt: string
}

// ─── 多平台与店铺 ───
export interface ShopInfo {
  id: number
  name: string
  status: string
  authStatus: string
}

export interface PlatformCapabilities {
  supportsLive: boolean
  supportsShelf: boolean
  supportsContent: boolean
  supportsAds: boolean
  supportsAutoSync: boolean
  supportsManualUpload: boolean
  availableMetrics: string[]
  supportedModules: string[]
}

export interface PlatformInfo {
  platform_code: string
  platform_name: string
  category: 'live' | 'shelf' | 'content'
  is_enabled: boolean
  sort_order: number
  icon?: string
  api_config?: Record<string, any>
  shops: ShopInfo[]
  isPermitted: boolean
  capabilities: PlatformCapabilities | null
}


