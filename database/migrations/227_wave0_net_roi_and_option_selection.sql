-- ============================================================================
-- 迁移 227：Wave 0 底座（净利口径 / 决策选案 / 多模态能力槽位）
-- ----------------------------------------------------------------------------
-- 对应《Leyova 系统升级与重构方案（最终定稿版）》Wave 0：
--   1. 决策案状态机新增 OPTION_SELECTION，方案只能由人工 select_option 写入；
--   2. 新增 v_net_roi_daily 净利底座，成本不全时 net_profit/net_roi 明确为 NULL；
--   3. ai_model_profile 扩展 capability / 多模态输入 / 工具 / 流式 / 上下文窗口。
--
-- 设计约束：
--   · 绝不补假数：成本覆盖不足（无结算周期 / 无 COGS / 无平台费）时
--     仅返回 cost_coverage_status，net_profit 与 net_roi 保持 NULL；
--   · 已有决策案数据保留（历史 hardcode 预选由代码侧停止写入，不做破坏性清空）。
-- ============================================================================

BEGIN;

-- ────────────────────────────────────────────────────────────
-- 1. 决策案：OPTION_SELECTION 状态 + 人工选案留痕
-- ────────────────────────────────────────────────────────────
ALTER TABLE public.decision_cases
  DROP CONSTRAINT IF EXISTS decision_cases_status_check;

ALTER TABLE public.decision_cases
  ADD CONSTRAINT decision_cases_status_check CHECK (
    status = ANY (ARRAY[
      'DRAFT', 'INVESTIGATING', 'OPTION_SELECTION', 'PROPOSED',
      'AWAITING_APPROVAL', 'APPROVED', 'EXECUTING', 'AWAITING_REVIEW',
      'REVIEWED', 'LEARNED', 'ARCHIVED', 'DATA_INSUFFICIENT',
      'BLOCKED', 'REJECTED', 'CANCELLED'
    ]::text[])
  );

ALTER TABLE public.decision_cases
  ADD COLUMN IF NOT EXISTS chosen_option_reason text,
  ADD COLUMN IF NOT EXISTS option_selected_by integer,
  ADD COLUMN IF NOT EXISTS option_selected_at timestamp with time zone;

COMMENT ON COLUMN public.decision_cases.chosen_option_reason IS '人工选定方案的理由（select_option 必填，>=20 字）';
COMMENT ON COLUMN public.decision_cases.option_selected_by IS '人工选定方案的操作人';
COMMENT ON COLUMN public.decision_cases.option_selected_at IS '人工选定方案的时间';

-- ────────────────────────────────────────────────────────────
-- 2. 大模型能力槽位（单一多模态模型，不拆分 Vision / ASR 界面）
-- ────────────────────────────────────────────────────────────
ALTER TABLE public.ai_model_profile
  ADD COLUMN IF NOT EXISTS capability text NOT NULL DEFAULT 'chat',
  ADD COLUMN IF NOT EXISTS input_modalities text[] NOT NULL DEFAULT ARRAY['text']::text[],
  ADD COLUMN IF NOT EXISTS supports_tools boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS supports_stream boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS context_window integer,
  ADD COLUMN IF NOT EXISTS is_default_for_capability boolean NOT NULL DEFAULT false;

ALTER TABLE public.ai_model_profile
  DROP CONSTRAINT IF EXISTS ai_model_profile_capability_check;

ALTER TABLE public.ai_model_profile
  ADD CONSTRAINT ai_model_profile_capability_check CHECK (
    capability = ANY (ARRAY['chat', 'reasoning', 'multimodal', 'embedding', 'rerank']::text[])
  );

COMMENT ON COLUMN public.ai_model_profile.capability IS '模型能力槽位：chat/reasoning/multimodal/embedding/rerank';
COMMENT ON COLUMN public.ai_model_profile.input_modalities IS '支持的输入模态：text/image/audio/video';

-- 每个租户每个能力最多一个默认模型
CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_model_profile_default_capability
  ON public.ai_model_profile (tenant_id, capability)
  WHERE is_default_for_capability = true;

