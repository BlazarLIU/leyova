-- database/migrations/246_align_net_roi_scope_comment.sql
-- M9：统一净 ROI 口径声明
--
-- 问题：v_net_roi_daily 的 net_roi 是「结算口径」（settled_gmv − cogs − platform_fee − ad_spend，
--       不含达人佣金/坑位费——fact_settlement_cycles 无该数据列），而 semantic-layer 的指标
--       label 声称「需佣金全口径」、/sessions 单场净利链路又含达人佣金与坑位费，
--       同名指标在不同页面出现两个数且无口径说明。
-- 修复（数据源限制下能做的正确收敛）：
--       1. 视图 COMMENT 显式声明结算口径公式与「不含佣金」事实；
--       2. semantic-layer net_roi label 同步纠正（代码侧）；
--       3. DecisionMetricsService.calculateNetRoi 契约注释标明单场口径与店铺日口径差异（代码侧）。
-- 不改公式本身：单场含佣金是更完整的口径（sessions.ts 缺佣金即判 NOT_EVALUABLE），
--               店铺日无法补扣佣金，缺成本不伪造的红线保持不变。
BEGIN;

COMMENT ON VIEW public.v_net_roi_daily IS
  '净利底座（结算口径）：net_profit = settled_gmv − cogs_amount − platform_fee − ad_spend，net_roi = net_profit / ad_spend。不含达人佣金/坑位费（fact_settlement_cycles 无该数据列，含佣金的单场口径见 /sessions 净利链路，两者不可直接对比）。成本覆盖不足时 cost_coverage_status 标记 PARTIAL/MISSING，net_profit/net_roi 保持 NULL，绝不补假数。';

COMMIT;
