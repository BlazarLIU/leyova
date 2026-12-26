-- 251_decision_review_stage_schedule.sql
-- 决策复核由单一 measure_after 扩展为 D7/D14/D30 三个检查点：
--   review_stage 记录复核所属阶段，同一决策案同一阶段只保留一条（重复录入走 upsert）。

BEGIN;

ALTER TABLE public.decision_reviews
  ADD COLUMN IF NOT EXISTS review_stage varchar(8);

ALTER TABLE public.decision_reviews
  DROP CONSTRAINT IF EXISTS decision_reviews_review_stage_check;

ALTER TABLE public.decision_reviews
  ADD CONSTRAINT decision_reviews_review_stage_check
  CHECK (review_stage IS NULL OR review_stage IN ('D7', 'D14', 'D30'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_decision_reviews_case_stage
  ON public.decision_reviews (case_id, review_stage)
  WHERE review_stage IS NOT NULL;

COMMIT;