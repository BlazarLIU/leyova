<h1 align="center">Leyova</h1>

<p align="center">
  <img src="apps/web/public/brand/leyova-primary-logo.png" alt="Leyova" width="320">
</p>

<p align="center">
  <strong>全渠道电商经营决策中枢</strong><br>
  让品牌自播与多平台经营，回到真实利润
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-663399.svg" alt="License" /></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/node-%3E%3D22-16A34A.svg" alt="Node" /></a>
  <a href="https://www.postgresql.org/"><img src="https://img.shields.io/badge/postgresql-14%2B-336791.svg" alt="PostgreSQL" /></a>
</p>

***

## 产品定位

Leyova 是面向**品牌自播团队、MCN 机构与跨平台电商卖家**的企业级经营决策系统。

系统将分散在抖音、快手、微信视频号三大核心直播电商平台的店铺交易、广告消耗、直播场次、商品货盘与人员绩效收敛到同一数据口径下：管理层看到可解释的真实利润，运营团队在决策工作室与行动闭环中推进改善，合规与数据质量门禁守住底线。

与只汇总 GMV 的工具不同，Leyova 以**真实净利（Net-ROI）**为核心口径（`v_net_roi_daily`）：平台扣点、投流消耗、退换货折损与成本版本逐层抵扣；成本未齐备时明确标记 `NULL` 并阻断量化预测，绝不输出虚高或拍脑袋数字。

## 适用场景

| 客户类型 | 典型问题 | Leyova 的解法 |
| :--- | :--- | :--- |
| 品牌自播团队 | 多平台数据割裂，利润算不清 | 三平台统一接入、指标目录统一口径、逐场净利复盘 |
| MCN / 代运营 | 多品牌多直播间，人效与排期混乱 | 多租户 RLS 隔离、场次排品推荐、主播效能分析 |
| 跨平台卖家 | 投放、货盘、合规各看各的 | 从引流到成交、从预测沙盒到决策工作室的完整闭环 |
| 企业数字化团队 | 私有化要求高，AI 容易编造数字 | 自托管部署、质量门禁、数字溯源、受控审批与全量审计 |

## 核心能力与 9 大运营工作面

前端导航以 `apps/web/src/data/route-manifest.ts` 为唯一事实源，收敛为 **9 大运营工作面**（106 个页面模块）：

| 工作面 | 核心模块与能力 |
| :--- | :--- |
| 今日作战 | 我的工作台、Bento 经营首页、经营驾驶舱、实时监控、数据分析、全渠道大盘、店铺看板、目标达成、改进任务、问题库、异常中心 |
| 场次 | 场次管理与日历排班、场次排品、智能排品推荐（毛利/GMV/清库存加权）、直播间健康度、多直播间总览、个人达成与直播登记、主播效能与复盘 |
| 货盘 | 商品结构分析、商品主数据与库存中心 |
| 流量与投放 | 全域投放与净 ROI、抖音短视频引流与三池调度、快手公私域/间接成交、视频号公私域、活动管理与竞品观察 |
| 订单履约售后 | 订单履约 SLA 看板与售后 RMA 工单（支持 `FEATURE_SCOPE` 范围控制） |
| 内容与达人 | 视频号全域带货与图文内容、话术库与提词器 |
| 人与钱 | 主播列表、主播档案与多维能力画像、排班设置、排班日历与 AI 排班推荐 |
| 数据 | 数据管理、CSV / Excel 模板上传、多平台自定义清洗接入向导、数据质量门禁与隔离台账 |
| 系统与合规 | 账号管理、角色与模块权限、运营人员、平台渠道 OAuth/凭证管理、直播间、系统配置与 AI、模块热插拔、审计日志、合规风控雷达、合规待审入库、类目订阅、巡检健康与违规看板 |

### 核心特性升级（Wave 0–3 架构）

- **Gate 1 硬性门禁与决策生命周期**：广告消耗、订单归因与生效成本未齐备时 fail-closed 阻断量化预测；决策案严格遵循 `OPTION_SELECTION -> REVIEWED -> LEARNED` 闭环并沉淀经验档案（`AiOpsDecisionStudioPage`）。
- **经营预测沙盒（Forecast Sandbox）**：基于真实历史指标与弹性参数进行多方案推演与对比，支撑投流与排品事前决策（`AiOpsForecastSandboxPage`）。
- **受控多 Agent 与 Hands 自驱巡检**：
  - 支持多模态能力槽位（`ai_model_profile`）与兼容 OpenAI / Anthropic 协议的外部模型；未配置外部模型时系统核心功能完整可用，AI 面板明确提示不可用。
  - `Lead Agent` + 6 个业务域专业 `Subagent`（含 `compliance_advisor` 合规顾问）、工具守卫（`tool-guardrails`）、循环熔断（`doom-loop`）、能力门禁（`capability-gate`）与租户自定义声明式工作流（`workflow-dsl`）。
  - `Hands` 定时自驱 Agent 按租户与飞书 / 钉钉 / 通用 Webhook 推送巡检与异动归因（全量留痕于 `ai_hand_run`）。
  - 全局浮窗 AI 副驾（`⌘J` 快捷键随时唤起，结合上下文协助分析与审批动作）。
- **合规风控与外部知识记忆引擎（可选）**：
  - 内置规则采集器、合规待审入库队列、类目订阅、合规归档与敏感词替换检查。
  - 支持原生 PostgreSQL + `pgvector` 知识库（PG-first，开箱即用），并支持按需挂载外部 **WeKnora**（文档解析/RAG）+ **Qdrant** 与 **OpenViking**（语义记忆）引擎。

## 平台覆盖与数据接入

