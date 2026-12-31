import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import {
  TEST_PUBLIC,
  TEST_SECRET,
  repoRoot,
  startAppServer,
  startDepositServices,
  withEnv,
} from "./helpers.mjs";

const require = createRequire(import.meta.url);

let chromium = null;
try {
  chromium = require(process.env.PLAYWRIGHT_PATH || "playwright").chromium;
} catch {
  chromium = null;
}

const read = (relativePath) => fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
const serviceNames = (html) =>
  [...html.matchAll(/<span class="service-name">([^<]+)<\/span>/g)].map((match) => match[1].trim());
const jsonLd = (html) => html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1];

test("Arabic pages: structure, SEO, CSP hash, 112 service names and static copy", () => {
  const arHome = read("ar.html");
  const arDeposit = read("ar/deposit.html");
  const enHome = read("index.html");
  const enDeposit = read("deposit.html");
  const notFound = read("404.html");
  const sitemap = read("sitemap.xml");
  const vercel = JSON.parse(read("vercel.json"));

  assert.match(arHome, /<html lang="ar" dir="rtl">/);
  assert.match(arDeposit, /<html lang="ar" dir="rtl">/);
  assert.match(arDeposit, /<meta name="robots" content="noindex, follow">/);

  // Arabic pages localize the language-switch description and Open Graph site name.
  for (const html of [arHome, arDeposit]) {
    assert.ok(html.includes('aria-label="التبديل إلى الإنجليزية"'));
    assert.ok(!html.includes('aria-label="Switch to English"'));
  }
  assert.equal((arHome.match(/aria-label="التبديل إلى الإنجليزية"/g) || []).length, 2);
  assert.ok(arHome.includes('<meta property="og:site_name" content="كريستال بيوتي سنتر">'));
  // English pages keep their existing English labels.
  assert.ok(enHome.includes('aria-label="Switch to Arabic"'));
  assert.ok(enDeposit.includes('aria-label="Switch to Arabic"'));
  assert.ok(enHome.includes('<meta property="og:site_name" content="Crystal Beauty Center">'));

  // Al Mouj is written الموج in Arabic (never الع الموج) in all Arabic copy and metadata.
  const readme = read("README.md");
  for (const [label, content] of [
    ["ar.html", arHome],
    ["ar/deposit.html", arDeposit],
    ["404.html", notFound],
  ]) {
    assert.ok(!content.includes("الع الموج"), `${label} must not contain الع الموج`);
  }
  assert.ok(!readme.includes("الع الموج"), "README must not contain الع الموج");
  for (const corrected of [
    "الخوير والموج",
    "صالون الموج",
    "<h3>الموج</h3>",
    "احجزي في الموج",
    "الموج، مسقط",
  ]) {
    assert.ok(arHome.includes(corrected), `Arabic homepage should contain: ${corrected}`);
  }
  // Both homepages list exactly the same 112 services, with no prices or qualifiers.
  const enNames = serviceNames(enHome);
  const arNames = serviceNames(arHome);
  assert.equal(enNames.length, 112);
  assert.equal(arNames.length, 112);
  for (const name of [...enNames, ...arNames]) {
    assert.ok(name.length > 0);
    assert.ok(!/OMR|ر\.ع|\$|SAR|AED|درهم|ريال/i.test(name), `service name must not contain a price: ${name}`);
    assert.ok(!/\d/.test(name), `service name must not contain a number or duration: ${name}`);
  }

  // No English interface text left in the Arabic service menu or main copy.
  const arHomeVisible = arHome.replace(/<script[\s\S]*?<\/script>/g, "");
  for (const untranslated of [
    "Explore services",
    "Book on Instagram",
    "View hair services",
    "Bridal beauty",
    "Required deposit",
    "Back to salon",
    "Pay 10 Deposit",
    "Send your payment receipt",
    "services shown",
    "Fixed for every service",
  ]) {
    assert.ok(!arHomeVisible.includes(untranslated), `Arabic homepage should not contain: ${untranslated}`);
    assert.ok(!arDeposit.includes(untranslated), `Arabic deposit page should not contain: ${untranslated}`);
  }

  // English and Arabic JSON-LD are localized separately, so each needs its own CSP hash.
  const enLd = jsonLd(enHome);
  const arLd = jsonLd(arHome);
  assert.notEqual(arLd, enLd);
  assert.match(arLd, /"name": "كريستال بيوتي سنتر"/);
  assert.match(arLd, /"description": "[^"]*مسقط[^"]*"/);
  assert.ok(!arLd.includes("A beauty salon in Muscat"));
  const csp = vercel.headers
    .find((entry) => entry.source === "/(.*)")
    .headers.find((header) => header.key === "Content-Security-Policy").value;
  for (const [label, content] of [
    ["English", enLd],
    ["Arabic", arLd],
  ]) {
    const hash = "sha256-" + crypto.createHash("sha256").update(content).digest("base64");
    assert.ok(csp.includes(`'${hash}'`), `CSP must include the ${label} JSON-LD hash`);
  }

  // Language switch and hreflang round-trips.
  assert.match(enHome, /<link rel="alternate" hreflang="ar" href="https:\/\/crystalbeautycenter\.com\/ar">/);
  assert.match(arHome, /<link rel="alternate" hreflang="en" href="https:\/\/crystalbeautycenter\.com\/">/);
  assert.match(arHome, /<link rel="canonical" href="https:\/\/crystalbeautycenter\.com\/ar">/);
  assert.match(enHome, /class="lang-switch" href="\/ar" hreflang="ar" lang="ar"/);
  assert.match(arHome, /class="lang-switch" href="\/" hreflang="en" lang="en"/);
  assert.match(enDeposit, /class="lang-switch" href="\/ar\/deposit" hreflang="ar" lang="ar"/);
  assert.match(arDeposit, /class="lang-switch" href="\/deposit" hreflang="en" lang="en"/);
  assert.equal((enHome.match(/href="\/deposit"/g) || []).length, 0, "homepage must not link /deposit");
  assert.equal((arHome.match(/href="\/ar\/deposit"/g) || []).length, 0, "Arabic homepage must not link /ar/deposit");

  // Deposit form, automatic-update copy and WhatsApp help link on both languages.
  for (const html of [enDeposit, arDeposit]) {
    assert.equal(
      (html.match(/href="https:\/\/wa\.me\/96896678580"/g) || []).length,
      1,
      "each deposit page should have one compact WhatsApp contact action"
    );
    assert.ok(html.includes('rel="noopener"'));
    assert.ok(!html.includes("opens in a new tab"));
    assert.ok(!html.includes("Fixed for every service and branch."));
    assert.ok(!html.includes("Your branch, service, date and time are arranged directly with Mahva on WhatsApp."));
  }
  assert.ok(enDeposit.includes("Message on WhatsApp"));
  assert.ok(enDeposit.includes("deposit-whatsapp-cta"));
  assert.ok(arDeposit.includes("راسلينا عبر واتساب"));
  assert.ok(arDeposit.includes("deposit-whatsapp-cta"));
  assert.ok(enDeposit.includes("Receiving the deposit does not confirm your appointment"));
  assert.ok(!enDeposit.includes("Mahva verifies"));
  assert.ok(arDeposit.includes("استلام العربون لا يؤكد موعدك"));
  assert.ok(arDeposit.includes("تتحقق كريستال بيوتي سنتر من الدفع"));
  assert.ok(arDeposit.includes("ثم ترسل فاتورة PDF وتحديثات الحجز عبر البريد الإلكتروني"));
  assert.ok(!enDeposit.includes("by email only"));
  assert.ok(!arDeposit.includes("عبر البريد الإلكتروني فقط"));
  assert.ok(!enDeposit.includes("I agree to receive"));
  assert.ok(!arDeposit.includes("أوافق على استلام"));
  for (const oldCopy of [
    "payment receipt on WhatsApp",
    "via WhatsApp and email",
    "via WhatsApp or email",
    "إيصال الدفع عبر واتساب",
    "عبر واتساب والبريد الإلكتروني",
    "عبر واتساب أو البريد الإلكتروني",
  ]) {
    assert.ok(
      !enDeposit.includes(oldCopy) && !arDeposit.includes(oldCopy),
      `deposit pages must not promise WhatsApp receipts/updates: ${oldCopy}`
    );
  }
  for (const html of [enDeposit, arDeposit]) {
    for (const field of ['name="fullName"', 'name="phone"', 'name="email"']) {
      assert.ok(html.includes(field), `deposit page should include ${field}`);
    }
    for (const forbidden of ['name="consent"', 'id="deposit-consent"', 'class="deposit-consent"', 'deposit-consent-error', 'type="checkbox"', 'name="branch"', 'name="service"', 'name="date"', 'name="time"', 'name="price"', 'name="amount"', 'type="hidden"']) {
      assert.ok(!html.includes(forbidden), `deposit page must not include ${forbidden}`);
    }
    assert.ok(!html.includes("I agree to receive payment and booking updates"), "English page must not show consent copy");
    assert.ok(!html.includes("أوافق على استلام تحديثات الدفع والحجز"), "Arabic page must not show consent copy");
  }
  assert.ok(arDeposit.includes("كريستال بيوتي سنتر"));
  assert.ok(arDeposit.includes("ماهفا"));
  assert.ok(!arDeposit.includes("Mahva"));
  assert.ok(!arDeposit.includes("Crystal Beauty Center"));

  // Sitemap has both public homepages and no deposit pages.
  assert.ok(sitemap.includes("<loc>https://crystalbeautycenter.com/</loc>"));
  assert.ok(sitemap.includes("<loc>https://crystalbeautycenter.com/ar</loc>"));
  assert.ok(!sitemap.includes("/deposit"));

  // Bilingual 404.
  assert.ok(notFound.includes('lang="ar" dir="rtl"'));
  assert.ok(notFound.includes('href="/ar"'));
});

