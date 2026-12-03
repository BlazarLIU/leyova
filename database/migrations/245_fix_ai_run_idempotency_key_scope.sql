-- database/migrations/245_fix_ai_run_idempotency_key_scope.sql
-- M12：ai_v2_run 幂等键改为租户内唯一
--
-- 问题：原唯一索引 uq_ai_v2_run_idempotency 只作用于 (idempotency_key)，
--       A 租户先用了某幂等键后，B 租户用同一个键会被 23505 拒绝或误命中
--       A 租户的旧 Run（跨租户串数据）。
-- 修复：唯一索引改为 (tenant_id, idempotency_key)，语义为「同一租户内幂等重放」；
--       不同租户可以使用相同幂等键互不影响。
BEGIN;

DROP INDEX IF EXISTS public.uq_ai_v2_run_idempotency;

CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_v2_run_idempotency
  ON public.ai_v2_run (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

COMMIT;
