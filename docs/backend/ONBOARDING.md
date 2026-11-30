# Signup and onboarding

Vela uses one Postgres database and one deployable API. The reference wizard is
written for `auth-service` + `store-service` + RabbitMQ; this document maps each
piece to its monolith equivalent so the behaviour stays the same without a
broker or a second service.

## Service → module map

| Reference | Vela monolith | Notes |
| --- | --- | --- |
| `TempUser` in auth-service | `signup_attempts` table (`modules/identity/signup.ts`) | Same database, separate table. Deleted on finalize or after the 7-day TTL. |
| auth-side `NewStore` | `merchants` row created in the finalize transaction | There is no second store database to reconcile. |
| `store-service` slug claim | `slug_reservations` table | One row per slug, owned by either a pending signup or a live merchant. Races lose on the primary key. |
| `StoreProvisioning` outbox | `outbox_events` table | Written in the same transaction as the store. |
| RabbitMQ `StoreCreated` | `store.created` outbox topic | Polled by the worker every 30 seconds. |
| store-service consumer | `modules/onboarding/outbox.ts` | Seeds the default Size Chart tool idempotently. |
| `StoreCreatedWithId` | collapsed into the same handler | The store id already exists at commit, so there is no id to return from another service. |
| 24-hour staff roles token | none | `platform/auth.ts` reads role and store status from Postgres on every request; revocation is immediate. |

## The four steps

All routes are under `/api/auth`.

### 1. `POST /register/basic`

Body: `{ name, email, phone, country, password }`.

- Email is normalised and validated; an existing owner or any live user with the
  address is a `409`.
- `country` is a supported ISO code; `phone` must normalise to E.164 under that
  country's dialling code (`shared/phone.ts`). Local spellings such as
  `0801 234 5678` are accepted for `NG` and stored as `+2348012345678`.
- The attempt is upserted with an argon2id password hash. Repeating this step
  before verification returns `200` and invalidates the previous code.
- A 6-digit code is issued: 10-minute expiry, 5 attempts, **5 requests per email
  per 10 minutes** (`modules/identity/otp.ts`).
- Response: `{ email, step: "verify_otp", expiresAt }`. Development/test also
  returns `devCode`; production never does.
- No `users`, `merchants`, or `sessions` row is written.

### 2. `POST /register/verify-otp`

Body: `{ email, code }`. Consumes the code and sets `email_verified_at`. It is
idempotent after success and returns `{ verified: true, step: "store" }`. It does
**not** issue a session.

### 3. `POST /register/store`

Body: `{ email, name, slug?, category, address, currency }`.

- Requires a verified, unexpired attempt.
- Slug is derived from the name when omitted, must match the public pattern
  (3–63 lowercase characters), and must not be reserved (`shared/slug.ts`).
- The claim is written to `slug_reservations` in a transaction with the attempt
  update. Reserved words, a live merchant with the slug, or another pending
  claim all return `409`.
- The row stores store name, slug, category, address, and currency together;
  the database CHECK rejects partial store state or store state before
  verification.

### 4. `POST /register/finalize`

Body: `{ email }`. This is the equivalent of the reference's Mongo transaction:

1. Confirm the slug claim still belongs to this attempt.
2. Create the `owner` user (`active`, email verified).
3. Create the merchant with `status = active` (approved immediately).
4. Move `slug_reservations.merchant_id` to the new merchant and clear the
   expiry.
5. Insert the `store.created` outbox row.
6. Write `merchant.registered` to the audit log.
7. Delete the temp row and its signup OTPs.
8. Create the session, set the httpOnly cookie, and return `201`.

Publishing the public storefront remains an explicit `/api/merchant/publish`
step; the store is approved but an empty page is not made public.

## Sign in

`POST /api/auth/login` (`modules/identity/routes.ts`):

1. Count recent failed attempts first (5 per 15 minutes per email); always run a
   real argon2 verification, including for unknown emails and temp signups.
2. If no user exists but a live `signup_attempt` does **and the password
   matches it**, return `409 SIGNUP_INCOMPLETE` with
   `{ email, step: "verify_otp" | "store" | "finalize" }`. A wrong password is
   indistinguishable from an unknown account (`401`).
3. Reject a non-active user, or an active user whose merchant is not `active`.
4. Issue a 3-hour access JWT and a 10-day opaque refresh session persisted as a
   SHA-256 digest. The session cookie is `HttpOnly`, `SameSite=Lax`, and
   `__Host-` prefixed in production.

`POST /refresh` rotates the session; replaying a rotated token revokes every
live token in the family. `POST /logout` revokes the current session and clears
the cookie. `POST /forgot-password` + `/reset-password` use a 10-minute OTP and
revoke all sessions after the change.

## Provisioning worker

`apps/worker/main.ts` starts the dispatcher. Behaviour:

- Poll interval: 30 seconds.
- Claims rows with a conditional `UPDATE`, so two workers cannot run one event.
- Retries with exponential backoff (30 s, 1 min, 2 min, … up to 1 h), up to 10
  attempts, then marks the row `failed`.
- Recovers rows left in `processing` by a dead worker after a 5-minute lease.
- `store.created` provisioning is idempotent: the Size Chart template is looked
  up by `(merchant_id, title)` before insert, and `provisioned_at` is stamped
  once.

The API does not need the worker to accept a signup, but the tool is only seeded
once the worker runs. In local development run `npm run dev:worker` alongside
`npm run dev`.

## Configuration and tests

- Added tables: `signup_attempts`, `slug_reservations`, `outbox_events`; added
  column `merchants.provisioned_at`.
- Unit: `test/unit/phone.test.ts`, `test/unit/signup.test.ts`.
- Integration: `test/integration/auth.test.ts` covers each step, the slug race,
  reserved words, the 5-per-10-minute limit, `SIGNUP_INCOMPLETE`, the 3 h / 10 d
  token lifetimes, and idempotent outbox provisioning.
- Test helpers accept every step separately (`startSignup`, `verifySignup`,
  `reserveStore`, `finalizeSignup`) so a test can stop at the step it asserts.
