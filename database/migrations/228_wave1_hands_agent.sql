-- database/migrations/228_wave1_hands_agent.sql
-- Wave 1：Hands 定时自驱 Agent（运行记录 + 推送配置）与第 6 个域 Agent（合规风控）
BEGIN;

-- 1. 合规风控 Subagent：只读为主，风险上限 R1；工具白名单为空 = 仅只读工具
INSERT INTO public.agent_configs
  (tenant_id, agent_key, name, description, system_prompt, tool_allowlist, risk_ceiling)
VALUES
  (1, 'compliance_advisor', '合规风控', '平台规则、违禁词、资质门槛与直播行为红线',
   '你是合规风控助手，只引用平台规则与知识库；任何入库/整改动作必须人工确认。', '{}', 'R1')
ON CONFLICT (tenant_id, agent_key) DO NOTHING;

-- 2. Hands 推送配置：按租户 + Hand 类型配置飞书/钉钉/通用 Webhook（hand_key='*' 为兜底）
CREATE TABLE IF NOT EXISTS public.ai_hand_config (
  id BIGSERIAL PRIMARY KEY,
  tenant_id INT NOT NULL DEFAULT 1 REFERENCES public.tenants(id) ON DELETE CASCADE,
  hand_key VARCHAR(64) NOT NULL DEFAULT '*',
  webhook_url TEXT NOT NULL DEFAULT '',
  webhook_type VARCHAR(16) NOT NULL DEFAULT 'feishu'
    CHECK (webhook_type IN ('feishu', 'dingtalk', 'generic')),
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, hand_key)
);

ALTER TABLE public.ai_hand_config ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_ai_hand_config_tenant ON public.ai_hand_config;
CREATE POLICY p_ai_hand_config_tenant ON public.ai_hand_config
  USING ((tenant_id = rls_tenant_id()) OR (rls_role() = 'super_admin'))
  WITH CHECK ((tenant_id = rls_tenant_id()) OR (rls_role() = 'super_admin'));

-- 3. Hands 运行审计：每次执行都留痕（含跳过不打扰）
CREATE TABLE IF NOT EXISTS public.ai_hand_run (
  id BIGSERIAL PRIMARY KEY,
  tenant_id INT NOT NULL DEFAULT 1 REFERENCES public.tenants(id) ON DELETE CASCADE,
  hand_key VARCHAR(64) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'success'
    CHECK (status IN ('success', 'skipped', 'failed')),
  summary TEXT NOT NULL DEFAULT '',
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  pushed BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_hand_run_tenant_time
  ON public.ai_hand_run (tenant_id, created_at DESC);

ALTER TABLE public.ai_hand_run ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_ai_hand_run_tenant ON public.ai_hand_run;
CREATE POLICY p_ai_hand_run_tenant ON public.ai_hand_run
  USING ((tenant_id = rls_tenant_id()) OR (rls_role() = 'super_admin'))
  WITH CHECK ((tenant_id = rls_tenant_id()) OR (rls_role() = 'super_admin'));

COMMIT;
