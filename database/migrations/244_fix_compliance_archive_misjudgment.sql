-- 244: 合规归档误判数据修复（M2）
--
-- 问题：archiveExpiredRules 旧逻辑把「生效满 3 年」也当作归档条件，
--       但生效满 3 年 ≠ 失效——长期有效的规则（如通用宣传禁语）被误归档，
--       从正式合规列表消失。
--
-- 方案：撤销「archive_reason = 'superseded'（即仅因年限归档）且官方未废止
--       且仍是该规则最新快照」的归档记录，并写入撤销审计流水。
--       代码侧同步收紧：归档只认 expired_at（已失效）。

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '120s';

WITH restored AS (
  UPDATE public.compliance_rule_snapshot s
     SET archived_at = NULL,
         archive_reason = NULL,
         retention_until = NULL
   WHERE s.archived_at IS NOT NULL
     AND s.archive_reason = 'superseded'
     AND (s.expired_at IS NULL OR s.expired_at > now())
     -- 仅撤销仍是该 external_id 最新快照的行；已被新版本取代的历史快照保持归档
     AND NOT EXISTS (
       SELECT 1 FROM public.compliance_rule_snapshot newer
        WHERE newer.tenant_id = s.tenant_id
          AND newer.platform_code = s.platform_code
          AND newer.external_id = s.external_id
          AND newer.fetched_at > s.fetched_at
     )
  RETURNING s.tenant_id, s.id, s.platform_code
)
INSERT INTO public.compliance_archive_log
  (tenant_id, rule_id, platform_code, action, reason, retention_until, payload, operated_by)
SELECT tenant_id, id, platform_code, 'unarchived', 'misarchived_active_rule', NULL,
       jsonb_build_object('correctedAt', now(), 'reason', '生效满3年不等于失效'), NULL
  FROM restored;

DO $$
DECLARE
  restored_count int;
BEGIN
  SELECT count(*) INTO restored_count
    FROM public.compliance_archive_log
   WHERE action = 'unarchived' AND reason = 'misarchived_active_rule';
  RAISE NOTICE '244 完成：撤销 % 条误归档规则', restored_count;
END $$;

COMMIT;
