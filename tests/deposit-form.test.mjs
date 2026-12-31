import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { repoRoot } from "./helpers.mjs";

const read = (relativePath) => fs.readFileSync(path.join(repoRoot, relativePath), "utf8");

test("deposit pages: bilingual booking forms, no price/booking inputs, noindex and copy requirements", () => {
  const en = read("deposit.html");
  const ar = read("ar/deposit.html");
  const enHome = read("index.html");
  const arHome = read("ar.html");
  const sitemap = read("sitemap.xml");

  const requireInBoth = (patterns, label) => {
    for (const pattern of patterns) {
      assert.match(en, pattern, `EN ${label}`);
      assert.match(ar, pattern, `AR ${label}`);
    }
  };

  requireInBoth(
    [
      /<meta name="robots" content="noindex, follow">/,
      /<html lang="(?:en|ar)"(?: dir="rtl")?>/,
      /<form class="deposit-form" data-deposit-form novalidate>/,
      /<input id="deposit-name" name="fullName" type="text" autocomplete="name" maxlength="100" required aria-describedby="deposit-name-error">/,
      /<input id="deposit-phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" maxlength="32"[^>]* required aria-describedby="deposit-phone-hint deposit-phone-error">/,
      /<input id="deposit-email" name="email" type="email" autocomplete="email" maxlength="254"[^>]* required aria-describedby="deposit-email-hint deposit-email-error">/,
      /<p class="deposit-field__hint" id="deposit-email-hint">/,
      /<input id="deposit-consent" name="consent" type="checkbox" required aria-describedby="deposit-consent-error">/,
      /<label for="deposit-name">/,
      /<label for="deposit-phone">/,
      /<label for="deposit-email">/,
      /<label for="deposit-consent">/,
      /<p class="deposit-field__error" id="deposit-name-error" data-error-for="fullName" hidden><\/p>/,
      /<p class="deposit-field__error" id="deposit-phone-error" data-error-for="phone" hidden><\/p>/,
      /<p class="deposit-field__error" id="deposit-email-error" data-error-for="email" hidden><\/p>/,
      /<p class="deposit-field__error" id="deposit-consent-error" data-error-for="consent" hidden><\/p>/,
      /data-deposit-status role="status" aria-live="polite"/,
      /<script src="\/assets\/js\/deposit\.js" defer><\/script>/,
      /href="https:\/\/wa\.me\/96896678580"/,
      /deposit-whatsapp-cta/,
    ],
    "form and accessibility markup"
  );

  // Exactly the four customer fields; no branch, service, date, time or price inputs.
  for (const [label, html] of [
    ["EN", en],
    ["AR", ar],
  ]) {
    assert.equal((html.match(/<form\b/g) || []).length, 1, `${label} should have one form`);
    assert.equal((html.match(/<input\b/g) || []).length, 4, `${label} should have four inputs`);
    assert.equal((html.match(/<select\b/g) || []).length, 0, `${label} should have no select`);
    assert.equal((html.match(/<textarea\b/g) || []).length, 0, `${label} should have no textarea`);
    for (const name of ["fullName", "phone", "email", "consent"]) {
      assert.equal(
        (html.match(new RegExp(`name="${name}"`, "g")) || []).length,
        1,
        `${label} should have one ${name} input`
      );
    }
    for (const forbidden of [
      'name="branch"',
      'name="service"',
      'name="date"',
      'name="time"',
      'name="price"',
      'name="amount"',
      'name="staff"',
      'type="hidden"',
      'type="number"',
    ]) {
      assert.ok(!html.includes(forbidden), `${label} must not include ${forbidden}`);
    }
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/.test(html), `${label} must not use inline scripts`);
  }

  // Fixed 10 is displayed with the official Omani Rial sign and accessible fallback text in both languages.
  assert.ok(en.includes('class="omr-sprite"'));
  assert.ok(en.includes('class="omr-symbol"'));
  assert.ok(en.includes('aria-label="10 Omani Rials"'));
  assert.ok(en.includes('<use href="#omr-symbol"></use>'));
  assert.ok(!en.includes("OMR"), "English deposit page must not use the legacy OMR wording");
  assert.ok(ar.includes('class="omr-sprite"'));
  assert.ok(ar.includes('class="omr-symbol"'));
  assert.ok(ar.includes('aria-label="10 ريال عماني"'));
  assert.ok(ar.includes('<use href="#omr-symbol"></use>'));
  assert.ok(!/ر\.ع\./.test(ar));
  assert.ok(en.includes('<label for="deposit-phone">Phone Number</label>'));
  assert.ok(ar.includes('<label for="deposit-phone">رقم الهاتف</label>'));
  assert.ok(en.includes("We may contact you on WhatsApp about your booking."));
  assert.ok(ar.includes("قد نتواصل معك عبر واتساب بخصوص حجزك."));
  assert.ok(en.includes("Your PDF invoice/receipt and booking updates will be sent to this email."));
  assert.ok(ar.includes("ستُرسل فاتورة PDF وإيصال الدفع وتحديثات الحجز إلى هذا البريد الإلكتروني."));
  assert.ok(!/Omani WhatsApp|WhatsApp phone/i.test(en));
  assert.ok(!/رقم الواتساب العماني|رقم واتساب عماني فقط/.test(ar));
  assert.ok(!/international number/i.test(en));
  assert.ok(!/رقم دولي/.test(ar));
  for (const [label, html] of [
    ["EN", en],
    ["AR", ar],
  ]) {
    const phoneInput = html.match(/<input id="deposit-phone"[^>]*>/)?.[0] || "";
    assert.ok(phoneInput, `${label} should include the phone input`);
    assert.ok(phoneInput.includes('dir="ltr"'), `${label} phone input should stay dir=ltr`);
    assert.ok(!phoneInput.includes("placeholder="), `${label} phone input should not have an example placeholder`);
  }
  assert.ok(en.includes("I agree to receive payment and booking updates from Crystal Beauty Center by email only."));
  assert.ok(ar.includes("أوافق على استلام تحديثات الدفع والحجز من كريستال بيوتي سنتر عبر البريد الإلكتروني فقط."));
  assert.ok(en.includes("Receiving the deposit does not confirm your appointment"));
  assert.ok(ar.includes("استلام العربون لا يؤكد موعدك"));
  assert.ok(en.includes("Crystal Beauty Center verifies your payment"));
  assert.ok(ar.includes("تتحقق كريستال بيوتي سنتر من الدفع"));
  assert.ok(en.includes("then sends your PDF invoice and booking updates by email"));
  assert.ok(ar.includes("ثم ترسل فاتورة PDF وتحديثات الحجز عبر البريد الإلكتروني"));
  assert.ok(en.includes("Crystal Beauty Center contacts you to confirm the final appointment"));
  assert.ok(ar.includes("تتواصل معك كريستال بيوتي سنتر لتأكيد الموعد النهائي"));
  // Email-only updates: no old WhatsApp receipt/update promises remain on either deposit page.
  for (const removed of [
    "Share your WhatsApp number to receive your payment receipt on WhatsApp.",
    "via WhatsApp and email",
    "sends updates via WhatsApp or email",
    "شاركي رقم واتساب الخاص بك لاستلام إيصال الدفع عبر واتساب.",
    "عبر واتساب والبريد الإلكتروني",
    "عبر واتساب أو البريد الإلكتروني",
  ]) {
    assert.ok(!en.includes(removed) && !ar.includes(removed), `deposit pages must not promise: ${removed}`);
  }
  assert.ok(!/payment (?:was |has been )?(?:received|confirmed|verified)/i.test(en));
  assert.ok(!en.includes("Mahva verifies"));
  assert.ok(!ar.includes("Mahva"));
  assert.ok(!ar.includes("Crystal Beauty Center"));

  // Compact visual layout: hero visual panel, 3 icon steps, one help action, no inline styles or remote images.
  for (const [label, html] of [
    ["EN", en],
    ["AR", ar],
  ]) {
    assert.equal((html.match(/class="deposit-step"/g) || []).length, 3, `${label} should have 3 steps`);
    assert.equal((html.match(/class="deposit-step__icon"/g) || []).length, 3, `${label} steps should be icon steps`);
    assert.ok(html.includes('class="deposit-amount__art"'), `${label} should include decorative vector`);
    assert.ok(html.includes('class="deposit-help"'), `${label} should include compact help action`);
    assert.ok(!/\sstyle="/i.test(html), `${label} must not use inline style attributes`);
    assert.ok(!/<img[^>]+src="https?:\/\//i.test(html), `${label} must not use remote images`);
  }

  // Deposit pages stay out of homepage links and the sitemap.
  assert.ok(!enHome.includes('href="/deposit"'));
  assert.ok(!arHome.includes('href="/ar/deposit"'));
  assert.ok(!sitemap.includes("/deposit"));
});

test("deposit client script: localized validation, consent and safe API payload", () => {
  const js = read("assets/js/deposit.js");
  const ar = read("ar/deposit.html");
  const en = read("deposit.html");

  for (const expected of [
    "Please enter your full name.",
    "Please enter your phone number.",
    "Please enter a valid phone number.",
    "Please enter a valid email address.",
    "Please agree to receive payment and booking updates by email only.",
    "Please review the highlighted fields below.",
    "يرجى إدخال الاسم الكامل.",
    "يرجى إدخال رقم الهاتف.",
    "يرجى إدخال رقم هاتف صحيح.",
    "يرجى إدخال بريد إلكتروني صحيح.",
    "يرجى الموافقة على استلام تحديثات الدفع والحجز عبر البريد الإلكتروني فقط.",
    "يرجى مراجعة الحقول المحددة أدناه.",
  ]) {
    assert.ok(js.includes(expected), `deposit.js should include localized message: ${expected}`);
  }
  for (const removed of [
    "WhatsApp number and email",
    "updates via WhatsApp and email",
    "واتساب والبريد الإلكتروني",
  ]) {
    assert.ok(!js.includes(removed), `deposit.js must not promise: ${removed}`);
  }
  assert.ok(js.includes("send your PDF invoice/receipt and all payment and booking updates to your email address"));
  assert.ok(js.includes("ستتحقق كريستال بيوتي سنتر من الدفع وترسل فاتورة PDF وتحديثات الدفع والحجز إلى بريدك الإلكتروني"));

  // Phone fields stay dir=ltr without example placeholders; no LRM/RLM marks are needed.
  assert.ok(en.includes('<input id="deposit-phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" maxlength="32" dir="ltr" required'));
  assert.ok(ar.includes('<input id="deposit-phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" maxlength="32" dir="ltr" required'));
  assert.ok(!/[\u200e\u200f]/.test(ar), "Arabic deposit page must not rely on LRM/RLM direction marks");
  assert.ok(!/[\u200e\u200f]/.test(js), "deposit.js must not rely on LRM/RLM direction marks");
  assert.ok(!/ر\.ع\./.test(js), "deposit.js must not use the legacy Arabic rial abbreviation");
  const css = read("assets/css/deposit.css");
  assert.match(css, /\.deposit-field__hint bdi,[\s\S]*?unicode-bidi:\s*isolate;/);
  assert.match(css, /\.deposit-steps\s*\{[\s\S]*?grid-auto-rows:\s*1fr;[\s\S]*?align-items:\s*stretch;/);
  assert.match(css, /\.deposit-steps\s*\{[\s\S]*?margin:\s*26px 0 0;[\s\S]*?padding:\s*22px 0 0;/);
  assert.match(css, /\.deposit-step\s*\{[\s\S]*?height:\s*100%;/);
  assert.match(css, /\.omr-amount\s*\{[\s\S]*?direction:\s*ltr;[\s\S]*?unicode-bidi:\s*isolate;/);
  assert.ok(js.includes("Omani Rials"), "deposit.js should provide the English accessible amount label");
  assert.ok(js.includes("{omr}"), "success notices should render the official OMR symbol");

  // Payload contains only validated form data; price is never client-supplied.
  const bodyMatch = js.match(/body:\s*JSON\.stringify\(\{([\s\S]*?)\}\),/);
  assert.ok(bodyMatch, "deposit.js should serialize a JSON request body");
  const bodyKeys = [...bodyMatch[1].matchAll(/(\w+):/g)].map((match) => match[1]);
  assert.deepEqual(bodyKeys.sort(), ["consent", "email", "fullName", "language", "phone"]);

  assert.ok(js.includes('"/api/create-deposit?lang=ar"'));
  assert.ok(js.includes('"/api/create-deposit"'));
  assert.match(js, /window\.location\.assign\(checkoutUrl\.href\)/);
  assert.ok(!/amount|price|unit_amount|products/.test(bodyMatch[1]));

  // Oman-only guidance; no international-number wording remains in client copy.
  assert.ok(!/international number/i.test(js));
  assert.ok(!/رقم دولي/.test(js));

  // No server secrets or provider tokens in any client-side asset.
  const clientFiles = ["deposit.html", "ar/deposit.html", "assets/js/deposit.js"];
  for (const file of clientFiles) {
    const content = read(file);
    for (const secretName of [
      "THAWANI_SECRET_KEY",
      "THAWANI_PUBLIC_KEY",
      "THAWANI_WEBHOOK_SECRET",
      "UPSTASH_REDIS_REST_TOKEN",
      "RESEND_API_KEY",
      "WHATSAPP_ACCESS_TOKEN",
    ]) {
      assert.ok(!content.includes(secretName), `${file} must not reference ${secretName}`);
    }
  }
});
