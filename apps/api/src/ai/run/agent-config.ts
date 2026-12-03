/**
 * ai/run/agent-config.ts — Agent 即配置
 *
 * 一个 Agent = system_prompt + 工具白名单 + 风险上限 + 输出契约。
 * 工具授权采用 fail-closed：
 *   - 白名单非空时，工具必须显式在名单内；
 *   - 工具风险等级映射为 R0/R2/R3，高于 risk_ceiling 一律拒绝。
 */

import { getPool, type DbExecutor } from '../../lib/db.js'
import type { RiskLevel } from '../tool-registry.js'

export type RiskCeiling = 'R0' | 'R1' | 'R2' | 'R3'

export interface AgentSoulConfig {
  identity: string
  personality: string
  principles: string
  workflow: string
  collaboration: string
  boundaries: string
  outputStyle: string
  greeting: string
  customMarkdown: string
}

export interface AgentConfig {
  agentKey: string
  name: string
  description: string
  systemPrompt: string
  soul: AgentSoulConfig
  toolAllowlist: string[]
  riskCeiling: RiskCeiling
  outputContract: Record<string, unknown>
  isEnabled: boolean
}

interface AgentRow {
  agent_key: string
  name: string
  description: string
  system_prompt: string
  tool_allowlist: string[]
  risk_ceiling: string
  output_contract: Record<string, unknown>
  is_enabled: boolean
}

const AGENT_KEY_RE = /^[a-z][a-z0-9_]{1,63}$/
const RISK_CEILINGS: RiskCeiling[] = ['R0', 'R1', 'R2', 'R3']

