# Crystal Beauty Center — website

Static, no-build site for [crystalbeautycenter.com](https://crystalbeautycenter.com/). The only npm dependencies are the pure-JavaScript PDF libraries used by the Thawani webhook function to build invoice attachments; the static pages still need no build step.

## Preview locally

```bash
python -m http.server 4173
```

Open `http://127.0.0.1:4173/`.

## Deployment

- The site is served by Vercel with the custom domain `crystalbeautycenter.com`. When the Vercel project is linked to the GitHub repository, every push to `main` creates a production deployment; no CLI step is required.
- DNS lives at Cloudflare in front of Vercel. If a change appears stale, purge the Cloudflare cache for the affected URLs (HTML and the changed assets) rather than editing DNS records.
- `vercel.json` sets cache policy: HTML is left to Vercel, `assets/css` and `assets/js` use `max-age=0, must-revalidate` so unversioned filenames cannot go stale, and images keep a 30-day cache.
- A Content-Security-Policy allows self-hosted files plus Google Fonts (including the Arabic families Noto Kufi Arabic and Noto Sans Arabic) and the inline JSON-LD block. The Arabic homepage copies the JSON-LD block from `index.html` byte-for-byte, so one hash covers both. **If the JSON-LD in `index.html` changes, update `ar.html` identically and recompute the hash** in `vercel.json`:

  ```bash
  python - <<'PY'
  import re, hashlib, base64, pathlib
  html = pathlib.Path("index.html").read_text(encoding="utf-8")
  body = re.search(r'<script type="application/ld\+json">(.*?)</script>', html, re.S).group(1)
  print("sha256-" + base64.b64encode(hashlib.sha256(body.encode()).digest()).decode())
  PY
  ```

- Before pushing, check the page at 1440, 768, 390 and 320 px wide: keyboard tab order, the mobile menu (Tab containment, Escape, focus return), deep links such as `/#facials`, and a clean browser console.
- The `/deposit` page creates a Thawani Pay checkout session through `api/create-deposit.js` and stores a pending booking in Upstash Redis before payment. It requires `THAWANI_SECRET_KEY`, `THAWANI_PUBLIC_KEY`, `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in the Vercel project (Production); without Redis, the API returns `503` before creating a payment session. The automatic email notifications also require `THAWANI_WEBHOOK_SECRET`, `RESEND_API_KEY`, `BOOKING_FROM_EMAIL` and `BOOKING_NOTIFY_EMAIL`. WhatsApp is email-only by default; `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN` and optionally `WHATSAPP_SALON_NUMBER` are only used when `WHATSAPP_NOTIFICATIONS_ENABLED=true` is also set. Optional overrides `THAWANI_API_BASE`, `THAWANI_CHECKOUT_BASE`, `SITE_URL`, `RESEND_API_BASE` and `WHATSAPP_API_BASE` default to production URLs and are intended for local tests only. Never commit real keys. See **Deposit notifications and payments** below.
- Run the local checks with `node --test "tests/*.test.mjs"` after `npm install` (the invoice tests import `pdf-lib`): the API, webhook and notification tests use local mock Thawani, Upstash REST, Resend and WhatsApp Cloud API servers, so they never call live payments, email or WhatsApp. The browser tests are skipped when Playwright is not installed. Set `PLAYWRIGHT_PATH` (and `PLAYWRIGHT_CHROMIUM_EXECUTABLE` if needed) to point at a local Playwright install.

## Deposit notifications and payments

### Flow

Both API handlers are standalone Vercel web-standard Functions (`export default { fetch(request) }`): they receive a standard `Request` and return a `Response`. `package.json` sets `"type": "module"` so the `.js` files under `api/` run as native ESM locally and on Vercel. Request bodies are read with `request.text()` (raw bytes for webhook signature verification) rather than the Node.js `IncomingMessage` stream, because Vercel helper middleware may consume that stream before a Node-style handler sees it.

1. `/deposit` (`deposit.html`) and `/ar/deposit` (`ar/deposit.html`) collect the customer's full name, WhatsApp phone, email and explicit consent to receive payment and booking updates by email. There are no branch, service, date, time or price inputs. The copy states clearly that receiving the OMR 10 deposit does not confirm an appointment, that the final appointment still requires Crystal Beauty Center confirmation, and that the PDF invoice/receipt and booking updates are sent by email only after verified payment. The phone hint only says Crystal Beauty Center may contact the customer on WhatsApp about the booking, and the WhatsApp help/confirmation link (`+968 9667 8580`) remains available. Both pages stay `noindex` and unlinked.
2. `api/create-deposit.js` accepts validated JSON (`fullName`, `phone`, `email`, `consent`, optional `language` `en`/`ar`), accepts only Omani WhatsApp numbers (local 8-digit, `+968XXXXXXXX`, `968XXXXXXXX` or `00968XXXXXXXX`) and normalises them to E.164 (`+968XXXXXXXX`), creates a unique `mahva-deposit-*` booking reference, persists a pending booking record in Upstash Redis, passes customer name/phone/email/reference/language/consent in Thawani `metadata`, and creates a Thawani session with the fixed server-side amount of 10000 baisa (OMR 10). Non-Oman international numbers are rejected. Client-supplied prices, products, branches, services, dates or times are ignored. Missing Redis configuration returns `503` before payment; invalid input returns `400`; Thawani failures return the existing generic `502`.
3. Thawani calls `POST https://crystalbeautycenter.com/api/thawani/webhook` (set this URL in the Thawani merchant portal and use the same secret in `THAWANI_WEBHOOK_SECRET`). Subscribed paid events include `checkout.completed`.
4. `api/thawani/webhook.js` verifies the official Thawani signature on the exact raw request bytes before parsing JSON: `thawani-signature` is the hex HMAC-SHA256 of `<raw body>-<thawani-timestamp>` keyed with the webhook secret, compared timing-safely. It never trusts the redirect query or webhook payload as payment proof: it re-fetches `GET /checkout/session/{session_id}` with `THAWANI_SECRET_KEY` and requires `payment_status === "paid"`, `currency === "OMR"`, `total_amount === 10000`, `client_reference_id` matching the stored booking reference, and matching session IDs. Only then does it mark the booking paid and send notifications. It returns 2xx only after processing; invalid signatures are rejected with no side effects. If a valid signed event has a `session_id` that is not linked to a Crystal booking (for example, other sites' mushtariyat orders arriving on a shared Thawani merchant webhook), it logs the ignored unknown session and returns `200 {"received":true,"ignored":true}` without re-fetching the session, creating a booking, or sending notifications, so Thawani stops retrying non-Crystal events.
5. Notifications are sent once per channel. Each booking record stores per-channel flags (`emailSalon`, `emailCustomer`, `whatsappSalon`, `whatsappCustomer`) as `pending`, `sent`, `failed` or `skipped`. A Thawani retry skips channels already marked `sent` or `skipped` and retries failed channels; if any channel fails, the webhook returns a non-2xx so Thawani can retry. A short Redis lock avoids concurrent duplicate processing. Missing email configuration marks the email channels failed without claiming success. WhatsApp is disabled by default: both `whatsappSalon` and `whatsappCustomer` are marked `skipped` with reason `whatsapp_disabled` and no Meta API request is made unless `WHATSAPP_NOTIFICATIONS_ENABLED` is explicitly set to `true`/`1`/`yes`. When re-enabled, `whatsappSalon` is still optional and is marked `skipped` (`salon_whatsapp_skipped`) if `WHATSAPP_SALON_NUMBER` is unset, invalid, or normalises to the sender number `96871500881`.
6. For each verified paid booking, `api/_lib/invoice.js` generates a one-page A4 PDF invoice (pure-JS `pdf-lib`, with the existing Crystal logo PNG and embedded Tajawal font assets for non-Latin customer names) and attaches it to both Resend emails as `Crystal-Beauty-Center-Deposit-Invoice-<booking-reference>.pdf`. The invoice shows the Thawani invoice number when present (otherwise the booking reference), payment date in Asia/Muscat time, Bill To details, one OMR 10.000 advance booking deposit line, PAID / Thawani Pay status, booking reference, the appointment-not-confirmed notice, and verified branch contact details; it contains no session token or secrets. PDF generation never runs for pending/unpaid bookings. If generation fails, the email channel is marked `failed` with a safe error code (`invoice_not_paid`, `invoice_invalid_booking`, `invoice_assets_unavailable` or `invoice_generation_failed`) and Resend is not called, so Thawani retries the email later with the PDF still available.
7. Emails (Resend) send one English operational notification with the PDF invoice attached to the salon (`BOOKING_NOTIFY_EMAIL`) and one payment/booking update with the same PDF attached to the customer in English or Arabic based on `language`. Each uses `Idempotency-Key` `deposit-email-salon/<reference>` or `deposit-email-customer/<reference>`. The salon alert states OMR 10 deposit received, appointment NOT confirmed until Crystal Beauty Center confirms it, and that the attached PDF is the payment receipt. Customer notifications state OMR 10 deposit received, mention the attached invoice, and say Crystal Beauty Center will contact the customer on WhatsApp to confirm their final appointment; they stay neutral and do not claim the appointment is confirmed. Email failures never stop other channels; every channel is attempted in order, with results persisted after each attempt. Logs contain only safe error codes/statuses, never secrets or message bodies.

### Required environment variables

Set these in Vercel Production (never commit real values or `.env` files):

| Variable | Purpose |
| --- | --- |
| `THAWANI_SECRET_KEY` | Thawani API secret key (session create + session re-fetch) |
| `THAWANI_PUBLIC_KEY` | Thawani publishable key for checkout URL |
| `THAWANI_WEBHOOK_SECRET` | Webhook secret from the Thawani merchant portal |
| `UPSTASH_REDIS_REST_URL` | Upstash Redis REST endpoint (HTTPS) |
| `UPSTASH_REDIS_REST_TOKEN` | Upstash Redis REST token |
| `RESEND_API_KEY` | Resend email API key |
| `BOOKING_FROM_EMAIL` | Verified Resend sender, e.g. `Bookings <bookings@crystalbeautycenter.com>` |
| `BOOKING_NOTIFY_EMAIL` | Salon inbox receiving operational booking notifications and the PDF invoice |
| `WHATSAPP_NOTIFICATIONS_ENABLED` | Optional; default **off** (email-only). Set to `true` (or `1`/`yes`) to allow WhatsApp Cloud API sends. Any other value or an unset value marks both WhatsApp channels `skipped` without calling Meta. |
| `WHATSAPP_PHONE_NUMBER_ID` | Optional while WhatsApp is disabled; WhatsApp Cloud API sender phone number ID |
| `WHATSAPP_ACCESS_TOKEN` | Optional while WhatsApp is disabled; Meta WhatsApp Cloud API access token |
| `WHATSAPP_API_VERSION` | Optional; defaults to currently valid `v27.0` |
| `WHATSAPP_SALON_NUMBER` | Optional; only used when `WHATSAPP_NOTIFICATIONS_ENABLED` is on. A distinct staff/salon recipient number in E.164 (leading `+`/spaces accepted and normalised). If unset, invalid, or equal to the Cloud API sender `96871500881`, the salon WhatsApp channel is skipped and the email salon alert is used instead. No default is applied. |

Optional test-only base overrides: `THAWANI_API_BASE`, `THAWANI_CHECKOUT_BASE`, `SITE_URL`, `RESEND_API_BASE`, `WHATSAPP_API_BASE`.

### Upstash Redis setup

1. Create a Redis database in Upstash (REST API enabled, TLS on). A dedicated database for bookings is recommended.
2. Copy the REST URL and REST token into `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`.
3. Keys written by the helper are `deposit:booking:<reference>` (JSON, 30-day TTL), `deposit:session:<session_id>` (reference, 30-day TTL) and `deposit:lock:<reference>` (120-second processing lock). Values are JSON; no card data is stored.
4. If Redis is not configured, `create-deposit` returns a clean `503` before creating a Thawani session and the webhook returns `503`.

### Resend email setup

1. Create a Resend API key and store it in `RESEND_API_KEY`.
2. Verify the sending domain in Resend DNS (SPF and DKIM records, plus DMARC as recommended by Resend) in Cloudflare before sending. `BOOKING_FROM_EMAIL` must use a verified domain; mail will be rejected or spam-filtered until domain verification shows verified in Resend.
3. Set `BOOKING_NOTIFY_EMAIL` to the salon inbox that should receive operational deposit notifications.
4. Resend's `Idempotency-Key` header is sent per booking/channel (`deposit-email-salon/<reference>`, `deposit-email-customer/<reference>`). Keys help deduplicate retries; keys are kept for 24 hours.
5. Both emails include the generated PDF invoice as a base64 attachment (`attachments` field). The PDF uses the repository's `assets/images/logo.png` and `assets/fonts/Tajawal-*.ttf` assets at runtime; Vercel's file tracing includes them in `api/thawani/webhook.func`.

### WhatsApp Cloud API setup and templates

> **Current behavior:** WhatsApp notifications are disabled by default and the live flow is email-only. Keep the Meta implementation dormant until you explicitly set `WHATSAPP_NOTIFICATIONS_ENABLED=true` in Vercel Production. When disabled, both WhatsApp channels are stored as `skipped` (`whatsapp_disabled`) and Meta is never called, even if the existing WhatsApp env vars remain set.

1. Create/configure a Meta app with WhatsApp Business Cloud API, register a sender phone number, and set `WHATSAPP_PHONE_NUMBER_ID` and a long-lived `WHATSAPP_ACCESS_TOKEN`. `WHATSAPP_API_VERSION` defaults to `v27.0`; override it when Meta changes versions and the old version is retired.
2. Create and get these message templates approved before enabling production traffic (Utility category recommended because they are operational booking updates):

   - **`deposit_customer`** — languages `en_US` and `ar`:
     - `{{1}}`: customer full name
     - `{{2}}`: booking reference (`mahva-deposit-…`)
     - Sample `en_US` body: `Hello {{1}}, we received your OMR 10 booking deposit (reference {{2}}). Crystal Beauty Center will contact you on WhatsApp to confirm your final appointment. Payment and booking updates are sent by email.`
     - Sample `ar` body: `مرحباً {{1}}، استلمنا عربون الحجز البالغ 10 ريال عماني (المرجع {{2}}). ستتواصل معك كريستال بيوتي سنتر عبر واتساب لتأكيد موعدك النهائي. تُرسل تحديثات الدفع والحجز عبر البريد الإلكتروني.`
   - **`deposit_salon`** — optional; only needed if a distinct staff WhatsApp recipient number is configured later. With only `+968 7150 0881` available, do not create this template; the salon alert is sent by email to `BOOKING_NOTIFY_EMAIL`. Language `en_US`:
     - `{{1}}`: customer full name
     - `{{2}}`: customer WhatsApp phone in E.164 (e.g. `+96871500881`)
     - `{{3}}`: customer email
     - `{{4}}`: booking reference
     - `{{5}}`: customer language code (`en` or `ar`)
     - Sample body: `New OMR 10 booking deposit received. Customer: {{1}}, WhatsApp: {{2}}, Email: {{3}}, Reference: {{4}}, Language: {{5}}. Appointment NOT confirmed until Crystal Beauty Center confirms it. This is not a receipt.`

3. **Sender and salon number must differ.** WhatsApp Cloud API rejects sending from a number to itself (error `131021`). The existing `+968 7150 0881` (`96871500881`) is the Cloud API sender and is onboarded for WhatsApp Business app coexistence. Do **not** set `WHATSAPP_SALON_NUMBER` to `96871500881` or `+968 7150 0881`: when it is unset, invalid, or equal to the sender number, the code skips the salon WhatsApp channel cleanly and relies on the email salon alert (`BOOKING_NOTIFY_EMAIL`). If a second, distinct staff WhatsApp number is available later, set `WHATSAPP_SALON_NUMBER` to it and create/approve `deposit_salon` (`en_US`). E.164 with or without `+` is accepted.
4. Customers must opt in to receive WhatsApp messages; the deposit form collects explicit consent (stored on the booking record). Keep evidence of opt-in and only message customers who consented. WhatsApp messaging limits, template approval and 24-hour session rules apply.
5. `+968 9667 8580` (`https://wa.me/96896678580`) remains in the app on both deposit pages for manual help and appointment confirmation.

### Production rollout steps

1. Merge/deploy the site to Vercel Production through the existing GitHub → Vercel flow (do not deploy or alter DNS from a local feature branch).
2. Create the Upstash Redis database and add `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` to Vercel Production.
3. Add/verify the Resend sending domain DNS records in Cloudflare, then set `RESEND_API_KEY`, `BOOKING_FROM_EMAIL` and `BOOKING_NOTIFY_EMAIL`.
4. Optional: to enable WhatsApp later, create and get approval for `deposit_customer` (`en_US`, `ar`); set `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN` and `WHATSAPP_NOTIFICATIONS_ENABLED=true`. Leave `WHATSAPP_SALON_NUMBER` unset and rely on the email salon alert unless a second, distinct staff WhatsApp recipient number is available (only then create `deposit_salon` and configure that number). For now (email-only) leave `WHATSAPP_NOTIFICATIONS_ENABLED` unset.
5. In the Thawani merchant portal set the webhook URL to `https://crystalbeautycenter.com/api/thawani/webhook`, generate/enter the webhook secret, set `THAWANI_WEBHOOK_SECRET` in Vercel Production, and subscribe to `checkout.completed` (paid) events.
6. Deploy the updated Production environment, then run an end-to-end smoke test with Thawani UAT or a small live deposit: verify Redis contains `deposit:booking:<reference>`, the webhook verifies the session and marks it paid, both salon and customer emails arrive with the branded PDF invoice attached, `whatsappSalon` and `whatsappCustomer` are marked `skipped` (`whatsapp_disabled`) with no Meta calls while the flag is off, duplicate webhook deliveries do not resend sent notifications, and a failed email channel retries with the PDF still attached without resending successful channels. Check Function logs for safe status codes only, never secrets.
7. Never commit `.env*` or real keys. Rotate any key that was exposed. Runtime PDF generation uses the pure-JavaScript `pdf-lib` and `@pdf-lib/fontkit` dependencies in `package.json`; the static pages and other functions remain dependency-free at runtime.

 ## Maintenance notes

- `wwwverify*.json` files are local domain-verification scratch output (they contain signed URLs). They are ignored by Git and by Vercel; keep them outside the project.
- No build step, npm dependencies or framework are used. Edit the HTML, CSS and JS directly. `package.json` exists only to set `"type": "module"` for the ESM Vercel Functions in `api/` and the Node tests.
- Bilingual setup: English pages are `/` (`index.html`) and `/deposit` (`deposit.html`); Arabic pages are `/ar` (`ar.html`) and `/ar/deposit` (`ar/deposit.html`). The top-level `ar.html` file plus Vercel `cleanUrls: true` is what makes `/ar` resolve; do not move it into a folder without re-checking the route. Each page links to its counterpart with a header language switch (`English` / `العربية`) and `hreflang` alternates (`en`, `ar`, `x-default`). `sitemap.xml` lists `/` and `/ar` only — the `noindex` deposit pages are deliberately excluded.
- Arabic pages set `<html lang="ar" dir="rtl">`, load `assets/css/rtl.css` after `styles.css` (and `deposit.css` on the deposit page), and use Noto Kufi Arabic for headings and Noto Sans Arabic for body text. `assets/js/site.js` and `assets/js/deposit.js` detect `document.documentElement.lang` to localize status messages, menu labels, tab announcements and RTL arrow-key behaviour. All Arabic copy uses Modern Standard Arabic and “كريستال بيوتي سنتر” / “ماهفا”; the logo artwork keeps the English brand name.
- `404.html` carries both the English 404 message and an Arabic section with a link to `/ar`.

## Content notes

- Service names come from the supplied `Crystal price list.pdf`. The menu lists service names and category headings only: PDF variant/duration qualifiers (lengths, hands/feet, timings) and the pigmentation touch-up note are deliberately omitted. No prices appear anywhere.
- Branch details were integrated from verified research: Al Khuwair, Building 317, Al Maha Street, Al Khuwair 33 (`+968 2448 3637`) and Al Mouj, The Walk, 1st floor (`+968 2454 3343`). Both branches show daily 09:00–21:00 hours, in the cards and in the JSON-LD `openingHoursSpecification`.
- Bookings route to Instagram and the two verified branch phone numbers.
- `deposit.html` (`/deposit`) and `ar/deposit.html` (`/ar/deposit`) are separate, `noindex` pages for Mahva's clients only. They are not linked from the public homepage or sitemap and collect only full name, WhatsApp phone, email and explicit consent for payment/booking updates by email — no amount, branch, service, date or time input. The deposit is fixed at OMR 10 (10000 baisa) on the server and each submission creates a fresh Thawani session plus a pending Redis booking. Crystal Beauty Center verifies the payment — not Mahva. The pages state that the PDF invoice/receipt and booking updates are sent by email; the branded PDF invoice is attached to the emails after verified payment. Automatic WhatsApp sends remain opt-in behind `WHATSAPP_NOTIFICATIONS_ENABLED` (off by default), while `+968 9667 8580` (`https://wa.me/96896678580`) stays linked in the help CTA for manual help/confirmation. Both pages state that receiving the deposit does not confirm an appointment until Crystal Beauty Center confirms it. The return URL query only controls a neutral notice and is never treated as payment proof. The Arabic page calls `/api/create-deposit?lang=ar`; the server accepts only `lang=ar` or `lang=en` (default `en`) and maps it to the fixed local return paths `/ar/deposit?payment=success|cancelled` or `/deposit?payment=success|cancelled`, with no client-supplied redirect target.
- Photos and logo are copied and optimised from the supplied `CRYSTAL-WEBSITE` folder. The source folder is untouched.

## Structure

```
index.html            ar.html
deposit.html          ar/deposit.html
404.html              api/create-deposit.js
api/thawani/webhook.js
api/_lib/http.js      api/_lib/redis.js
api/_lib/validation.js api/_lib/notifications.js api/_lib/invoice.js
package.json          ("type": "module", pdf-lib + @pdf-lib/fontkit for invoice PDFs)
package-lock.json
assets/css/styles.css
assets/css/rtl.css
assets/css/deposit.css
assets/js/site.js
assets/js/deposit.js
assets/images/        (optimised JPG/PNG + favicons; logo.png embedded in invoices)
assets/fonts/         (Tajawal Regular/Bold + OFL.txt for non-Latin invoice names)
tests/                (local checks only; excluded from deploys)
robots.txt            sitemap.xml            site.webmanifest
vercel.json
```
