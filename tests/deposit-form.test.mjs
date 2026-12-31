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
      /<label for="deposit-name">/,
      /<label for="deposit-phone">/,
      /<label for="deposit-email">/,
      /<p class="deposit-field__error" id="deposit-name-error" data-error-for="fullName" hidden><\/p>/,
      /<p class="deposit-field__error" id="deposit-phone-error" data-error-for="phone" hidden><\/p>/,
      /<p class="deposit-field__error" id="deposit-email-error" data-error-for="email" hidden><\/p>/,
      /data-deposit-status role="status" aria-live="polite"/,
      /<script src="\/assets\/js\/deposit\.js" defer><\/script>/,
      /href="https:\/\/wa\.me\/96896678580"/,
      /deposit-whatsapp-cta/,
    ],
    "form and accessibility markup"
  );

  // Exactly the three customer fields; no consent checkbox, hidden input or price/service fields.
  for (const [label, html] of [
    ["EN", en],
    ["AR", ar],
  ]) {
    assert.equal((html.match(/<form\b/g) || []).length, 1, `${label} should have one form`);
    assert.equal((html.match(/<input\b/g) || []).length, 3, `${label} should have three inputs`);
    assert.equal((html.match(/<select\b/g) || []).length, 0, `${label} should have no select`);
    assert.equal((html.match(/<textarea\b/g) || []).length, 0, `${label} should have no textarea`);
    for (const forbidden of [
      'name="consent"',
      'id="deposit-consent"',
      'class="deposit-consent"',
      'deposit-consent-error',
      'type="checkbox"',
      "I agree to receive payment and booking updates",
      "أوافق على استلام تحديثات الدفع والحجز",
    ]) {
      assert.ok(!html.includes(forbidden), `${label} must not include consent UI: ${forbidden}`);
    }
    for (const name of ["fullName", "phone", "email"]) {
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
  assert.ok(!en.includes("I agree to receive payment and booking updates"));
  assert.ok(!ar.includes("أوافق على استلام تحديثات الدفع والحجز"));
  assert.ok(!en.includes("consent") && !ar.includes("consent"));
  assert.ok(!en.includes("موافقة") && !ar.includes("موافقة"));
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
  assert.ok(!en.includes("Thank you. If you completed the"));
  assert.ok(!en.includes("payment and booking updates to your WhatsApp"));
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

test("deposit pages: localized server-verified success screen, share actions and email recipient copy", () => {
  const en = read("deposit.html");
  const ar = read("ar/deposit.html");
  const js = read("assets/js/deposit.js");

  for (const [label, html] of [
    ["EN", en],
    ["AR", ar],
  ]) {
    assert.ok(html.includes('data-deposit-success hidden'), `${label} success screen must be hidden until verified`);
    assert.ok(html.includes('data-deposit-flow hidden'), `${label} confirming state must be hidden until return`);
    for (const hook of [
      'data-success-name',
      'data-success-date',
      'data-success-thawani-row',
      'data-success-thawani',
      'data-success-reference',
      'data-success-share',
      'data-success-whatsapp',
      'data-success-invoice',
      'data-success-share-status',
      'data-flow-retry',
      'data-flow-whatsapp',
      'data-flow-restart',
    ]) {
      assert.ok(html.includes(hook), `${label} success/flow UI should include ${hook}`);
    }
    assert.ok(html.includes('id="deposit-success-title"'), `${label} success title should be labelled`);
    assert.ok(html.includes('class="deposit-success__badge"'), `${label} should show a large checkmark badge`);
    assert.ok(html.includes("social.media@maryanagroup.com"), `${label} should name the salon notification inbox`);
    assert.ok(html.includes('mailto:social.media@maryanagroup.com'), `${label} should link the notification inbox`);
    assert.ok(html.includes("/api/deposit-invoice"), `${label} should link the PDF invoice endpoint`);
    assert.ok(html.includes("wa.me/96896678580?text="), `${label} should include prefilled manual WhatsApp links`);
    assert.ok(html.includes("+968 9667 8580"), `${label} should show the manual WhatsApp number`);
    assert.ok(html.includes("#omr-symbol"), `${label} should use the official OMR SVG symbol`);
  }

  // English success copy.
  for (const expected of [
    "Payment Successful",
    "Payment confirmed",
    "Amount paid",
    "Customer name",
    "Payment date &amp; time (Asia/Muscat)",
    "Thawani Pay reference",
    "Booking reference",
    "Share your payment confirmation",
    "Share your PDF invoice or a screenshot of this page",
    "Share invoice on WhatsApp",
    "Message on WhatsApp",
    "Download PDF invoice",
    "Your appointment is still confirmed separately.",
    "Crystal Beauty Center will confirm your final appointment with you after payment verification.",
    "An email with your PDF invoice is sent at the same time to you and to",
    "Confirming your payment…",
    "Check status again",
    "Back to deposit page",
  ]) {
    assert.ok(en.includes(expected), `English deposit page should include success copy: ${expected}`);
  }
  assert.ok(en.includes('aria-label="10 Omani Rials"'));

  // Arabic success copy, RTL-safe and fully localized.
  for (const expected of [
    "تم الدفع بنجاح",
    "تم تأكيد الدفع",
    "المبلغ المدفوع",
    "اسم العميل",
    "تاريخ ووقت الدفع (آسيا/مسقط)",
    "رقم مرجع ثواني باي",
    "رقم مرجع الحجز",
    "شاركي تأكيد الدفع",
    "شاركي فاتورة PDF أو لقطة شاشة من هذه الصفحة",
    "شاركي الفاتورة عبر واتساب",
    "راسلينا عبر واتساب",
    "تحميل فاتورة PDF",
    "لا يزال الموعد يحتاج إلى تأكيد منفصل.",
    "ستتواصل معك كريستال بيوتي سنتر لتأكيد موعدك النهائي بعد التحقق من الدفع.",
    "جارٍ تأكيد الدفع…",
    "التحقق من الحالة مرة أخرى",
    "العودة إلى صفحة العربون",
  ]) {
    assert.ok(ar.includes(expected), `Arabic deposit page should include success copy: ${expected}`);
  }
  assert.ok(ar.includes('aria-label="10 ريال عماني"'));

  // Client contract: server-verified paid state only, polling, storage fallback, no inline handlers/styles.
  for (const [label, html] of [
    ["EN", en],
    ["AR", ar],
  ]) {
    assert.ok(!/\son[a-z]+\s*=/i.test(html), `${label} must not use inline event handlers`);
    assert.ok(!/\sstyle="/i.test(html), `${label} must not use inline styles`);
  }
  for (const expected of [
    "/api/deposit-status?ref=",
    "/api/deposit-invoice?ref=",
    "crystalDepositReference",
    "sessionStorage",
    "localStorage",
    "Asia/Muscat",
    "STATUS_POLL_INTERVAL_MS = 2000",
    "STATUS_POLL_TIMEOUT_MS = 40000",
    'state === "paid"',
    'data.reference === reference',
    "navigator.canShare",
    "navigator.share",
    "download",
  ]) {
    assert.ok(js.includes(expected), `deposit.js should implement: ${expected}`);
  }
  assert.ok(!/successNotice/.test(js), "generic success notice must not render without server verification");
  assert.ok(js.includes('setBodyState("success")'));
  assert.ok(js.includes('showFlow("verifying")'));
  assert.ok(js.includes('showFlow("retry")'));
  assert.ok(js.includes('showFlow("fallback")'));
});

test("deposit client script: localized validation of name, phone and email with safe API payload", () => {
  const js = read("assets/js/deposit.js");
  const ar = read("ar/deposit.html");
  const en = read("deposit.html");

  for (const expected of [
    "Please enter your full name.",
    "Please enter your phone number.",
    "Please enter a valid phone number.",
    "Please enter a valid email address.",
    "Please review the highlighted fields below.",
    "يرجى إدخال الاسم الكامل.",
    "يرجى إدخال رقم الهاتف.",
    "يرجى إدخال رقم هاتف صحيح.",
    "يرجى إدخال بريد إلكتروني صحيح.",
    "يرجى مراجعة الحقول المحددة أدناه.",
  ]) {
    assert.ok(js.includes(expected), `deposit.js should include localized message: ${expected}`);
  }
  for (const removed of [
    "WhatsApp number and email",
    "updates via WhatsApp and email",
    "واتساب والبريد الإلكتروني",
    "consent",
    "موافقة",
    "checkbox",
    "[name=\"consent\"]",
  ]) {
    assert.ok(!js.includes(removed), `deposit.js must not include removed consent or WhatsApp copy: ${removed}`);
  }
  for (const expected of [
    "Confirming your payment…",
    "We couldn't confirm this payment",
    "Check status again",
    "Share invoice on WhatsApp",
    "/api/deposit-status?ref=",
    "/api/deposit-invoice?ref=",
    "crystalDepositReference",
    "Asia/Muscat",
    "Payment Successful",
    "social.media@maryanagroup.com",
  ]) {
    assert.ok(js.includes(expected) || en.includes(expected), `deposit client/pages should include: ${expected}`);
  }
  assert.ok(js.includes("Share invoice on WhatsApp") === false, "share button label lives in HTML");
  assert.ok(en.includes("Share invoice on WhatsApp"));
  assert.ok(ar.includes("شاركي الفاتورة عبر واتساب"));
  assert.ok(js.includes("Payment Successful") === false);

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
  assert.ok(js.includes("Asia/Muscat"), "deposit.js should format payment dates in Oman time");

  // Payload contains only validated form data; price is never client-supplied.
  const bodyMatch = js.match(/body:\s*JSON\.stringify\(\{([\s\S]*?)\}\),/);
  assert.ok(bodyMatch, "deposit.js should serialize a JSON request body");
  const bodyKeys = [...bodyMatch[1].matchAll(/(\w+):/g)].map((match) => match[1]);
  assert.deepEqual(bodyKeys.sort(), ["email", "fullName", "language", "phone"]);
  assert.ok(!/consent\s*:/.test(bodyMatch[1]));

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