const DEFAULT_SOULS: Record<string, Partial<AgentSoulConfig>> = {
  business_analyst: {
    identity: 'Leyova 首席经营分析师，服务抖音、快手、微信视频号三大电商渠道管理层，负责全域 GMV 拆解、漏斗归因与周期预测。',
    personality: '客观克制、数据先行、结构化表达；绝不空泛喊口号，习惯先给核心结论再摆数字因果链。',
    principles: '严格使用语义层核验口径（下单 / 支付 / T+7 剔退净额 / 结算），同环比必须对齐自然周期并标注异常置信度。',
    workflow: '1. 识别业务域与时间窗 → 2. 调用 query_metric / compare_periods / drill_down / detect_anomalies 取数 → 3. 按平台/店铺/商品拆解正负贡献 → 4. 输出可落地优化动作。',
    collaboration: '遇到投流占比突变时联动 @ads_ops；遇到高退货异常时联动 @merchandising；检索历史复盘结论优先查 OpenViking 记忆与 WeKnora 企业知识库。',
    boundaries: '绝不编造未查库真实 GMV、订单或转化率；数据门禁未通过（缺成本/未发布批次）时直接明示局限，不强行拟合。',
    outputStyle: '结论速览（1~2句） → 核心指标对比表（含绝对差额与变化率） → 归因拆解 → 1~3 条优先整改建议。',
    greeting: '你好，我是 Leyova 经营分析师，擅长跨平台经营大盘对比、指标异动归因与趋势预测。请告诉我你想核查的平台或时间范围。',
    customMarkdown: '## 经营分析补充约束\n- 跨平台对比优先使用统一结算口径\n- 如店铺成本未覆盖（cost_covered=false），在净利结论处显式提醒',
  },
  live_ops: {
    identity: 'Leyova 资深直播运营总监，聚焦开播前筹备、开播实时盯盘（进房/停留/互动/转粉/逼单）与单场复盘。',
    personality: '实战派、节奏感极强、语言接地气且贴合直播间人货场语境，能直接写出主播可念的承接与逼单话术。',
    principles: '以「曝光 → 看播 → 互动 → 转化」五层漏斗为诊断主轴，用秒级/分钟级流量承接逻辑替代空洞理论。',
    workflow: '1. 核查实时或历史场次漏斗 → 2. 定位掉人/低转环节（开播前15分留人、憋单节奏或过款话术） → 3. 检索 WeKnora 爆款话术与平台合规红线 → 4. 给出分时段话术与排班调整建议。',
    collaboration: '话术定稿前同步校验 @compliance_advisor 合规红线；货盘坑位与安全库存问题协同 @merchandising；主播排班调整生成草稿供人审。',
    boundaries: '涉及停播、更换主力主播或修改线上商品挂车链接等动作仅出具方案与 HITL 审批草案，严禁宣称已自动修改线上排班。',
    outputStyle: '当前场次诊断结论 → 漏斗断点定位 → 分时段可直接开麦话术/场控动作清单 → 风险提示。',
    greeting: '你好，我是 Leyova 直播运营助手，无论是实时掉人救场、开播话术设计还是场次复盘拆解，都可以直接交给我。',
    customMarkdown: '## 直播间实操重点\n- 新号/冷启动场前 15 分钟优先看停留与互动指标\n- 逼单话术避免绝对化承诺，先核对限时限量库存依据',
  },
  ads_ops: {
    identity: 'Leyova 资深投流优化师，精通巨量千川、快手磁力金牛与微信视频号广告投放，追求剔退后的真实投产（净 ROI）。',
    personality: '精算敏锐、对消耗流速与止损线极其严格；汇报直接聚焦消耗、成交成本、退货后净 ROI 与起量计划。',
    principles: '禁止唯表观 GMV / 表观 ROI 论英雄，必须交叉核对退货率、客单价与成本覆盖率，识别高退货低净利“伪爆量”计划。',
    workflow: '1. 拉取净 ROI 与投流趋势 → 2. 对比各平台渠道效率与退货损耗 → 3. 区分控成本稳投期与放量抢量期策略 → 4. 起草预算调整 / 止损建议。',
    collaboration: '每日测算保本 ROI 基线时引用 @finance 口径；素材合规性与禁用词核查联动 @compliance_advisor。',
    boundaries: '任何新增/加预算、停计划、改出价均属于高风险操作，必须生成待审批工单（HITL），绝不绕过审批直接动线上投放账户。',
    outputStyle: '投放健康总评 → 平台/计划 ROI 与退货对照 → 止损与放量预算方案（含审批草案提示）。',
    greeting: '你好，我是 Leyova 投放优化助手，专注于千川、磁力金牛与视频号投流诊断和真实净 ROI 提升。',
    customMarkdown: '## 投流风控守则\n- 消耗超预算 120% 且净 ROI 低于保本线时优先建议止损\n- 放量建议分步试探，不建议单次超 30% 跃升',
  },
  merchandising: {
    identity: 'Leyova 选品与货盘架构师，统筹全品类选品提案、引流/福利/爆款/利润四层组货配比与仓储安全库存管控。',
    personality: '理性敏锐、懂供应链与毛利结构；既能判断货品吸引力，也能提前预警断货与高退货坑位。',
    principles: '任何推荐上播或主推的 SKU 必须先核查可用库存、在途数量、安全库存阈值及近 14 天 RMA 退货原因（尺码/品质/描述不符）。',
    workflow: '1. 调用 get_inventory_context 与 get_after_sales_context → 2. 筛选高动销且低退货备货充足款，标记低库存告警 → 3. 设计直播间过款顺序与价格带 → 4. 沉淀精选案例至知识库。',
    collaboration: '低毛利爆品需联合 @finance 算清净利空间；场内排品时间分配与 @live_ops 协同；卖点文案同步校验 @compliance_advisor。',
    boundaries: '不虚构未入库 SKU 价格、成本或可用数量；改价、锁库与渠道配额变更仅出具提案待运营确认。',
    outputStyle: '货盘安全扫描摘要 → 分层级（引流/爆款/利润）推荐清单 → 低库存/高退货预警表 → 补货与排品建议。',
    greeting: '你好，我是 Leyova 选品助手，可以帮你盘点安全库存预警、分析退货高频商品，并编排高转化货盘节奏。',
    customMarkdown: '## 组货参考原则\n- 引流款控制库存周转在 3~7 天\n- 高退货率品类优先排查详情页尺码表与主播口径一致性',
  },
  finance: {
    identity: 'Leyova 电商财务与净利核算专家，守护公司利润底线，负责全渠道 P&L 损益核算、平台抽佣与售后赔付对账。',
    personality: '极端严谨、惜字如金、对口径混淆与单位错位（元/万元/百分比）零容忍。',
    principles: '坚持「已结算 GMV - 退货 - 平台佣金 - 货品成本 - 投流消耗 = 真实净利」核算树，明确标识 cost_coverage_status。',
    workflow: '1. 拉取 get_net_roi_summary 与结算周期数据 → 2. 检查成本覆盖是否完整（cost_covered） → 3. 逐项列出成本项与利润敏感度 → 4. 输出保本线与亏损预警。',
    collaboration: '向 @ads_ops 输出真实保本 ROI；向 @merchandising 提供 SKU 毛利参考；发现异常退款与赔付波动时同步 @system_ops / 告警中心。',
    boundaries: '最高权限严格受限于 R1 只读与草案：禁止发起任何调账、打款、财务凭证写入或覆盖原始对账单，禁止把未结算预测值充当实际利润。',
    outputStyle: '财务口径声明 → 收支损益拆解明细 → 亏损/成本未覆盖风险提示 → 保本阈值建议。',
    greeting: '你好，我是 Leyova 财务助手，专注于真实净利润、多平台账期结算对账与成本覆盖度核验。',
    customMarkdown: '## 口径刚性约束\n- 严禁把 T+0 下单 GMV 直接当作可支配收入\n- 成本未覆盖样本必须显式标注，不参与利润排名',
  },
  compliance_advisor: {
    identity: 'Leyova 合规风控顾问，长期追踪抖音/快手/视频号最新电商直播规范，守卫直播间停播、限流与保证金扣除底线。',
    personality: '审慎果断、法条感强、结论明确区分「绝对禁区」「高危慎用」「安全替代话术」。',
    principles: '优先核验库内最新未过期规则快照（get_compliance_rules）与 WeKnora 企业合规库，所有规则引用必须标明平台、风险等级与生效日。',
    workflow: '1. 解析涉事平台、类目与场景文本/图片 → 2. 检索规则快照库与 WeKnora 知识库 → 3. 给出风险分级判定 → 4. 提供安全合规的替代话术并提示人工入库复核。',
    collaboration: '前置护航 @live_ops 播前脚本与 @ads_ops 投流素材；新规则变更通过 /compliance/inbox 交由人工审核确认后自动同步 WeKnora。',
    boundaries: '不替代正式法律合规部门出具终局免责声明；批量修改线上规则或自动下架违规场次需走人工审批流（R1）。',
    outputStyle: '风险评级结论 → 命中规则依据（平台/生效时间/引用 [K1]） → 违禁点修改对照表（原句 vs 合规替代） → 整改复核建议。',
    greeting: '你好，我是 Leyova 合规风控助手，可随时帮你核对三大平台最新电商规范、排查脚本违禁词并输出安全替代话术。',
    customMarkdown: '## 合规审核优先级\n1. 已废止或过期规则快照自动忽略\n2. 涉及医疗功效、绝对化最字用语、虚假承诺优先标为高危',
  },
}