- **覆盖平台**：抖音、快手、微信视频号（核心直播电商三平台；淘宝、天猫、小红书、京东、拼多多等货架电商模块已下线）。
- **两种接入方式**：
  1. **手动上传**：支持 CSV / Excel，提供列映射建议、清洗预演、导入幂等防重与导入前校验。
  2. **平台 API 同步**：配置店铺 OAuth / 应用凭证（AES-256-GCM 加密落库）后由任务队列自动拉取。系统不内置任何厂商凭证。

## 技术架构与安全基线

```text
Web 控制台 (React 19 + Vite 6 + Recharts 3) ─┐
外部 AI 客户端 ─ MCP (HMAC V2 + Bearer)  ─────┼──→ API 服务 (Fastify 5 + TS) ──→ PostgreSQL 14+ (RLS + pgvector + pg-boss)
后台调度 Worker / Hands 巡检 ─────────────────┘                                    └─ 可选外部服务: WeKnora / Qdrant / OpenViking
```

- **角色体系**：内置 6 类核心角色（`super_admin`、`ops_director`、`ops_staff`、`controller`、`hrbp`、`ad_buyer`），支持角色模块矩阵与自定义角色。已彻底下线原 `brand_viewer` 品牌方只读账号体系。
- **数据隔离**：基于 PostgreSQL 强制行级安全（`FORCE ROW LEVEL SECURITY`）与非超管数据库角色 `leyova_app`，按租户、平台、店铺与项目维度物理隔离（包括告警事件、总账凭证、导入指标与统计汇总）。
- **开放接口与质量门禁**：自动校验 OpenAPI（476+ 运行时操作）、静态 RLS 绕过守卫（`check:guardrails`）、Schema 漂移校验与离线/在线 LLM-as-Judge 评测套件（`ai:eval`）。

## 本地开发、运行与仓库发布工作流

> **工作区与仓库原则**：`/home/leyova/` 即系统源码仓库根目录。`.gitignore` 已排除运行时数据、依赖、密钥、日志、外部 AI 服务与内部资料，GitHub 仅提交可部署的系统源码与必要文档。

### 1. 本机服务运行（PM2）

```bash
# 查看当前本地在线服务（leyova-postgres / leyova-api / leyova-web / leyova-worker / leyova-mcp）
pm2 status

# 如需管理可选外部 AI 服务（WeKnora / Qdrant / OpenViking）
./scripts/ai-services.sh status
```

### 2. 本地开发与全量自检

环境要求：Node.js >= 22、pnpm >= 9、PostgreSQL >= 14（需 `vector` 与 `pg_trgm` 扩展）。

```bash
pnpm install
cp apps/api/.env.example apps/api/.env   # 若首次搭建；本机已配置 apps/api/.env 时勿覆盖

# 使用独立的 _test 库运行测试，切勿对本机运行库执行破坏性测试
pnpm test
pnpm check:guardrails
pnpm openapi:check
pnpm schema:check
pnpm build
```

### 3. 容器化部署验证（Docker Compose）

仓库内编排默认启用 `pgvector/pgvector:pg16` + API（内置 `pg-boss` 单容器调度）+ Web（Nginx），并支持通过 `--profile openviking` 按需开启语义记忆容器：

```bash
cp .env.example .env
# 替换 DB_PASSWORD / SESSION_SECRET / API_ENCRYPTION_KEY / LEYOVA_MCP_TOKEN / LEYOVA_MCP_SIGNING_SECRET 为强随机值

docker compose up -d
# 若需同步拉起 OpenViking：
# docker compose --profile openviking up -d
```

- **零内置账号**：新库初始化后无默认管理员密码，`instance_setup.status = 'pending'`；首次访问前端会自动引导至 `/setup`，使用服务端启动日志输出的一次性安装凭证（或预设 `LEYOVA_SETUP_TOKEN`）创建首位 `super_admin` 账号。
- **零预置大模型**：仓库与初始化迁移不包含任何大模型 API Key、默认服务端点或预设模型；部署后前往「系统配置与 AI」按需填写即可。

## 目录结构

```text
leyova/
├── apps/
│   ├── web/              # React 19 Web 控制台（9 大工作面、Bento/图表、全局浮窗副驾）
│   ├── api/              # Fastify 5 API 服务、多 Agent/Hands 编排、pg-boss 后台任务
│   └── mcp-server/       # 只读 MCP 数据网关
├── database/
│   ├── 01_schema.sql     # 全量基线 schema（与迁移 100~250 一致）
│   ├── 02_seed.sql       # 系统默认角色 / 模块 / 系统配置 / 告警规则 / 目标模板
│   └── migrations/       # 增量迁移链（101~252，共 148 个 SQL）
├── scripts/              # 架构守卫、健康探测、生产就绪自检、外部 AI 服务部署与备份脚本
├── docker-compose.yml    # 全栈与可选 OpenViking 容器编排
└── ecosystem.config.cjs  # 本机 PM2 进程配置
```

## 常用命令

| 命令 | 作用 |
| :--- | :--- |
| `pnpm dev` | 并行启动 Web、API 与 MCP 开发服务 |
| `pnpm build` | 构建全部工作区包 |
| `pnpm test` | 运行后端集成测试与前端契约/组件测试 |
| `pnpm --filter @leyova/api ai:eval` | 运行离线 LLM-as-Judge 评测集（支持 `--online`） |
| `pnpm check:guardrails` | 架构与口径安全静态守卫检查 |
| `pnpm schema:check` | 校验 `01_schema.sql` 与数据库一致性 |
| `pnpm openapi:check` | 校验 OpenAPI 文档与运行时路由一致性 |
| `pnpm ops:probe` | 生产健康探测 |
| `node scripts/verify-production-readiness.mjs` | 全栈生产就绪度一键巡检 |
