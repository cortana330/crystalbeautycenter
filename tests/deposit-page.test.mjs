import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import {
  TEST_PUBLIC,
  TEST_SECRET,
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

const GENERIC_ERROR = "We couldn't start the payment. Please try again.";

test(
  "deposit page: form validation, pay flow, error handling and responsive layout",
  { skip: chromium ? false : "Playwright is not installed" },
  async () => {
    const services = await startDepositServices();
    const mock = services.thawani;
    const app = await startAppServer();
    let browser = null;
    const paidReference = "mahva-deposit-1767000000000-abcdef123456";
    const seedPaidBooking = (reference, language = "en", customerName = "Aisha Al Balushi", thawaniInvoice = "inv_12345") => {
      services.redis.store.set(
        `deposit:booking:${reference}`,
        JSON.stringify({
          reference,
          status: "paid",
          sessionId: "sess_paid_browser_123",
          language,
          customer: { fullName: customerName, phone: "+96871500881", email: "aisha@example.com" },
          createdAt: "2026-12-31T08:00:00.000Z",
          updatedAt: "2026-12-31T08:12:34.000Z",
          paidAt: "2026-12-31T08:12:34.000Z",
          thawaniInvoice,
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

          // Keep the checks deterministic and offline: stub Google Fonts.
          await context.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) =>
            route.fulfill({ status: 200, contentType: "text/css", body: "" })
          );

          const page = await context.newPage();
          const problems = [];
          let expectingUpstreamFailure = false;
          page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
          page.on("console", (message) => {
            if (message.type() !== "error") return;
            const text = message.text();
            // The browser logs the deliberate 502 from the error-handling check.
            if (expectingUpstreamFailure && /Failed to load resource.*502/.test(text)) return;
            problems.push(`console: ${text}`);
          });
          page.on("requestfailed", (request) => {
            if (request.url().startsWith(app.url)) {
              problems.push(`requestfailed: ${request.url()}`);
            }
          });

          const assertNoHorizontalOverflow = async (label) => {
            const metrics = await page.evaluate(() => ({
              scrollWidth: document.documentElement.scrollWidth,
              innerWidth: window.innerWidth,
            }));
            assert.ok(
              metrics.scrollWidth <= metrics.innerWidth,
              `${label}: horizontal overflow (${metrics.scrollWidth} > ${metrics.innerWidth})`
            );
          };

          const clickPay = async () => {
            const button = page.locator("[data-deposit-pay]");
            await button.scrollIntoViewIfNeeded();
            const box = await button.boundingBox();
            assert.ok(box, "pay button should be visible");
            await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
          };

          const fillForm = async () => {
            await page.fill("#deposit-name", "Aisha Al Balushi");
            await page.fill("#deposit-phone", "7150 0881");
            await page.fill("#deposit-email", "aisha@example.com");
          };

          /* 1. Initial desktop page: content, booking form, no session on load. */
          await page.goto(`${app.url}/deposit`, { waitUntil: "load" });
          assert.equal(await page.title(), "Advance Booking Deposit | Crystal Beauty Center");
          assert.equal(
            (await page.locator("h1").textContent()).replace(/\s+/g, " ").trim(),
            "Advance Booking Deposit"
          );
          assert.equal(
            (await page.locator("[data-deposit-pay]").textContent()).trim(),
            "Pay 10 Deposit"
          );
          assert.equal(await page.locator("form").count(), 1);
          assert.equal(await page.locator("select, textarea").count(), 0);
          assert.deepEqual(
            await page.locator("form input").evaluateAll((nodes) => nodes.map((node) => node.name).sort()),
            ["email", "fullName", "phone"]
          );
          for (const selector of [
            'input[name="fullName"]',
            'input[name="phone"]',
            'input[name="email"]',
          ]) {
            assert.equal(await page.locator(selector).count(), 1, selector);
            assert.ok(await page.locator(selector).isVisible(), selector);
          }
          assert.equal(await page.locator('input[name="consent"], input[type="checkbox"], .deposit-consent').count(), 0, "consent checkbox must be removed");
          assert.equal(await page.locator('input[name="branch"], input[name="service"], input[name="date"], input[name="time"], input[name="price"], input[name="amount"], input[type="hidden"]').count(), 0);

          const bodyText = await page.locator("body").textContent();
          for (const expected of [
            "For Mahva's clients",
            "Required deposit",
            "Full name",
            "Phone Number",
            "We may contact you on WhatsApp about your booking.",
            "Email",
            "Your PDF invoice/receipt and booking updates will be sent to this email.",
            "Pay 10 Deposit",
            "Crystal Beauty Center verifies your payment",
            "Receiving the deposit does not confirm your appointment",
            "Crystal Beauty Center contacts you to confirm the final appointment",
            "Message on WhatsApp",
          ]) {
            assert.ok(bodyText.includes(expected), `page should mention: ${expected}`);
          }
          assert.ok(!bodyText.includes("OMR"), "English deposit page must not use legacy OMR wording");
          assert.ok(await page.locator('.omr-amount[aria-label="10 Omani Rials"]').count() >= 4, "English page should label every deposit amount accessibly");
          assert.equal(await page.locator(".deposit-amount__value .omr-symbol").count(), 1);
          assert.equal((await page.locator(".deposit-amount__value .omr-amount__num").textContent()).trim(), "10");
          for (const removed of [
            "Fixed for every service and branch.",
            "Your branch, service, date and time are arranged directly with Mahva on WhatsApp.",
            "Mahva verifies the payment",
            "Send your payment receipt to Mahva on WhatsApp",
            "Send receipt on WhatsApp",
            "Share your WhatsApp number to receive your payment receipt on WhatsApp.",
            "I agree to receive payment and booking updates from Crystal Beauty Center via WhatsApp and email.",
            "I agree to receive payment and booking updates from Crystal Beauty Center by email only.",
            "sends updates via WhatsApp or email.",
          ]) {
            assert.ok(!bodyText.includes(removed), `page must not mention: ${removed}`);
          }

          const whatsapp = page.locator('a[href="https://wa.me/96896678580"]');
          assert.equal(await whatsapp.count(), 1, "deposit page should have one compact WhatsApp contact action");
          assert.ok(await whatsapp.isVisible(), "WhatsApp contact action should be visible");
          assert.equal(await whatsapp.getAttribute("target"), "_blank");
          assert.equal(await whatsapp.getAttribute("rel"), "noopener");
          assert.match(bodyText, /\+968 9667 8580/);
          const whatsappCta = page.locator(".deposit-whatsapp-cta");
          assert.equal((await whatsappCta.textContent()).trim(), "Message on WhatsApp");
          assert.equal(await whatsappCta.getAttribute("href"), "https://wa.me/96896678580");
          assert.ok(await whatsappCta.isVisible());
          assert.equal(
            await page.locator('a[href^="/ar/deposit"]').getAttribute("href"),
            "/ar/deposit"
          );
          assert.equal(
            await page.locator('link[rel="alternate"][hreflang="ar"]').getAttribute("href"),
            "https://crystalbeautycenter.com/ar/deposit"
          );

          await page.waitForTimeout(150);
          assert.equal(mock.requests.length, 0, "loading /deposit must not create a session");
          assert.equal(mock.checkoutRequests.length, 0);

          await assertNoHorizontalOverflow("1440px deposit");
          await page.screenshot({
            path: path.join(os.tmpdir(), "crystal-deposit-1440.png"),
            fullPage: true,
          });

          /* 2. Return URLs are never payment proof; success renders only after server verification. */
          const notice = page.locator("[data-deposit-notice]");
          const flow = page.locator("[data-deposit-flow]");
          const success = page.locator("[data-deposit-success]");
          seedPaidBooking(paidReference);

          await page.goto(`${app.url}/deposit?payment=success`, { waitUntil: "load" });
          await flow.waitFor({ state: "visible" });
          const fallbackText = (await flow.innerText()).trim();
          assert.match(fallbackText, /We couldn't confirm this payment/i);
          assert.ok(!(await success.isVisible()), "query without a verified reference must not show success");
          assert.match(fallbackText, /\+968 9667 8580/);
          assert.ok(!fallbackText.includes("Payment Successful"));
          await page.waitForTimeout(150);
          assert.equal(mock.requests.length, 0, "success return URL must not create a session");

          await page.goto(`${app.url}/deposit?payment=success&ref=${paidReference}`, { waitUntil: "load" });
          await success.waitFor({ state: "visible" });
          assert.equal(await page.locator("form").isVisible(), false, "verified success must replace the form");
          assert.equal(await page.locator(".deposit-hero").isVisible(), false);
          const successText = (await success.innerText()).trim();
          for (const expected of [
            "Payment Successful",
            "Aisha Al Balushi",
            "31 December 2026, 12:12",
            "inv_12345",
            paidReference,
            "Download PDF invoice",
            "Share invoice on WhatsApp",
            "Message on WhatsApp",
            "social.media@maryanagroup.com",
            "Your appointment is still confirmed separately.",
          ]) {
            assert.ok(successText.includes(expected), `success screen should include: ${expected}`);
          }
          assert.equal(await success.locator('.omr-amount[aria-label="10 Omani Rials"]').count(), 1);
          assert.match(await success.locator("h2").first().textContent(), /Payment Successful/);
          assert.equal(
            await success.locator("[data-success-invoice]").getAttribute("href"),
            `/api/deposit-invoice?ref=${paidReference}`
          );
          const shareHref = await success.locator("[data-success-whatsapp]").getAttribute("href");
          assert.match(shareHref, /^https:\/\/wa\.me\/96896678580\?text=/);
          assert.ok(shareHref.includes(encodeURIComponent(paidReference)));
          await assertNoHorizontalOverflow("1440px verified success");
          await page.screenshot({
            path: path.join(os.tmpdir(), "crystal-deposit-success-1440.png"),
            fullPage: true,
          });
          await page.waitForTimeout(150);
          assert.equal(mock.requests.length, 0, "success return URL must not create a session");

          // sessionStorage reference fallback when the return URL has no ref.
          await page.evaluate((reference) => {
            sessionStorage.setItem("crystalDepositReference", reference);
          }, paidReference);
          await page.goto(`${app.url}/deposit?payment=success`, { waitUntil: "load" });
          await success.waitFor({ state: "visible" });
          assert.match(await success.innerText(), /Payment Successful/);

          await page.goto(`${app.url}/deposit?payment=cancelled&ref=${paidReference}`, { waitUntil: "load" });
          await notice.waitFor({ state: "visible" });
          const cancelledText = (await notice.textContent()).trim();
          assert.match(cancelledText, /payment was cancelled/i);
          assert.ok(!/confirmed/i.test(cancelledText));
          assert.ok(await page.locator("form").isVisible(), "cancelled return must keep the form");
          await page.waitForTimeout(150);
          assert.equal(mock.requests.length, 0, "cancelled return URL must not create a session");

          /* 3. Mobile layout at 390px and 320px. */
          await page.setViewportSize({ width: 390, height: 844 });
          await page.goto(`${app.url}/deposit`, { waitUntil: "load" });
          await assertNoHorizontalOverflow("390px deposit");
          const mobileButton = await page.locator("[data-deposit-pay]").boundingBox();
          assert.ok(
            mobileButton && mobileButton.x >= 0 && mobileButton.x + mobileButton.width <= 390,
            "pay button should stay inside the 390px viewport"
          );
          assert.ok(await page.locator("h1").isVisible());
          await page.screenshot({
            path: path.join(os.tmpdir(), "crystal-deposit-390.png"),
            fullPage: true,
          });

          await page.setViewportSize({ width: 320, height: 700 });
          await page.goto(`${app.url}/deposit`, { waitUntil: "load" });
          await assertNoHorizontalOverflow("320px deposit");
          const smallButton = await page.locator("[data-deposit-pay]").boundingBox();
          assert.ok(
            smallButton && smallButton.x >= 0 && smallButton.x + smallButton.width <= 320,
            "pay button should stay inside the 320px viewport"
          );
          const smallCta = await page.locator(".deposit-whatsapp-cta").boundingBox();
          assert.ok(
            smallCta && smallCta.x >= 0 && smallCta.x + smallCta.width <= 320,
            "WhatsApp CTA should stay inside the 320px viewport"
          );

          /* 4. Accessible validation blocks empty submissions. */
          await page.setViewportSize({ width: 1440, height: 900 });
          await page.goto(`${app.url}/deposit`, { waitUntil: "load" });
          await clickPay();
          const status = page.locator("[data-deposit-status]");
          await status.waitFor({ state: "visible" });
          assert.equal((await status.textContent()).trim(), "Please review the highlighted fields below.");
          assert.equal(await page.locator("#deposit-name").getAttribute("aria-invalid"), "true");
          assert.equal(await page.locator("#deposit-name").evaluate((node) => node === document.activeElement), true);
          assert.equal((await page.locator("#deposit-name-error").textContent()).trim(), "Please enter your full name.");
          assert.equal((await page.locator("#deposit-phone-error").textContent()).trim(), "Please enter your phone number.");
          assert.equal((await page.locator("#deposit-email-error").textContent()).trim(), "Please enter your email address.");
          assert.equal(await page.locator("#deposit-consent, #deposit-consent-error").count(), 0);
          await page.waitForTimeout(100);
          assert.equal(mock.requests.length, 0, "invalid form must not create a session");

          // International numbers are rejected client-side before any API request.
          await page.fill("#deposit-name", "Aisha Al Balushi");
          await page.fill("#deposit-phone", "+971 50 123 4567");
          await page.fill("#deposit-email", "aisha@example.com");
          await clickPay();
          await page.locator("#deposit-phone-error").waitFor({ state: "visible" });
          assert.equal(
            (await page.locator("#deposit-phone-error").textContent()).trim(),
            "Please enter a valid phone number."
          );
          assert.equal(await page.locator("#deposit-phone").getAttribute("aria-invalid"), "true");
          await page.waitForTimeout(100);
          assert.equal(mock.requests.length, 0, "international phone must not create a session");

          /* 5. Valid submission creates one session, shows loading state, then redirects. */
          mock.setResponder(async () => ({
            delayMs: 500,
            status: 200,
            body: { success: true, code: 2004, data: { session_id: "sess_browser_123" } },
          }));
          await fillForm();
          await clickPay();
          await page.waitForFunction(() => {
            const button = document.querySelector("[data-deposit-pay]");
            return Boolean(button && button.disabled);
          });
          assert.equal(
            (await page.locator("[data-deposit-pay]").textContent()).trim(),
            "Starting secure payment…"
          );
          assert.equal(await page.locator("[data-deposit-pay]").getAttribute("aria-busy"), "true");

          const expectedCheckout = `${mock.url}/checkout/pay/sess_browser_123?key=${TEST_PUBLIC}`;
          await page.waitForURL((url) => url.href === expectedCheckout);
          await page.waitForLoadState("load");
          assert.equal((await page.locator("h1").textContent()).trim(), "Thawani mock checkout");

          assert.equal(mock.requests.length, 1);
          const upstream = mock.requests[0];
          assert.equal(upstream.method, "POST");
          assert.equal(upstream.url, "/checkout/session");
          assert.equal(upstream.headers["thawani-api-key"], TEST_SECRET);
          assert.equal(
            upstream.headers["user-agent"],
            "CrystalBeautyCenter/1.0 (+https://crystalbeautycenter.com)"
          );
          assert.equal(upstream.body.mode, "payment");
          assert.deepEqual(upstream.body.products, [
            { name: "Mahva Booking Deposit", quantity: 1, unit_amount: 10000 },
          ]);
          assert.match(upstream.body.client_reference_id, /^mahva-deposit-/);
          const createdReference = upstream.body.client_reference_id;
          assert.equal(
            upstream.body.success_url,
            `https://crystalbeautycenter.com/deposit?payment=success&ref=${createdReference}`
          );
          assert.equal(
            upstream.body.cancel_url,
            `https://crystalbeautycenter.com/deposit?payment=cancelled&ref=${createdReference}`
          );
          assert.equal(upstream.body.metadata.customer_name, "Aisha Al Balushi");
          assert.equal(upstream.body.metadata.customer_phone, "+96871500881");
          assert.equal(upstream.body.metadata.customer_email, "aisha@example.com");
          assert.equal(upstream.body.metadata.language, "en");
          assert.ok(!("consent" in upstream.body.metadata));
          assert.deepEqual(mock.checkoutRequests.map((request) => request.url), [
            "/checkout/pay/sess_browser_123?key=pk_test_public",
          ]);

          /* 6. Upstream failure: visible generic error, button recovers, no navigation. */
          mock.reset();
          mock.setResponder(async () => ({
            status: 500,
            body: { success: false, code: 5000, description: "upstream private detail" },
          }));
          await page.goto(`${app.url}/deposit`, { waitUntil: "load" });
          await fillForm();
          expectingUpstreamFailure = true;
          await clickPay();
          const errorStatus = page.locator("[data-deposit-status]");
          await errorStatus.waitFor({ state: "visible" });
          await page.waitForTimeout(100);
          expectingUpstreamFailure = false;
          assert.equal((await errorStatus.textContent()).trim(), GENERIC_ERROR);
          assert.equal(await page.locator("[data-deposit-pay]").isDisabled(), false);
          assert.equal(
            (await page.locator("[data-deposit-pay]").textContent()).trim(),
            "Pay 10 Deposit"
          );
          assert.equal(await page.locator("[data-deposit-pay]").getAttribute("aria-busy"), null);
          assert.equal(new URL(page.url()).pathname, "/deposit");
          assert.equal(await page.locator("[data-deposit-notice]").isVisible(), false);

          const errorPageContent = await page.content();
          assert.ok(!errorPageContent.includes(TEST_SECRET), "secret key must not reach the page");
          assert.ok(!errorPageContent.includes("upstream private detail"));
          assert.equal(mock.checkoutRequests.length, 0, "failed creation must not redirect");

          /* 7. Existing public homepage is unchanged: loads cleanly, no /deposit links. */
          await page.goto(`${app.url}/`, { waitUntil: "load" });
          assert.equal(
            await page.title(),
            "Crystal Beauty Center | Hair, Nails & Bridal Beauty in Muscat"
          );
          assert.equal(await page.locator('a[href*="/deposit"]').count(), 0);
          assert.ok(await page.locator("h1").first().isVisible());
          await page.setViewportSize({ width: 390, height: 844 });
          await page.waitForLoadState("networkidle");
          await page.reload({ waitUntil: "load" });
          assert.equal(await page.locator('a[href*="/deposit"]').count(), 0);
          assert.ok(await page.locator("h1").first().isVisible());
          await page.waitForTimeout(300);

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
