-- Thread metadata for a message: who else it went to, and the ids a reply has
-- to carry so the recipient's client files it in the same thread. All three are
-- filled when the body is fetched, and `cc` also from the envelope on a sync.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'EmailMessage' AND column_name = 'cc') THEN
    ALTER TABLE "EmailMessage" ADD COLUMN "cc" TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'EmailMessage' AND column_name = 'messageId') THEN
    ALTER TABLE "EmailMessage" ADD COLUMN "messageId" TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'EmailMessage' AND column_name = 'references') THEN
    ALTER TABLE "EmailMessage" ADD COLUMN "references" TEXT;
  END IF;
END $$;
