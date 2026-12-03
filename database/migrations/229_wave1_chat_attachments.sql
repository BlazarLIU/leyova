-- database/migrations/229_wave1_chat_attachments.sql
-- Wave 1：Chat 图片 / Excel 直传附件元信息（不存二进制正文；图片 data URL 由前端按需随请求发送）
BEGIN;

ALTER TABLE public.ai_messages
  ADD COLUMN IF NOT EXISTS attachments JSONB NOT NULL DEFAULT '[]'::jsonb;

COMMENT ON COLUMN public.ai_messages.attachments IS
  '附件元信息数组：[{name,mimeType,sizeBytes}]；媒体原件另存受控存储，不在此存二进制';

COMMIT;