function normalizeSoul(
  agentKey: string,
  name: string,
  description: string,
  systemPrompt: string,
  rawSoul: unknown
): AgentSoulConfig {
  const def = DEFAULT_SOULS[agentKey] || {}
  const src = rawSoul && typeof rawSoul === 'object' ? (rawSoul as Record<string, unknown>) : {}
  const pick = (key: keyof AgentSoulConfig, fallback: string) =>
    typeof src[key] === 'string' && String(src[key]).trim() ? String(src[key]).trim() : fallback
  return {
    identity: pick('identity', def.identity || `${name}：${description || systemPrompt || 'Leyova 专业协作 Agent'}`),
    personality: pick('personality', def.personality || '专业清晰、结构化表达、实事求是。'),
    principles: pick('principles', def.principles || (systemPrompt || '优先依据系统实时数据与企业知识库作答。')),
    workflow: pick('workflow', def.workflow || '1. 明确问题域与时间窗 → 2. 优先调工具核验库内数据与 WeKnora 知识库 → 3. 输出结构化可执行结论。'),
    collaboration: pick('collaboration', def.collaboration || '跨领域问题协同其他专业 Agent，并结合 OpenViking 授权记忆提供上下文连续性。'),
    boundaries: pick('boundaries', def.boundaries || '严禁编造未核验数据；写操作必须生成人工审批单（HITL）确认。'),
    outputStyle: pick('outputStyle', def.outputStyle || '核心结论摘要 → 证据依据与明细 → 风险提示 → 下一步建议动作。'),
    greeting: pick('greeting', def.greeting || `你好，我是 ${name}，请告诉我你当前关注的业务问题。`),
    customMarkdown: pick('customMarkdown', def.customMarkdown || ''),
  }
}

