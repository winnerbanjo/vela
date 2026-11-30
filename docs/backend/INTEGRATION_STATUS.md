# Frontend/API integration status

Last updated: 30 November 2026 (staff, business information, and notifications added)

This is the working checklist for connecting the dashboard screens to the API.
"Connected" means the screen reads and writes through the API, not localStorage
or demo data. Demo-only marketing/agent workflows are listed separately.

## Connected now

| Screen / flow | API endpoints | Notes |
| --- | --- | --- |
| Signup, login, session | `GET /api/auth/register/options`, `POST /api/auth/register/basic`, `/register/verify-otp`, `/register/store`, `/register/finalize`, `/resend-otp`, `/login`, `/logout`, `GET /api/auth/me` | Four-step signup and dashboard login are live. Refresh runs automatically; forgot/reset password and accept-invite have no UI yet. |
| Business information | `GET/PATCH /api/merchant`, `POST /api/merchant/publish` | Grouped storefront, contact, and inbox editor for name, URL, trade, description, address, phone, email, timezone, and reply mode, plus publish state. Lives in its own sidebar page. |
| Custom domain | `POST /api/merchant/domain` | Saves the domain and resets verification. DNS verification is not implemented yet (`POST /domain/verify` returns 501). |
| Booking policy | `GET/PUT /api/availability/rules` | Minimum lead time is live; opening windows are preserved. Buffer stays per-service, and cancellation policy has no API yet. |
| Services | `GET/POST /api/services`, `PATCH /api/services/:id`, `POST /:id/archive`, `POST /:id/restore` | List, add, edit price/deposit/duration, archive and restore. Delete is not exposed in the UI. |
| Bookings | `GET /api/bookings`, `POST /api/bookings/walk-in`, `POST /api/bookings/:id/reschedule`, `POST /api/bookings/:id/cancel` | List, walk-ins, reschedule and cancel. The list loads 30 days back/forward, so a booking moved outside that window disappears until the range changes. |
| Money — invoices | `GET /api/invoices?limit=100` | Totals and invoice ledger are computed from invoices. |
| Money — payments | `GET /api/payments?limit=50` | Verified gateway payments table. |
| Inbox | `GET/POST /api/conversations`, `GET /api/conversations/:id`, `POST /:id/messages`, `POST /:id/read`, `PATCH /:id` | Threads, replies, read state, close/reopen. |
| Agent chat | Same conversation endpoints with `channel=agent` | General prompts are stored as an agent thread. Replies are deterministic and use live bookings/services/invoices/inbox data, not an LLM. |
| Portfolio lookbook | `GET/POST /api/portfolio`, `DELETE /api/portfolio/:id` | Items use public HTTPS image URLs. Direct phone/file upload is not wired because there is no file-storage service yet. |
| Staff & access | `GET/POST/PATCH/DELETE /api/staff` | The Staff page is a table with an Add staff modal. Owners can change role (staff/front desk), suspend and reactivate accounts, and revoke access; suspension ends all sessions. Invited staff get a six-digit code outside production. |
| Notifications | `GET /api/notifications`, `POST /:id/read`, `POST /read-all` | Right-side top-bar bell lists booking, payment, staff, and inbox notifications with unread counts. Booking, payment, staff, and pending-conversation events write notices in the same transaction. |

## Existing API with no dashboard surface yet

| Area | Endpoints | Needed to finish |
| --- | --- | --- |
| Availability windows | `GET/PUT /api/availability/rules`, `/availability/overrides` | Lead time is wired; opening-hours and date overrides still need an editor. |
| Quotes | `/api/quotes`, `/:id/send`, `/:id/versions`, public accept | No quotes screen. The current “Review quotation” agent workflow is still a demo. |
| Jobs | `/api/jobs`, `/:id`, `/:id/status`, `/intake/templates` | No jobs/delivery screen. |
| Invoices | `GET /api/invoices/:id`, `POST /:id/link`, `POST /:id/void`, `GET /public/invoices/:token`, `POST /public/invoices/:token/pay` | Money is read-only. There is no create or send route, so a composer needs a new API endpoint before it can be built. |
| Payments settings | `/api/payments/settings`, `/banks`, `/payout-account` | Connected Apps → payments is still demo state. |
| Payment ledger | `GET /api/payments/ledger/entries` | Money shows invoices and payments, but not the double-entry ledger. |
| Portfolio edit | `PATCH /api/portfolio/:id` | Only create/delete are exposed. |

## No backend on this branch

These screens are still demo-only and need new API modules before they can be
called production-ready:

- **Connected Apps** — the UI calls `/api/apps/*`, `/api/webhooks/test-trigger`,
  `/api/retry` and `/api/apps/save-keys`; those routes do not exist here.
- **Client deliveries/galleries** — no gallery, upload, share-link or storage
  routes. Needs object storage before uploads can work.
- **Sales profile / campaigns** — stored in localStorage; no
  `/sales-profile` route.
- **Clients directory** — no `/clients` route; the screen aggregates bookings.
- **Dashboard summary** — no `/dashboard/summary` or `/dashboard/today`.

## External keys

The root [`.env.example`](../../.env.example) is the full provider template.
The API only reads these today:

| Key | Required? | Used by |
| --- | --- | --- |
| `PAYSTACK_SECRET_KEY` | Optional in development; required for production platform money routes | Payment initialization, verification, refunds, bank lookup. Development falls back to a deterministic sandbox adapter. |
| `PAYMENT_ENCRYPTION_KEY` | Required in production | AES-256-GCM sealing of merchant Paystack keys and payout account numbers. |

Keys that are staged but not consumed by current code (do not add secrets until
the matching module lands):

- **WhatsApp / Meta** — `META_PLATFORM_APP_ID`, `META_PLATFORM_APP_SECRET`,
  `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID`,
  `WHATSAPP_PERMANENT_ACCESS_TOKEN`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN`
  for inbound/outbound messages.
- **Email (Zoho)** — `ZOHO_PLATFORM_CLIENT_ID`, `ZOHO_PLATFORM_CLIENT_SECRET`,
  `ZOHO_OAUTH_REDIRECT_URI`.
- **Instagram/TikTok** — `TIKTOK_PLATFORM_CLIENT_KEY`,
  `TIKTOK_PLATFORM_CLIENT_SECRET`, `META_PLATFORM_APP_ID/SECRET`.
- **Google Calendar / Drive** — `GOOGLE_PLATFORM_CLIENT_ID`,
  `GOOGLE_PLATFORM_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URI`.
- **Microsoft Outlook** — `MICROSOFT_PLATFORM_CLIENT_ID`,
  `MICROSOFT_PLATFORM_CLIENT_SECRET`, `MICROSOFT_OAUTH_REDIRECT_URI`.
- **Flutterwave / Stripe** — the provider-specific key pairs in the root
  template.
- **File storage** — no S3/R2 keys are read yet; portfolio uploads will need
  an object-storage provider and a presigned-upload route.

## Suggested order to finish

1. ~~Staff page and notifications (existing API).~~ Done.
2. Quote composer and send/accept flow (existing API).
3. Invoice link/void actions (existing API), then a new create/send route for the composer.
4. Connected Apps integrations module and encrypted credentials.
5. Image storage + gallery/client-delivery module.
6. Real channel ingestion (WhatsApp first) and drafting.
