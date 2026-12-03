-- 240: 修正账号类型约束 —— 仅禁止 brand_viewer，不限制 internal 等其他合法类型
BEGIN;

ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_user_type_check;
ALTER TABLE public.users
  ADD CONSTRAINT users_user_type_check CHECK (user_type <> 'brand_viewer');

COMMIT;