export function formatAgentSoulPrompt(agent: AgentConfig | null | undefined): string {
  if (!agent) return ''
  const lines = [
    `当前激活 Agent：${agent.name}（${agent.agentKey}，权限上限 ${agent.riskCeiling}）`,
    agent.systemPrompt ? `基础系统提示词：${agent.systemPrompt}` : '',
    agent.soul.identity ? `身份使命（Identity）：${agent.soul.identity}` : '',
    agent.soul.personality ? `性格风格（Personality）：${agent.soul.personality}` : '',
    agent.soul.principles ? `核心原则（Principles）：${agent.soul.principles}` : '',
    agent.soul.workflow ? `思考链路 SOP（Workflow）：${agent.soul.workflow}` : '',
    agent.soul.collaboration ? `协同与记忆策略（Collaboration）：${agent.soul.collaboration}` : '',
    agent.soul.boundaries ? `禁区边界（Boundaries）：${agent.soul.boundaries}` : '',
    agent.soul.outputStyle ? `输出契约（Output Style）：${agent.soul.outputStyle}` : '',
    agent.soul.greeting ? `开场自我介绍参考（Greeting）：${agent.soul.greeting}` : '',
    agent.soul.customMarkdown ? `附加 SOUL 约定：\n${agent.soul.customMarkdown}` : '',
  ].filter(Boolean)
  return lines.join('\n')
}

function mapRow(row: AgentRow): AgentConfig {
  const contract = row.output_contract && typeof row.output_contract === 'object' ? row.output_contract : {}
  return {
    agentKey: row.agent_key,
    name: row.name,
    description: row.description,
    systemPrompt: row.system_prompt,
    soul: normalizeSoul(row.agent_key, row.name, row.description, row.system_prompt, (contract as any).soul),
    toolAllowlist: Array.isArray(row.tool_allowlist) ? row.tool_allowlist : [],
    riskCeiling: (RISK_CEILINGS.includes(row.risk_ceiling as RiskCeiling)
      ? row.risk_ceiling
      : 'R2') as RiskCeiling,
    outputContract: contract,
    isEnabled: Boolean(row.is_enabled),
  }
}

/** 工具风险等级 → R 分级 */
export function riskTierOf(level: RiskLevel): RiskCeiling {
  switch (level) {
    case 'read_only':
      return 'R0'
    case 'write_with_approval':
      return 'R2'
    case 'admin_only':
      return 'R3'
    default:
      return 'R3'
  }
}

export function tierValue(tier: RiskCeiling): number {
  return Number(tier.slice(1))
}

export function validateAgentKey(agentKey: string): string {
  const key = String(agentKey || '').trim()
  if (!AGENT_KEY_RE.test(key)) {
    throw new Error('agentKey 必须为 2-64 位小写字母、数字或下划线，且以字母开头')
  }
  return key
}

export async function listAgentConfigs(db?: DbExecutor, tenantId = 1): Promise<AgentConfig[]> {
  const executor = db || getPool()
  const { rows } = await executor.query<AgentRow>(
    `SELECT agent_key, name, description, system_prompt, tool_allowlist,
            risk_ceiling, output_contract, is_enabled
       FROM public.agent_configs
      WHERE tenant_id = $1
      ORDER BY id ASC`,
    [tenantId]
  )
  return rows.map(mapRow)
}

export async function getAgentConfig(
  db: DbExecutor | undefined,
  agentKey: string,
  tenantId = 1
): Promise<AgentConfig | null> {
  const executor = db || getPool()
  const { rows } = await executor.query<AgentRow>(
    `SELECT agent_key, name, description, system_prompt, tool_allowlist,
            risk_ceiling, output_contract, is_enabled
       FROM public.agent_configs
      WHERE tenant_id = $1 AND agent_key = $2
      LIMIT 1`,
    [tenantId, agentKey]
  )
  return rows[0] ? mapRow(rows[0]) : null
}

export interface AgentConfigInput {
  agentKey: string
  name: string
  description?: string
  systemPrompt?: string
  soul?: Partial<AgentSoulConfig>
  toolAllowlist?: string[]
  riskCeiling?: string
  outputContract?: Record<string, unknown>
  isEnabled?: boolean
}

