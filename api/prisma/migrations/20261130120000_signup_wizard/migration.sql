-- Four-step signup wizard, race-safe store slugs, and the provisioning outbox.
--
-- The reference system keeps unverified signups in auth-service and claims a
-- store slug in store-service. Both live here, but in separate tables so no
-- user or merchant exists until finalize commits. A shared slug_reservations
-- table is the single claim used by pending signups and live merchants.

CREATE TYPE "OutboxStatus" AS ENUM ('pending', 'processing', 'processed', 'failed');

ALTER TABLE "merchants" ADD COLUMN "provisioned_at" TIMESTAMPTZ(6);

CREATE TABLE "signup_attempts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "email" VARCHAR(320) NOT NULL,
    "phone" VARCHAR(16) NOT NULL,
    "country" CHAR(2) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "password_hash" VARCHAR(255) NOT NULL,
    "email_verified_at" TIMESTAMPTZ(6),
    "store_name" VARCHAR(120),
    "store_slug" VARCHAR(63),
    "category" VARCHAR(32),
    "address" VARCHAR(200),
    "currency" CHAR(3),
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "signup_attempts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "signup_attempts_email_key" ON "signup_attempts"("email");
CREATE INDEX "signup_attempts_expires_at_idx" ON "signup_attempts"("expires_at");

CREATE TABLE "slug_reservations" (
    "slug" VARCHAR(63) NOT NULL,
    "signup_id" UUID,
    "merchant_id" UUID,
    "expires_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "slug_reservations_pkey" PRIMARY KEY ("slug")
);

CREATE UNIQUE INDEX "slug_reservations_signup_id_key" ON "slug_reservations"("signup_id");
CREATE UNIQUE INDEX "slug_reservations_merchant_id_key" ON "slug_reservations"("merchant_id");
CREATE INDEX "slug_reservations_expires_at_idx" ON "slug_reservations"("expires_at");

CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "topic" VARCHAR(64) NOT NULL,
    "aggregate_id" UUID NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "available_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(6),
    "last_error" VARCHAR(500),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "outbox_events_topic_aggregate_id_key"
  ON "outbox_events"("topic", "aggregate_id");
CREATE INDEX "outbox_events_status_available_at_idx"
  ON "outbox_events"("status", "available_at");

ALTER TABLE "slug_reservations"
  ADD CONSTRAINT "slug_reservations_signup_id_fkey"
  FOREIGN KEY ("signup_id") REFERENCES "signup_attempts"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "slug_reservations"
  ADD CONSTRAINT "slug_reservations_merchant_id_fkey"
  FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Invariants Prisma cannot express
-- ---------------------------------------------------------------------------

ALTER TABLE "signup_attempts" ADD CONSTRAINT "signup_attempts_email_lowercase"
  CHECK ("email" = lower("email"));

-- E.164: a plus, a non-zero country digit, and at most 15 digits total.
ALTER TABLE "signup_attempts" ADD CONSTRAINT "signup_attempts_phone_e164"
  CHECK ("phone" ~ '^\+[1-9][0-9]{7,14}$');

ALTER TABLE "signup_attempts" ADD CONSTRAINT "signup_attempts_country_code"
  CHECK ("country" ~ '^[A-Z]{2}$');

ALTER TABLE "signup_attempts" ADD CONSTRAINT "signup_attempts_expiry"
  CHECK ("expires_at" > "created_at");

-- Store fields are all-or-nothing, and only after the email is verified. This
-- mirrors the reference wizard: step 3 cannot run before step 2 succeeds.
ALTER TABLE "signup_attempts" ADD CONSTRAINT "signup_attempts_store_shape"
  CHECK (
    (
      "store_name" IS NULL AND "store_slug" IS NULL AND "category" IS NULL
      AND "address" IS NULL AND "currency" IS NULL
    )
    OR (
      "email_verified_at" IS NOT NULL
      AND "store_name" IS NOT NULL AND "store_slug" IS NOT NULL
      AND "category" IS NOT NULL AND "address" IS NOT NULL
      AND "currency" IS NOT NULL
    )
  );

ALTER TABLE "signup_attempts" ADD CONSTRAINT "signup_attempts_slug_format"
  CHECK ("store_slug" IS NULL OR "store_slug" ~ '^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$');

ALTER TABLE "signup_attempts" ADD CONSTRAINT "signup_attempts_currency_code"
  CHECK ("currency" IS NULL OR "currency" ~ '^[A-Z]{3}$');

ALTER TABLE "slug_reservations" ADD CONSTRAINT "slug_reservations_slug_format"
  CHECK ("slug" ~ '^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$');

-- A reservation belongs to exactly one owner: a pending signup or a live store.
ALTER TABLE "slug_reservations" ADD CONSTRAINT "slug_reservations_single_owner"
  CHECK (("signup_id" IS NOT NULL) <> ("merchant_id" IS NOT NULL));

-- Live claims are permanent; only pending claims expire.
ALTER TABLE "slug_reservations" ADD CONSTRAINT "slug_reservations_live_never_expires"
  CHECK ("merchant_id" IS NULL OR "expires_at" IS NULL);

ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_attempts_non_negative"
  CHECK ("attempts" >= 0);

COMMENT ON TABLE "signup_attempts" IS
  'Temporary signup state (PII). Deleted on finalize or after the 7-day TTL.';
COMMENT ON TABLE "slug_reservations" IS
  'One claim per public store slug, held by a pending signup or a live merchant.';
COMMENT ON TABLE "outbox_events" IS
  'Transactional outbox; the worker delivers and retries store provisioning.';