-- ────────────────────────────────────────────────────────────
-- 3. 净利底座：v_net_roi_daily
--    粒度：tenant_id + platform_code + shop_id + biz_date
--    来源：结算账期（成本/平台费/净利）+ 投流日耗 + 交易事实（兜底营收）
-- ────────────────────────────────────────────────────────────
CREATE OR REPLACE VIEW public.v_net_roi_daily
WITH (security_invoker = 'true') AS
WITH settle AS (
  SELECT c.tenant_id,
         c.platform_code,
         c.shop_id,
         c.order_date AS biz_date,
         sum(c.gross_gmv)::numeric(16,2)      AS gross_gmv,
         sum(c.settled_gmv)::numeric(16,2)    AS settled_gmv,
         sum(c.refund_deducted)::numeric(16,2) AS refund_deducted,
         sum(c.platform_fee)::numeric(16,2)   AS platform_fee,
         sum(c.ad_spend)::numeric(16,2)       AS settlement_ad_spend,
         sum(c.cogs_amount)::numeric(16,2)    AS cogs_amount,
         count(*)::int                        AS cycle_count
    FROM public.fact_settlement_cycles c
   GROUP BY c.tenant_id, c.platform_code, c.shop_id, c.order_date
), ad AS (
  SELECT a.tenant_id,
         a.platform_code,
         a.shop_id,
         a.biz_date,
         sum(a.ad_spend)::numeric(16,2) AS ad_spend
    FROM public.fact_ad_spend_daily a
   GROUP BY a.tenant_id, a.platform_code, a.shop_id, a.biz_date
), trade AS (
  SELECT t.platform_code,
         t.shop_id,
         t.biz_date,
         sum(t.gmv)::numeric(16,2)           AS gmv,
         sum(t.refund_amount)::numeric(16,2) AS refund_amount
    FROM public.fact_trade_daily t
   GROUP BY t.platform_code, t.shop_id, t.biz_date
), dates AS (
  SELECT platform_code, shop_id, biz_date FROM settle
  UNION
  SELECT platform_code, shop_id, biz_date FROM ad
  UNION
  SELECT platform_code, shop_id, biz_date FROM trade
), base AS (
  SELECT COALESCE(s.tenant_id, a.tenant_id, sh.tenant_id, 1) AS tenant_id,
         d.platform_code,
         d.shop_id,
         d.biz_date,
         COALESCE(t.gmv, s.gross_gmv, 0)::numeric(16,2) AS gmv,
         COALESCE(t.refund_amount, s.refund_deducted, 0)::numeric(16,2) AS refund_amount,
         COALESCE(NULLIF(s.settled_gmv, 0), s.gross_gmv,
                  (COALESCE(t.gmv, 0) - COALESCE(t.refund_amount, 0)))::numeric(16,2) AS settled_gmv,
         COALESCE(s.platform_fee, 0)::numeric(16,2) AS platform_fee,
         COALESCE(s.cogs_amount, 0)::numeric(16,2) AS cogs_amount,
         COALESCE(a.ad_spend, s.settlement_ad_spend, 0)::numeric(16,2) AS ad_spend,
         COALESCE(s.cycle_count, 0)::int AS cycle_count,
         (COALESCE(s.cycle_count, 0) > 0
          AND COALESCE(s.cogs_amount, 0) > 0
          AND COALESCE(s.platform_fee, 0) > 0) AS cost_covered
    FROM dates d
    LEFT JOIN settle s
           ON s.platform_code = d.platform_code AND s.shop_id = d.shop_id AND s.biz_date = d.biz_date
    LEFT JOIN ad a
           ON a.platform_code = d.platform_code AND a.shop_id = d.shop_id AND a.biz_date = d.biz_date
    LEFT JOIN trade t
           ON t.platform_code = d.platform_code AND t.shop_id = d.shop_id AND t.biz_date = d.biz_date
    LEFT JOIN public.dim_shop sh ON sh.id = d.shop_id
)
SELECT base.tenant_id,
       base.platform_code,
       base.shop_id,
       base.biz_date,
       base.gmv,
       base.refund_amount,
       base.settled_gmv,
       base.platform_fee,
       base.cogs_amount,
       base.ad_spend,
       base.cycle_count AS settlement_cycle_count,
       CASE
         WHEN base.cost_covered THEN 'COMPLETE'
         WHEN base.cycle_count > 0 OR base.cogs_amount > 0 THEN 'PARTIAL'
         ELSE 'MISSING'
       END AS cost_coverage_status,
       base.cost_covered,
       CASE
         WHEN base.cost_covered THEN
           round(base.settled_gmv - base.cogs_amount - base.platform_fee - base.ad_spend, 2)
         ELSE NULL
       END AS net_profit,
       CASE
         WHEN base.cost_covered AND base.ad_spend > 0 THEN
           round((base.settled_gmv - base.cogs_amount - base.platform_fee - base.ad_spend) / base.ad_spend, 2)
         ELSE NULL
       END AS net_roi,
       CASE
         WHEN base.cost_covered AND (base.settled_gmv - base.cogs_amount - base.platform_fee) > 0 THEN
           round(base.settled_gmv / (base.settled_gmv - base.cogs_amount - base.platform_fee), 2)
         ELSE NULL
       END AS breakeven_roi,
       ''::varchar AS channel_name,
       'net_roi_derived'::varchar AS source,
       false AS is_demo
  FROM base;

COMMENT ON VIEW public.v_net_roi_daily IS
  '净利底座：结算账期 + 投流日耗 + 交易事实。成本覆盖不足时 cost_coverage_status 标记 PARTIAL/MISSING，net_profit/net_roi 保持 NULL，绝不补假数。';

COMMIT;

-- version: 227_wave0_net_roi_and_option_selection