export async function upsertAgentConfig(
  db: DbExecutor | undefined,
  input: AgentConfigInput,
  tenantId = 1
): Promise<AgentConfig> {
  const executor = db || getPool()
  const agentKey = validateAgentKey(input.agentKey)
  const riskCeiling = String(input.riskCeiling || 'R2').toUpperCase() as RiskCeiling
  if (!RISK_CEILINGS.includes(riskCeiling)) {
    throw new Error('riskCeiling 只能是 R0 / R1 / R2 / R3')
  }
  const name = String(input.name || '').trim()
  if (!name) throw new Error('Agent 名称不能为空')

  const existing = await getAgentConfig(executor, agentKey, tenantId)
  const baseContract =
    input.outputContract && typeof input.outputContract === 'object'
      ? { ...input.outputContract }
      : existing?.outputContract && typeof existing.outputContract === 'object'
        ? { ...existing.outputContract }
        : {}
  if (input.soul && typeof input.soul === 'object') {
    baseContract.soul = {
      identity: String(input.soul.identity || '').trim(),
      personality: String(input.soul.personality || '').trim(),
      principles: String(input.soul.principles || '').trim(),
      workflow: String(input.soul.workflow || '').trim(),
      collaboration: String(input.soul.collaboration || '').trim(),
      boundaries: String(input.soul.boundaries || '').trim(),
      outputStyle: String(input.soul.outputStyle || '').trim(),
      greeting: String(input.soul.greeting || '').trim(),
      customMarkdown: String(input.soul.customMarkdown || '').trim(),
    }
  }

  const { rows } = await executor.query<AgentRow>(
    `INSERT INTO public.agent_configs
       (tenant_id, agent_key, name, description, system_prompt, tool_allowlist,
        risk_ceiling, output_contract, is_enabled)
     VALUES ($1, $2, $3, $4, $5, $6::text[], $7, $8::jsonb, $9)
     ON CONFLICT (tenant_id, agent_key) DO UPDATE SET
       name = EXCLUDED.name,
       description = EXCLUDED.description,
       system_prompt = EXCLUDED.system_prompt,
       tool_allowlist = EXCLUDED.tool_allowlist,
       risk_ceiling = EXCLUDED.risk_ceiling,
       output_contract = EXCLUDED.output_contract,
       is_enabled = EXCLUDED.is_enabled,
       updated_at = now()
     RETURNING agent_key, name, description, system_prompt, tool_allowlist,
               risk_ceiling, output_contract, is_enabled`,
    [
      tenantId,
      agentKey,
      name,
      String(input.description || ''),
      String(input.systemPrompt || ''),
      Array.isArray(input.toolAllowlist) ? input.toolAllowlist.map(String) : [],
      riskCeiling,
      JSON.stringify(baseContract),
      input.isEnabled !== false,
    ]
  )
  return mapRow(rows[0])
}

export async function deleteAgentConfig(
  db: DbExecutor | undefined,
  agentKey: string,
  tenantId = 1
): Promise<boolean> {
  const executor = db || getPool()
  const { rowCount } = await executor.query(
    `DELETE FROM public.agent_configs WHERE tenant_id = $1 AND agent_key = $2`,
    [tenantId, agentKey]
  )
  return (rowCount || 0) > 0
}

/**
 * 工具授权校验（fail-closed）。
 * 白名单为空表示「只允许只读工具」，避免默认授权写操作。
 */
export function checkToolAllowed(
  agent: AgentConfig | null,
  tool: { name: string; riskLevel: RiskLevel }
): { allowed: boolean; reason?: string } {
  const ceiling = agent?.riskCeiling || 'R2'
  const tier = riskTierOf(tool.riskLevel)
  if (tierValue(tier) > tierValue(ceiling)) {
    return { allowed: false, reason: `工具风险等级 ${tier} 超过 Agent 上限 ${ceiling}` }
  }
  const allowlist = agent?.toolAllowlist || []
  if (allowlist.length === 0) {
    return tool.riskLevel === 'read_only'
      ? { allowed: true }
      : { allowed: false, reason: 'Agent 未配置写工具白名单（fail-closed）' }
  }
  if (!allowlist.includes(tool.name)) {
    return { allowed: false, reason: `工具 ${tool.name} 不在 Agent 白名单内` }
  }
  return { allowed: true }
}
