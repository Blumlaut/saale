-- AlterTable
ALTER TABLE "EmailAccount" ADD COLUMN IF NOT EXISTS "folderUidValidity" JSONB;
