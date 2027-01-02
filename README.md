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

---

## 产品定位

Leyova 是面向**品牌自播团队、MCN 机构与跨平台电商卖家**的企业级经营决策系统。

系统将分散在抖音、快手、微信视频号三大直播电商平台的店铺交易、广告消耗、直播场次、商品货盘与人员绩效收敛到同一数据口径下：管理层可查看可解释的真实利润，运营团队在决策工作室与行动闭环中推进改善，合规与数据质量门禁守住底线。

与只汇总 GMV 的工具不同，Leyova 以**真实净利（Net-ROI）**为核心口径（`v_net_roi_daily`）：平台扣点、投流消耗、退换货折损与生效成本版本逐层抵扣；当成本或归因数据未齐备时明确标记 `NULL` 并阻断量化预测，避免虚高或拍脑袋结论。

## 适用场景

| 客户类型 | 典型痛点 | Leyova 的解法 |
| :--- | :--- | :--- |
| 品牌自播团队 | 多平台数据割裂，真实利润算不清 | 三平台统一接入、指标目录统一口径、逐场净利复盘 |
| MCN / 代运营 | 多品牌多直播间，排期与人效协同难 | 多租户 RLS 隔离、AI 排班与排品建议、主播效能分析 |
| 跨平台卖家 | 投放、货盘、合规风控各自孤立 | 从引流到成交、从预测沙盒到决策工作室的闭环治理 |
| 企业研发团队 | 私有化合规要求高，AI 易编造数字 | 独立部署、质量门禁、数字证据溯源、受控审批与审计 |

## 核心能力与功能体系

前端路由由 `apps/web/src/App.tsx` 与 `apps/web/src/data/route-manifest.ts` 协同驱动，涵盖 **AI 运营主流程**（23 个专项页）与 **8 大经典业务工作面**：

| 域 / 工作面 | 核心能力 |
| :--- | :--- |
| AI 运营与决策中心 | 作战驾驶舱、决策工作室（`OPTION_SELECTION -> REVIEWED -> LEARNED`）、经营预测沙盒、AI 副驾对话（`⌘J`）、开播规划、提词器、实时盯盘、下播复盘与改进行动闭环 |
| 今日作战 | 我的工作台、经营首页、经营驾驶舱、实时监控、数据分析、全渠道大盘、店铺看板、目标达成、改进任务、问题库、异常中心 |
| 场次与排品 | 场次管理、场次排品、智能排品推荐、直播间健康度、多直播间总览、个人达成、直播登记与登记数据管理 |
| 货盘中心 | 商品结构分析、商品主数据与库存中心 |
| 流量与投放 | 全域投放与净 ROI、抖音短视频引流与三池调度、快手公私域与间接成交、视频号公私域、活动管理、竞品观察 |
| 内容与达人 | 视频号全域带货与图文内容、话术库 |
| 人与钱 | 主播列表、主播档案与能力画像、排班设置、排班日历与 AI 排班推荐 |
| 数据中台 | 数据管理、CSV / Excel 模板上传、多平台自定义清洗接入向导、数据质量门禁与隔离台账 |
| 系统与合规 | 账号管理、角色与模块权限、运营人员、平台与渠道管理、直播间管理、系统配置与 AI、模块热插拔、操作审计日志、合规风控雷达、合规待审入库、类目订阅、巡检健康与违规看板 |

### 关键架构特性

- **Gate 1 硬性门禁与决策闭环**：广告消耗、订单归因与生效成本未齐备时 fail-closed 阻断量化预测；审批通过后的决策案可回写排班 / 排品 / 话术并在度量日自动验收效果。
- **经营预测沙盒（Forecast Sandbox）**：基于真实历史基线与弹性参数进行多情景推演，辅助投流与加播前评估。
- **受控多 Agent 与 Hands 自驱巡检**：支持多模型协议配置、`Lead Agent` + 领域子 Agent 协同、工具守卫（`tool-guardrails`）、循环熔断（`doom-loop`）、租户声明式工作流（`workflow-dsl`）与飞书/钉钉/企微 Webhook 自驱推送；未配置外部大模型时核心业务功能仍完整可用。
- **原生知识库与分级记忆（PG-first，开箱即用）**：
  - **内置知识平台**：基于 PostgreSQL（`kb_collections` / `kb_chunks`）实现文档清洗、分块与 `pgvector` 向量检索优先（自动降级 `pg_trgm` 关键词检索），集成违禁词规则库与引用溯源，同步支撑合规规则采集与待审入库。
  - **内置记忆系统**：基于 `assistant_memory_items` 提供会话（`session`）、个人（`personal`）、角色（`role`）与组织（`org`）四域隔离记忆，内置 ACL 门禁、冲突转 `pending` 确认、遗忘衰减排序与审计；数字指标严禁走记忆覆盖，始终由工具实时核验。
  - **可选外部增强引擎**：可按需挂载 **WeKnora（+ Qdrant）** 或 **OpenViking** 作为外部知识/记忆适配器；未启用或不可达时自动无感回落至本地 PostgreSQL 引擎。

