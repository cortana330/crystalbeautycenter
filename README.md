# Crystal Beauty Center — website

Static, dependency-free site for [crystalbeautycenter.com](https://crystalbeautycenter.com/). No build step is required.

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
- The `/deposit` page creates a Thawani Pay checkout session through `api/create-deposit.js`. It requires `THAWANI_SECRET_KEY` and `THAWANI_PUBLIC_KEY` in the Vercel project (Production). Optional overrides `THAWANI_API_BASE`, `THAWANI_CHECKOUT_BASE` and `SITE_URL` default to the production Thawani and site URLs and are intended for local tests only. Never commit real keys.
- Run the local checks with `node --test "tests/*.test.mjs"`: the API tests use a local mock Thawani server; the browser tests are skipped when Playwright is not installed and never call the real Thawani API. Set `PLAYWRIGHT_PATH` (and `PLAYWRIGHT_CHROMIUM_EXECUTABLE` if needed) to point at a local Playwright install.

 ## Maintenance notes

- `wwwverify*.json` files are local domain-verification scratch output (they contain signed URLs). They are ignored by Git and by Vercel; keep them outside the project.
- No build step, package manager or framework is used. Edit the HTML, CSS and JS directly.
- Bilingual setup: English pages are `/` (`index.html`) and `/deposit` (`deposit.html`); Arabic pages are `/ar` (`ar.html`) and `/ar/deposit` (`ar/deposit.html`). The top-level `ar.html` file plus Vercel `cleanUrls: true` is what makes `/ar` resolve; do not move it into a folder without re-checking the route. Each page links to its counterpart with a header language switch (`English` / `العربية`) and `hreflang` alternates (`en`, `ar`, `x-default`). `sitemap.xml` lists `/` and `/ar` only — the `noindex` deposit pages are deliberately excluded.
- Arabic pages set `<html lang="ar" dir="rtl">`, load `assets/css/rtl.css` after `styles.css` (and `deposit.css` on the deposit page), and use Noto Kufi Arabic for headings and Noto Sans Arabic for body text. `assets/js/site.js` and `assets/js/deposit.js` detect `document.documentElement.lang` to localize status messages, menu labels, tab announcements and RTL arrow-key behaviour. All Arabic copy uses Modern Standard Arabic and “كريستال بيوتي سنتر” / “ماهفا”; the logo artwork keeps the English brand name.
- `404.html` carries both the English 404 message and an Arabic section with a link to `/ar`.

## Content notes

- Service names come from the supplied `Crystal price list.pdf`. The menu lists service names and category headings only: PDF variant/duration qualifiers (lengths, hands/feet, timings) and the pigmentation touch-up note are deliberately omitted. No prices appear anywhere.
- Branch details were integrated from verified research: Al Khuwair, Building 317, Al Maha Street, Al Khuwair 33 (`+968 2448 3637`) and Al Mouj, The Walk, 1st floor (`+968 2454 3343`). Both branches show daily 09:00–21:00 hours, in the cards and in the JSON-LD `openingHoursSpecification`.
- Bookings route to Instagram and the two verified branch phone numbers.
- `deposit.html` (`/deposit`) and `ar/deposit.html` (`/ar/deposit`) are separate, `noindex` pages for Mahva's clients only. They are not linked from the public homepage or sitemap and take no amount, branch, service, date or time input: the deposit is fixed at OMR 10 and each click creates a fresh Thawani session. Crystal Beauty Center verifies the payment — not Mahva. Clients send their receipt to Crystal Beauty Center on WhatsApp at `+968 7150 0881` (`https://wa.me/96871500881`), linked in the steps and in a prominent button on both pages, and the appointment is confirmed only after Crystal Beauty Center verifies the payment. The return URL query only controls a neutral notice and is never treated as payment proof. The Arabic page calls `/api/create-deposit?lang=ar`; the server accepts only `lang=ar` or `lang=en` (default `en`) and maps it to the fixed local return paths `/ar/deposit?payment=success|cancelled` or `/deposit?payment=success|cancelled`, with no client-supplied redirect target.
- Photos and logo are copied and optimised from the supplied `CRYSTAL-WEBSITE` folder. The source folder is untouched.

## Structure

```
index.html            ar.html
deposit.html          ar/deposit.html
404.html              api/create-deposit.js
assets/css/styles.css
assets/css/rtl.css
assets/css/deposit.css
assets/js/site.js
assets/js/deposit.js
assets/images/        (optimised JPG/PNG + favicons)
tests/                (local checks only; excluded from deploys)
robots.txt            sitemap.xml            site.webmanifest
vercel.json
```
