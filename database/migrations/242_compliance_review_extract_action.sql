-- 242: 合规复核日志允许 extract 动作
-- 原 CHECK 仅允许 approve/reject，而 /inbox/:id/extract 写入 action='extract'，导致该接口必 500。
BEGIN;

ALTER TABLE public.compliance_review_log
  DROP CONSTRAINT IF EXISTS compliance_review_log_action_check;

ALTER TABLE public.compliance_review_log
  ADD CONSTRAINT compliance_review_log_action_check
  CHECK (action IN ('approve', 'reject', 'extract'));

COMMIT;