## 平台覆盖与数据接入

- **覆盖平台**：抖音、快手、微信视频号。
- **两种接入方式**：
  1. **手动上传**：支持 CSV / Excel，内置列映射建议、清洗预演、幂等防重与入库前质量校验。
  2. **平台 API 同步**：在平台管理配置店铺 OAuth 或 API 凭据（AES-256-GCM 加密存储）后由后台任务自动拉取，仓库不内置任何平台凭据。

## 技术架构与安全基线

```text
Web 控制台 (React 19 + Vite 6 + Recharts 3) ─┐
外部 AI 客户端 ─ MCP (HMAC V2 + Bearer)  ─────┼──→ API 服务 (Fastify 5 + TS) ──→ PostgreSQL 14+ (RLS + pgvector + pg-boss)
后台调度 Worker / Hands 巡检 ─────────────────┘                                    └─ 可选外部服务: WeKnora / Qdrant / OpenViking
```

- **角色与权限**：内置 6 类核心角色（`super_admin`、`ops_director`、`ops_staff`、`controller`、`hrbp`、`ad_buyer`），支持角色模块矩阵与细粒度覆盖授权。
- **数据隔离**：基于 PostgreSQL 强制行级安全（`FORCE ROW LEVEL SECURITY`）与应用层作用域守卫，按租户、平台、店铺与项目隔离数据。
- **工程质量门禁**：静态 RLS 绕过检查（`check:guardrails`）、Schema 漂移校验（`schema:check`）、OpenAPI 契约漂移校验（`openapi:check`，覆盖 480 个运行时接口）及自动化评测套件。

## 快速开始

### 推荐：统一一键部署脚本（Docker / 宿主机自动识别）

新环境无需预先准备外部记忆库、第三方插件或平台 OAuth 凭证，可直接通过根目录 `scripts/bootstrap.sh` 一键初始化环境与强随机密钥：

```bash
# 自动选择 Docker 或宿主机模式，并尝试拉起/接入 OpenViking + WeKnora（失败自动降级内置 PG 能力）
./scripts/bootstrap.sh

# 轻量模式：仅启动核心服务 + 内置知识库/记忆 + 内置 MCP 网关
./scripts/bootstrap.sh --no-ai

# 指定运行模式（docker / host）
./scripts/bootstrap.sh --mode docker
./scripts/bootstrap.sh --mode host
```

脚本幂等可执行，会自动补齐 `.env` 强随机密钥、确保内置 MCP 数据网关登记、并将未配置凭证的店铺自动置为人工上传模式；完成后访问 `http://localhost:5513/setup` 即可创建首位管理员。

### 方式一：手动 Docker Compose 部署

前置依赖：Docker & Docker Compose。

```bash
cp .env.example .env
# 请替换 .env 中的 DB_PASSWORD / SESSION_SECRET / API_ENCRYPTION_KEY /
# LEYOVA_MCP_TOKEN / LEYOVA_MCP_SIGNING_SECRET 为强随机值（或直接运行 ./scripts/bootstrap.sh --mode docker 自动生成）

docker compose up -d

# 如需同时一键拉起 OpenViking 记忆与 WeKnora（+ Qdrant + DocReader）知识库容器：
# docker compose --profile ai up -d
```

- **首次初始化**：新库初始化后无预设管理员密码，访问前端 `http://localhost:5513` 会自动跳转至 `/setup`，使用服务端启动日志输出的一次性安装 Token（或提前在 `.env` 中配置 `LEYOVA_SETUP_TOKEN`）创建首位 `super_admin`。
- **大模型配置**：仓库默认不预置任何大模型 API Key 或默认端点（`AI_ENABLED=false`），部署后可在「系统配置与 AI」界面按需配置。

### 方式二：本地源码开发

环境要求：Node.js >= 22、pnpm >= 9、PostgreSQL >= 14（需启用 `vector` 与 `pg_trgm` 扩展）。

```bash
# 1. 安装依赖并准备环境变量
pnpm install
cp apps/api/.env.example apps/api/.env

# 2. 初始化数据库结构与种子数据
pnpm db:migrate

# 3. 并行启动 Web、API 与 MCP 开发服务
pnpm dev
```

提交或发布前建议执行完整检查：

```bash
pnpm check:guardrails
pnpm openapi:check
pnpm schema:check
pnpm test
pnpm build
```

