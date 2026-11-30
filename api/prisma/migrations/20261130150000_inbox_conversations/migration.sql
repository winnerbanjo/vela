-- Live inbox threads and messages.

-- The messaging enums may already exist in databases provisioned from the
-- (uncommitted) WhatsApp branch; create them only when missing.
DO $$ BEGIN
  CREATE TYPE "ConversationChannel" AS ENUM ('whatsapp', 'email', 'instagram', 'tiktok', 'agent');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "ConversationStatus" AS ENUM ('open', 'pending', 'closed');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "MessageDirection" AS ENUM ('inbound', 'outbound');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "MessageAuthor" AS ENUM ('customer', 'merchant', 'agent');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "MessageStatus" AS ENUM ('received', 'queued', 'sent', 'delivered', 'failed');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE "conversations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "merchant_id" UUID NOT NULL,
    "channel" "ConversationChannel" NOT NULL,
    "contact_name" VARCHAR(120) NOT NULL,
    "contact_handle" VARCHAR(120),
    "contact_phone" VARCHAR(32),
    "contact_email" VARCHAR(320),
    "subject" VARCHAR(200),
    "status" "ConversationStatus" NOT NULL DEFAULT 'open',
    "unread_count" INTEGER NOT NULL DEFAULT 0,
    "last_message_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "conversations" ADD CONSTRAINT "conversations_unread_count_check"
    CHECK ("unread_count" >= 0);

CREATE INDEX "conversations_merchant_id_last_message_at_idx"
    ON "conversations" ("merchant_id", "last_message_at" DESC);
CREATE INDEX "conversations_merchant_id_status_idx"
    ON "conversations" ("merchant_id", "status");

ALTER TABLE "conversations" ADD CONSTRAINT "conversations_merchant_id_fkey"
    FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "messages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "merchant_id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "direction" "MessageDirection" NOT NULL,
    "author" "MessageAuthor" NOT NULL,
    "body" VARCHAR(4000) NOT NULL,
    "status" "MessageStatus" NOT NULL DEFAULT 'received',
    "provider_id" VARCHAR(200),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "messages_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "messages_merchant_id_provider_id_key"
    ON "messages" ("merchant_id", "provider_id");
CREATE INDEX "messages_merchant_id_conversation_id_created_at_idx"
    ON "messages" ("merchant_id", "conversation_id", "created_at");

ALTER TABLE "messages" ADD CONSTRAINT "messages_merchant_id_fkey"
    FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_fkey"
    FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