test(
  "Arabic homepage and deposit page: RTL layout, interactions, language switch and localized payment",
  { skip: chromium ? false : "Playwright is not installed" },
  async () => {
    const services = await startDepositServices();
    const mock = services.thawani;
    const app = await startAppServer();
    let browser = null;
    const paidReference = "mahva-deposit-1767000000000-abcdef123457";
    const seedPaidBooking = (reference) => {
      services.redis.store.set(
        `deposit:booking:${reference}`,
        JSON.stringify({
          reference,
          status: "paid",
          sessionId: "sess_paid_ar_123",
          language: "ar",
          customer: { fullName: "عائشة البلوشي", phone: "+96871500881", email: "aisha@example.com" },
          createdAt: "2026-12-31T08:00:00.000Z",
          updatedAt: "2026-12-31T08:12:34.000Z",
          paidAt: "2026-12-31T08:12:34.000Z",
          thawaniInvoice: "inv_ar_123",
          notifications: {
            emailSalon: { status: "sent", attempts: 1 },
            emailCustomer: { status: "sent", attempts: 1 },
          },
        })
      );
    };

    try {
      await withEnv(
        services.env({
          THAWANI_CHECKOUT_BASE: `${mock.url}/checkout`,
        }),
        async () => {
          browser = await chromium.launch({
            headless: true,
            ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
              ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
              : {}),
          });
          const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
          await context.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) =>
            route.fulfill({ status: 200, contentType: "text/css", body: "" })
          );

          const page = await context.newPage();
          const problems = [];
          page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
          page.on("console", (message) => {
            if (message.type() === "error") problems.push(`console: ${message.text()}`);
          });
          page.on("requestfailed", (request) => {
            if (request.url().startsWith(app.url)) problems.push(`requestfailed: ${request.url()}`);
          });

          const assertNoOverflow = async (label) => {
            const metrics = await page.evaluate(() => ({
              scrollWidth: document.documentElement.scrollWidth,
              innerWidth: window.innerWidth,
            }));
            assert.ok(
              metrics.scrollWidth <= metrics.innerWidth,
              `${label}: horizontal overflow (${metrics.scrollWidth} > ${metrics.innerWidth})`
            );
          };

          /* Arabic homepage at desktop. */
          const response = await page.goto(`${app.url}/ar`, { waitUntil: "load" });
          assert.equal(response.status(), 200);
          assert.ok(response.headers()["content-security-policy"]?.includes("sha256-"));
          assert.equal(await page.getAttribute("html", "lang"), "ar");
          assert.equal(await page.getAttribute("html", "dir"), "rtl");
          assert.match(await page.title(), /كريستال بيوتي سنتر/);
          assert.equal(
            await page.locator(".site-header .lang-switch").getAttribute("aria-label"),
            "التبديل إلى الإنجليزية"
          );
          assert.equal(await page.locator(".service-name").count(), 112);
          assert.ok(await page.locator("h1").isVisible());

          const arBodyText = await page.locator("body").innerText();
          assert.ok(arBodyText.includes("جمال، في كل تفصيلة."));
          assert.ok(arBodyText.includes("الخوير"));
          assert.ok(arBodyText.includes("الموج"));
          assert.ok(!arBodyText.includes("الع الموج"));
          assert.ok(!/Explore services|Book on Instagram|View hair services|services shown/i.test(arBodyText));
          assert.equal(await page.locator('a[href="/"]').first().getAttribute("href"), "/");

          /* Tabs: click, status announcement in Arabic, RTL arrow keys, deep links. */
          await page.locator("#tab-nails").click();
          assert.equal(await page.locator("#tab-nails").getAttribute("aria-selected"), "true");
          assert.equal(await page.locator("#panel-nails").isVisible(), true);
          assert.equal(await page.locator("#panel-hair").isVisible(), false);
          assert.match(await page.locator("[data-tab-status]").textContent(), /تم عرض خدمات/);
          assert.equal(new URL(page.url()).hash, "#nails");

          await page.locator("#tab-nails").focus();
          await page.keyboard.press("ArrowLeft");
          assert.equal(await page.locator("#tab-facials").getAttribute("aria-selected"), "true");
          await page.keyboard.press("ArrowRight");
          assert.equal(await page.locator("#tab-nails").getAttribute("aria-selected"), "true");

          /* Service card jump and deep link hash. */
          await page.locator('[data-open-tab="hair"]').click();
          await page.waitForTimeout(500);
          assert.equal(await page.locator("#tab-hair").getAttribute("aria-selected"), "true");
          await page.goto(`${app.url}/ar#facials`, { waitUntil: "load" });
          assert.equal(await page.locator("#tab-facials").getAttribute("aria-selected"), "true");
          assert.equal(await page.locator("#panel-facials").isVisible(), true);

          /* Gallery lightbox in Arabic. */
          await page.locator("[data-gallery-item]").first().click();
          assert.equal(await page.locator("[data-lightbox]").isVisible(), true);
          assert.match(await page.locator("[data-lightbox-caption]").textContent(), /جمال العروس/);
          await page.keyboard.press("Escape");
          assert.equal(await page.locator("[data-lightbox]").isVisible(), false);

          /* Language switch round-trip: /ar -> / -> /ar. */
          await page.locator(".site-header .lang-switch").click();
          await page.waitForURL((url) => url.pathname === "/");
          assert.equal(await page.getAttribute("html", "lang"), "en");
          await page.locator(".site-header .lang-switch").click();
          await page.waitForURL((url) => url.pathname === "/ar");
          assert.equal(await page.getAttribute("html", "lang"), "ar");

          /* Responsive: no horizontal overflow at all target widths (Arabic + English). */
          for (const width of [1440, 768, 390, 320]) {
            await page.setViewportSize({ width, height: 900 });
            for (const route of ["/ar", "/ar/deposit", "/", "/deposit"]) {
              await page.goto(`${app.url}${route}`, { waitUntil: "load" });
              await assertNoOverflow(`${route} at ${width}px`);
              if (route.endsWith("/deposit") && (width === 390 || width === 320)) {
                const cta = page.locator(".deposit-whatsapp-cta");
                assert.ok(await cta.isVisible(), `${route} WhatsApp CTA should be visible at ${width}px`);
                const ctaBox = await cta.boundingBox();
                assert.ok(
                  ctaBox && ctaBox.x >= 0 && ctaBox.x + ctaBox.width <= width,
                  `${route} WhatsApp CTA should fit inside the ${width}px viewport`
                );
              }
            }
          }

          /* Mobile menu in Arabic at 390px: labels, Escape, focus return, language link. */
          await page.setViewportSize({ width: 390, height: 844 });
          await page.goto(`${app.url}/ar`, { waitUntil: "load" });
          const toggle = page.locator("[data-menu-toggle]");
          const label = toggle.locator(".menu-toggle__label");
          assert.equal((await label.textContent()).trim(), "القائمة");
          await toggle.click();
          assert.equal(await toggle.getAttribute("aria-expanded"), "true");
          assert.equal(await page.locator("[data-mobile-menu]").isVisible(), true);
          assert.equal((await label.textContent()).trim(), "إغلاق القائمة");
          assert.equal(await page.locator('[data-mobile-menu] a[hreflang="en"]').getAttribute("href"), "/");
          await page.keyboard.press("Escape");
          assert.equal(await toggle.getAttribute("aria-expanded"), "false");
          assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-menu-toggle")), true);
          await assertNoOverflow("Arabic menu closed at 390px");

          /* Arabic deposit page: booking form, fixed amount, WhatsApp link, localized notices. */
          await page.setViewportSize({ width: 1440, height: 900 });
          await page.goto(`${app.url}/ar/deposit`, { waitUntil: "load" });
          assert.match(await page.title(), /كريستال بيوتي سنتر/);
          assert.equal(await page.locator("form").count(), 1);
          assert.equal(await page.locator("select, textarea").count(), 0);
          assert.deepEqual(
            await page.locator("form input").evaluateAll((nodes) => nodes.map((node) => node.name).sort()),
            ["email", "fullName", "phone"]
          );
          assert.equal(await page.locator('input[name="consent"], input[type="checkbox"], .deposit-consent').count(), 0, "consent checkbox must be removed");
          const depositText = await page.locator("body").innerText();
          for (const expected of [
            "لعميلات ماهفا",
            "المبلغ المطلوب دفعه مقدماً",
            "كريستال بيوتي سنتر",
            "ماهفا",
            "الاسم الكامل",
            "رقم الهاتف",
            "قد نتواصل معك عبر واتساب بخصوص حجزك.",
            "البريد الإلكتروني",
            "ستُرسل فاتورة PDF وإيصال الدفع وتحديثات الحجز إلى هذا البريد الإلكتروني.",
            "ادفع مبلغ 10 مقدماً",
            "استلام العربون لا يؤكد موعدك",
            "تتحقق كريستال بيوتي سنتر من الدفع",
            "ثم ترسل فاتورة PDF وتحديثات الحجز عبر البريد الإلكتروني",
          ]) {
            assert.ok(depositText.includes(expected), `Arabic deposit page should mention: ${expected}`);
          }
          assert.ok(
            !/شاركي رقم واتساب الخاص بك لاستلام إيصال الدفع|عبر واتساب والبريد الإلكتروني|عبر واتساب أو البريد الإلكتروني/.test(depositText),
            "Arabic deposit page must not promise WhatsApp receipts or WhatsApp/email updates"
          );
          assert.ok(!depositText.includes("أوافق على استلام تحديثات الدفع والحجز"), "Arabic deposit page must not show consent copy");
          assert.ok(!depositText.includes("ر.ع."), "Arabic deposit page must not use the legacy rial abbreviation");
          assert.ok(await page.locator('.omr-amount[aria-label="10 ريال عماني"]').count() >= 4, "Arabic page should label every OMR 10 amount accessibly");
          assert.equal(await page.locator(".deposit-amount__value .omr-symbol").count(), 1);
          assert.equal((await page.locator(".deposit-amount__value .omr-amount__num").textContent()).trim(), "10");
          assert.ok(!depositText.includes("Mahva"));
          assert.ok(!depositText.includes("Crystal Beauty Center"));
          assert.ok(!depositText.includes("Fixed for every service"));
          const arWhatsapp = page.locator('a[href="https://wa.me/96896678580"]');
          assert.equal(await arWhatsapp.count(), 1);
          assert.ok(await arWhatsapp.isVisible());
          assert.equal(await arWhatsapp.getAttribute("target"), "_blank");
          assert.equal(await arWhatsapp.getAttribute("rel"), "noopener");
          assert.match(depositText, /\+968 9667 8580/);
          const arWhatsappCta = page.locator(".deposit-whatsapp-cta");
          assert.equal((await arWhatsappCta.textContent()).trim(), "راسلينا عبر واتساب");
          assert.equal(await arWhatsappCta.getAttribute("href"), "https://wa.me/96896678580");
          assert.equal(await page.locator(".site-header .lang-switch").getAttribute("href"), "/deposit");
          assert.equal(
            await page.locator(".site-header .lang-switch").getAttribute("aria-label"),
            "التبديل إلى الإنجليزية"
          );

          await page.waitForTimeout(150);
          assert.equal(mock.requests.length, 0, "loading /ar/deposit must not create a session");

          const arNotice = page.locator("[data-deposit-notice]");
          const arFlow = page.locator("[data-deposit-flow]");
          const arSuccessCard = page.locator("[data-deposit-success]");
          seedPaidBooking(paidReference);

          await page.goto(`${app.url}/ar/deposit?payment=success`, { waitUntil: "load" });
          await arFlow.waitFor({ state: "visible" });
          const arFallback = (await arFlow.innerText()).trim();
          assert.match(arFallback, /تعذّر علينا تأكيد هذا الدفع/);
          assert.ok(!(await arSuccessCard.isVisible()), "query without a verified reference must not show success");
          assert.match(arFallback, /\+968 9667 8580/);
          assert.ok(!/[A-Za-z]{4,}/.test(arFallback), "Arabic fallback must not contain English prose");
          await page.waitForTimeout(150);
          assert.equal(mock.requests.length, 0, "success return URL must not create a session");

          await page.goto(`${app.url}/ar/deposit?payment=success&ref=${paidReference}`, { waitUntil: "load" });
          await arSuccessCard.waitFor({ state: "visible" });
          assert.equal(await page.locator("form").isVisible(), false, "verified success must replace the form");
          const arSuccess = (await arSuccessCard.innerText()).trim();
          for (const expected of [
            "تم الدفع بنجاح",
            "عائشة البلوشي",
            "inv_ar_123",
            paidReference,
            "تحميل فاتورة PDF",
            "شاركي الفاتورة عبر واتساب",
            "راسلينا عبر واتساب",
            "social.media@maryanagroup.com",
            "لا يزال الموعد يحتاج إلى تأكيد منفصل.",
          ]) {
            assert.ok(arSuccess.includes(expected), `Arabic success card should include: ${expected}`);
          }
          assert.ok(!/Mahva|Crystal Beauty Center/.test(arSuccess));
          assert.equal(
            await arSuccessCard.locator('.omr-amount[aria-label="10 ريال عماني"]').count(),
            1
          );
          assert.equal(
            await arSuccessCard.locator("[data-success-invoice]").getAttribute("href"),
            `/api/deposit-invoice?ref=${paidReference}`
          );
          const arShareHref = await arSuccessCard.locator("[data-success-whatsapp]").getAttribute("href");
          assert.match(arShareHref, /^https:\/\/wa\.me\/96896678580\?text=/);
          assert.ok(arShareHref.includes(encodeURIComponent(paidReference)));
          await assertNoOverflow("1440px Arabic verified success");
          await page.screenshot({
            path: path.join(os.tmpdir(), "crystal-deposit-success-ar-1440.png"),
            fullPage: true,
          });
          await page.waitForTimeout(150);
          assert.equal(mock.requests.length, 0, "success return URL must not create a session");

          await page.goto(`${app.url}/ar/deposit?payment=cancelled&ref=${paidReference}`, { waitUntil: "load" });
          await arNotice.waitFor({ state: "visible" });
          const arCancelled = (await arNotice.textContent()).trim();
          assert.match(arCancelled, /تم إلغاء الدفع/);
          assert.ok(!/[A-Za-z]{4,}/.test(arCancelled), `Arabic cancelled notice must not contain English prose: ${arCancelled}`);
          assert.ok(await page.locator("form").isVisible(), "cancelled return must keep the form");

          /* Arabic pay button uses localized loading text and the same mocked checkout. */
          mock.setResponder(async () => ({
            delayMs: 400,
            status: 200,
            body: { success: true, code: 2004, data: { session_id: "sess_ar_123" } },
          }));
          const apiRequests = [];
          page.on("request", (request) => {
            if (request.url().includes("/api/create-deposit")) apiRequests.push(request.url());
          });
          await page.goto(`${app.url}/ar/deposit`, { waitUntil: "load" });
          const payButton = page.locator("[data-deposit-pay]");
          await payButton.scrollIntoViewIfNeeded();
          const box = await payButton.boundingBox();
          assert.ok(box);
          await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
          const arStatus = page.locator("[data-deposit-status]");
          await arStatus.waitFor({ state: "visible" });
          assert.equal((await arStatus.textContent()).trim(), "يرجى مراجعة الحقول المحددة أدناه.");
          assert.equal(await page.locator("#deposit-name").getAttribute("aria-invalid"), "true");
          assert.match(await page.locator("#deposit-name-error").textContent(), /الاسم الكامل/);
          assert.equal(mock.requests.length, 0);
          await page.fill("#deposit-name", "عائشة البلوشي");
          await page.fill("#deposit-phone", "7150 0881");
          await page.fill("#deposit-email", "aisha@example.com");
          await payButton.scrollIntoViewIfNeeded();
          const refreshedBox = await payButton.boundingBox();
          assert.ok(refreshedBox);
          await page.mouse.click(
            refreshedBox.x + refreshedBox.width / 2,
            refreshedBox.y + refreshedBox.height / 2
          );
          await page.waitForFunction(() => {
            const button = document.querySelector("[data-deposit-pay]");
            return Boolean(button && button.disabled);
          });
          assert.equal((await payButton.textContent()).trim(), "جارٍ بدء الدفع الآمن…");
          assert.equal(await payButton.getAttribute("aria-busy"), "true");
          const expectedCheckout = `${mock.url}/checkout/pay/sess_ar_123?key=${TEST_PUBLIC}`;
          await page.waitForURL((url) => url.href === expectedCheckout);
          await page.waitForLoadState("load");
          assert.equal((await page.locator("h1").textContent()).trim(), "Thawani mock checkout");
          assert.equal(mock.requests.length, 1);
          assert.equal(mock.requests[0].body.products[0].unit_amount, 10000);
          assert.equal(mock.requests[0].body.products[0].name, "عربون حجز ماهفا");
          assert.equal(mock.requests[0].body.metadata.customer_name, "عائشة البلوشي");
          assert.equal(mock.requests[0].body.metadata.customer_phone, "+96871500881");
          assert.equal(mock.requests[0].body.metadata.customer_email, "aisha@example.com");
          assert.equal(mock.requests[0].body.metadata.language, "ar");
          assert.ok(!("consent" in mock.requests[0].body.metadata));
          assert.ok(mock.requests[0].body.products[0].name.length < 40);
          assert.deepEqual(apiRequests, [`${app.url}/api/create-deposit?lang=ar`]);
          const createdArabicReference = mock.requests[0].body.client_reference_id;
          assert.equal(
            mock.requests[0].body.success_url,
            `https://crystalbeautycenter.com/ar/deposit?payment=success&ref=${createdArabicReference}`
          );
          assert.equal(
            mock.requests[0].body.cancel_url,
            `https://crystalbeautycenter.com/ar/deposit?payment=cancelled&ref=${createdArabicReference}`
          );

          /* The mock return flow checks the pending booking with Thawani, finalizes it
             server-side and shows the Arabic success card; cancel keeps the form. */
          mock.setSessionResponder(async (record) => ({
            status: 200,
            body: {
              success: true,
              code: 2005,
              data: {
                session_id: record.sessionId,
                client_reference_id: createdArabicReference,
                payment_status: "paid",
                currency: "OMR",
                total_amount: 10000,
                invoice: "inv_ar_return_123",
              },
            },
          }));
          const successReturn = new URL(mock.requests[0].body.success_url);
          const cancelReturn = new URL(mock.requests[0].body.cancel_url);
          assert.equal(successReturn.origin, "https://crystalbeautycenter.com");
          assert.equal(successReturn.pathname, "/ar/deposit");
          assert.equal(successReturn.searchParams.get("payment"), "success");
          assert.equal(successReturn.searchParams.get("ref"), createdArabicReference);
          assert.equal(cancelReturn.pathname, "/ar/deposit");
          assert.equal(cancelReturn.searchParams.get("payment"), "cancelled");
          assert.equal(cancelReturn.searchParams.get("ref"), createdArabicReference);

          await page.goto(`${app.url}${successReturn.pathname}${successReturn.search}`, { waitUntil: "load" });
          assert.equal(new URL(page.url()).pathname, "/ar/deposit");
          await arSuccessCard.waitFor({ state: "visible" });
          const returnedSuccess = (await arSuccessCard.innerText()).trim();
          assert.match(returnedSuccess, /تم الدفع بنجاح/);
          assert.ok(returnedSuccess.includes(createdArabicReference));
          assert.ok(returnedSuccess.includes("inv_ar_return_123"));
          await page.goto(`${app.url}${cancelReturn.pathname}${cancelReturn.search}`, { waitUntil: "load" });
          await arNotice.waitFor({ state: "visible" });
          const returnedCancel = (await arNotice.textContent()).trim();
          assert.match(returnedCancel, /تم إلغاء الدفع/);
          assert.ok(!/[A-Za-z]{4,}/.test(returnedCancel));
          assert.ok(await page.locator("form").isVisible());

          /* Arabic 404 experience and English deposit still work. */
          await page.goto(`${app.url}/404`, { waitUntil: "load" });
          assert.ok(await page.locator(".error-alt[lang='ar'][dir='rtl']").isVisible());
          assert.ok((await page.locator(".error-alt").innerText()).includes("العودة إلى الرئيسية"));

          await page.goto(`${app.url}/deposit`, { waitUntil: "load" });
          assert.equal(await page.getAttribute("html", "lang"), "en");
          assert.equal(await page.locator(".site-header .lang-switch").getAttribute("href"), "/ar/deposit");
          assert.equal(await page.locator('a[href="https://wa.me/96896678580"]').count(), 1);
          assert.equal(
            (await page.locator(".deposit-whatsapp-cta").textContent()).trim(),
            "Message on WhatsApp"
          );
          assert.equal(await page.locator("form input").count(), 4);
          assert.equal(await page.locator('a[href="/ar/deposit"]').count(), 1);
          await page.locator(".site-header .lang-switch").click();
          await page.waitForURL((url) => url.pathname === "/ar/deposit");
          assert.equal(await page.getAttribute("html", "lang"), "ar");

          assert.deepEqual(problems, [], `browser reported problems:\n${problems.join("\n")}`);
        }
      );
    } finally {
      if (browser) await browser.close();
      await app.close();
      await services.close();
    }
  }
);