### 方式三：知识库与记忆引擎（内置默认启用 + 可选外部扩展）

**内部知识库与记忆引擎默认已内置在主系统中**（基于 PostgreSQL `pgvector` / `pg_trgm` 与 `assistant_memory_items`），部署后即可直接使用知识入库、合规检索与分级记忆；以下外部服务仅作为增强适配器按需接入：

| 组件 | 类型 | 定位与能力 | 说明 / 启用方式 |
| :--- | :--- | :--- | :--- |
| **本地知识平台（`kb_collections`）** | **原生内置（默认开启）** | 文档清洗分块、向量/关键词混合检索、违禁词库与引用回溯 | 随 PostgreSQL（`vector` + `pg_trgm`）开箱即用 |
| **本地分级记忆（`assistant_memory_items`）** | **原生内置（默认开启）** | 会话/个人/角色/组织四域记忆、ACL 隔离、冲突待审与衰减排序 | 随主库开箱即用；不依赖外部服务 |
| 平台与连接器兜底 | **原生内置人工上传模式** | 无官方 OAuth 凭证时自动设为 `manual_only`，直接支持 CSV / Excel 上传；后续可在「平台与渠道管理」绑定 API 凭证 |
| 内置与第三方 MCP 插件 | **内置网关默认开启 + HTTP/SSE 插件** | 内置 `leyova-data-gateway`（`/mcp`）开箱可用；第三方远程 HTTP/SSE 插件可在「系统运维 → MCP 插件网关」一键接入、加密存储凭证与发现工具 |
| **WeKnora + Qdrant（+ DocReader）** | 可选外部增强 | 复杂多格式文档解析与外部 RAG 检索 | 容器模式使用 `--profile ai` 或 `--profile weknora`；宿主机一键部署后自动创建服务账号、签发 `X-API-Key` 并写入配置（也可在「系统配置与 AI」手动填入） |
| **OpenViking** | 可选外部增强 | 跨会话语义记忆引擎增强 | 容器模式使用 `--profile ai` 或 `--profile openviking`；宿主机一键部署后自动将密钥与 `OPENVIKING_MEMORY_ENABLED=true` 写入配置并热生效 |

可在 `/setup` 首次初始化向导、后台「系统配置与 AI」页面或终端一键部署并自动完成接线（未部署时主链路自动使用内置知识库与记忆）：

```bash
# 查看外部 AI 依赖与服务状态
./scripts/ai-services.sh status

# 宿主机一键部署并接线全套外部 AI 引擎（OpenViking + WeKnora，自动探测标准版或 Lite 版）
./scripts/ai-services.sh deploy-all

# 或按需单独部署某一项
./scripts/ai-services.sh deploy-openviking
./scripts/ai-services.sh deploy-weknora-auto
./scripts/ai-services.sh deploy-weknora-lite      # 单机免库 Lite 版
./scripts/ai-services.sh deploy-weknora-standard  # 标准版（PostgreSQL + Qdrant + Redis）
```

## 目录结构

```text
leyova/
├── apps/
│   ├── web/              # React 19 Web 控制台（深浅色主题、图表看板、AI 副驾）
│   ├── api/              # Fastify 5 API 服务、多 Agent/Hands 编排、pg-boss 队列任务
│   └── mcp-server/       # 只读 MCP 数据网关
├── database/
│   ├── 01_schema.sql     # 全量基线 Schema
│   ├── 02_seed.sql       # 默认角色、模块目录、系统配置、告警与目标模板
│   └── migrations/       # 增量 SQL 迁移链（100~253，共 149 个 SQL 文件）
├── scripts/              # 一键部署 (bootstrap.sh)、架构守卫、健康探测、就绪度巡检与外部 AI 服务脚本
├── docker-compose.yml    # 全栈与可选 OpenViking 容器编排
└── ecosystem.config.cjs  # PM2 进程部署模板
```

## 常用命令

| 命令 | 作用 |
| :--- | :--- |
| `pnpm dev` | 并行启动 Web、API 与 MCP 开发服务 |
| `pnpm build` | 构建全部工作区包 |
| `pnpm test` | 运行后端集成测试与前端契约/组件测试 |
| `pnpm --filter @leyova/api ai:eval` | 运行离线 LLM-as-Judge 评测集（支持 `--online`） |
| `pnpm check:guardrails` | 架构与口径安全静态守卫检查 |
| `pnpm schema:check` | 校验 `01_schema.sql` 与数据库迁移一致性 |
| `pnpm openapi:check` | 校验 OpenAPI 文档与运行时路由一致性 |
| `pnpm ops:probe` | 生产健康探测 |
| `node scripts/verify-production-readiness.mjs` | 全栈生产就绪度一键巡检 |
