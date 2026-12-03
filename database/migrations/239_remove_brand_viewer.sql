-- 239: 品牌方业务彻底下线
-- 1) 账号类型收敛为 agency_staff，数据库层阻止再创建 brand_viewer
-- 2) 删除品牌方角色/模块/工作台残留与品牌授权表
BEGIN;

UPDATE public.users SET user_type = 'agency_staff' WHERE user_type IS DISTINCT FROM 'agency_staff';

ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_user_type_check;
ALTER TABLE public.users
  ADD CONSTRAINT users_user_type_check CHECK (user_type <> 'brand_viewer');

DO $$
BEGIN
  IF to_regclass('public.role_modules') IS NOT NULL THEN
    DELETE FROM public.role_modules WHERE role_code = 'brand_viewer';
  END IF;
  IF to_regclass('public.role_workbench') IS NOT NULL THEN
    DELETE FROM public.role_workbench WHERE role_code = 'brand_viewer';
  END IF;
  IF to_regclass('public.role_workbench_items') IS NOT NULL THEN
    DELETE FROM public.role_workbench_items WHERE role_code = 'brand_viewer';
  END IF;
  IF to_regclass('public.roles') IS NOT NULL THEN
    DELETE FROM public.roles WHERE code = 'brand_viewer';
  END IF;
END $$;

DROP TABLE IF EXISTS public.brand_viewer_permissions;

COMMIT;
