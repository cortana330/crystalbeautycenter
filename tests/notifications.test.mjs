import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  NOTIFICATION_CHANNELS,
  buildCustomerEmail,
  buildSalonEmail,
  readNotificationsConfig,
  sendNotificationChannel,
} from "../api/_lib/notifications.js";
import {
  TEST_RESEND_KEY,
  startMockResend,
  withEnv,
} from "./helpers.mjs";

const REFERENCE = "mahva-deposit-1767000000000-abcdef123456";

function makeBooking(overrides = {}) {
  return {
    reference: REFERENCE,
    status: "paid",
    sessionId: "sess_verified_123",
    language: "en",
    customer: {
      fullName: "Aisha <Al> & Balushi",
      phone: "+96871500881",
      email: "aisha@example.com",
    },
    paidAt: "2026-12-31T08:12:34.000Z",
    thawaniInvoice: "inv_12345",
    ...overrides,
  };
}

function assertInvoiceAttachment(mail, label) {
  assert.equal(mail.body.attachments?.length, 1, `${label} email must attach one PDF`);
  const [attachment] = mail.body.attachments;
  assert.equal(
    attachment.filename,
    `Crystal-Beauty-Center-Deposit-Invoice-${REFERENCE}.pdf`
  );
  assert.equal(attachment.content_type, "application/pdf");
  const pdf = Buffer.from(attachment.content, "base64");
  assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
  assert.ok(pdf.toString("latin1").includes("%%EOF"));
}

test("customer email: English and Arabic content, escaping, and no receipt/appointment claim", () => {
  const en = buildCustomerEmail(makeBooking());
  assert.match(en.subject, /^OMR 10 deposit received \(/);
  assert.ok(!/not yet confirmed|NOT confirmed/i.test(en.subject));
  assert.ok(en.subject.includes(REFERENCE));
  assert.match(en.text, /OMR 10/);
  assert.match(en.text, /Crystal Beauty Center will contact you on WhatsApp to confirm your final appointment\./);
  assert.ok(!/NOT confirmed yet/i.test(en.text));
  assert.ok(!/Receiving the deposit does not confirm your appointment/i.test(en.text));
  assert.match(en.text, /invoice and payment receipt is attached as a PDF/i);
  assert.match(en.text, /updates are sent by email/i);
  assert.ok(!/WhatsApp and email/i.test(en.text));
  assert.match(en.text, /\+968 9667 8580/);
  assert.match(en.text, /not a tax receipt/i);
  assert.ok(en.text.includes("Aisha <Al> & Balushi"));
  assert.match(en.html, /<html lang="en" dir="ltr">/);
  assert.ok(en.html.includes("Aisha &lt;Al&gt; &amp; Balushi"));
  assert.ok(!en.html.includes("Aisha <Al>"));
  assert.ok(en.html.includes(REFERENCE));
  assert.ok(!/NOT confirmed yet|does not confirm your appointment/i.test(en.html));

  const ar = buildCustomerEmail(makeBooking({ language: "ar" }));
  assert.match(ar.subject, /تم استلام عربون 10 ريال عماني/);
  assert.ok(!/غير مؤكد/.test(ar.subject));
  assert.ok(ar.subject.includes(REFERENCE));
  assert.match(ar.text, /10 ريال عماني/);
  assert.ok(!/ر\.ع\./.test(ar.subject + ar.text + ar.html));
  assert.match(ar.text, /ستتواصل معك كريستال بيوتي سنتر عبر واتساب لتأكيد موعدك النهائي\./);
  assert.ok(!/غير مؤكد/.test(ar.text));
  assert.ok(!/لا يؤكد الموعد/.test(ar.text));
  assert.match(ar.text, /تم إرفاق فاتورة عربون الحجز وإيصال الدفع بصيغة PDF/);
  assert.match(ar.text, /تُرسل تحديثات الدفع والحجز عبر البريد الإلكتروني/);
  assert.ok(!/واتساب والبريد الإلكتروني/.test(ar.text));
  assert.match(ar.text, /\+968 9667 8580/);
  assert.match(ar.text, /ليست إيصالاً ضريبياً/);
  assert.match(ar.html, /<html lang="ar" dir="rtl">/);
  assert.ok(ar.html.includes("Aisha &lt;Al&gt; &amp; Balushi"));
  assert.ok(ar.html.includes('dir="ltr"'));
  assert.ok(!/غير مؤكد/.test(ar.html));
  assert.ok(!/لا يؤكد الموعد/.test(ar.html));
});

test("salon email: operational English notification with customer details and no consent line", () => {
  const mail = buildSalonEmail(makeBooking({ language: "ar" }));
  assert.match(mail.subject, /OMR 10 deposit received/);
  assert.match(mail.subject, /appointment NOT confirmed/);
  assert.ok(mail.subject.includes(REFERENCE));
  for (const expected of [
    "OMR 10",
    "NOT CONFIRMED",
    REFERENCE,
    "Aisha <Al> & Balushi",
    "+96871500881",
    "aisha@example.com",
    "Arabic (ar)",
    "sess_verified_123",
    "+968 9667 8580",
    "invoice and payment receipt (PDF) is attached",
    "attached PDF is the payment receipt for the OMR 10 advance booking deposit",
  ]) {
    assert.ok(mail.text.includes(expected), `salon text should include: ${expected}`);
  }
  assert.ok(!mail.text.includes("not a payment receipt"));
  assert.ok(!mail.text.includes("Consent to WhatsApp and email updates"));
  assert.ok(!/Consent to payment and booking updates/i.test(mail.text));
  assert.ok(!/Consent to payment and booking updates/i.test(mail.html));
  assert.ok(!mail.text.includes("consent"));
  assert.match(mail.html, /<html lang="en" dir="ltr">/);
  assert.ok(mail.html.includes("Aisha &lt;Al&gt; &amp; Balushi"));
  assert.ok(!mail.html.includes("Aisha <Al>"));
  assert.ok(!mail.text.includes("appointment is confirmed"));
});

test("payment email HTML uses branded assets, official OMR symbol and localized structure", () => {
  const en = buildCustomerEmail(makeBooking());
  const ar = buildCustomerEmail(makeBooking({ language: "ar" }));
  const salon = buildSalonEmail(makeBooking({ language: "ar" }));
  const logoUrl = "https://crystalbeautycenter.com/assets/images/logo.png";
  const symbolUrl = "https://crystalbeautycenter.com/assets/images/omr-symbol.png";

  for (const [label, mail, lang, dir, alt] of [
    ["EN customer", en, "en", "ltr", "OMR"],
    ["AR customer", ar, "ar", "rtl", "ريال عماني"],
    ["salon", salon, "en", "ltr", "OMR"],
  ]) {
    assert.ok(mail.html.startsWith("<!DOCTYPE html>"), `${label} should start with doctype`);
    assert.ok(mail.html.endsWith("</html>"), `${label} should close html`);
    assert.ok(mail.html.includes(`<html lang="${lang}" dir="${dir}">`), `${label} lang/dir`);
    assert.ok(mail.html.includes(`src="${logoUrl}"`), `${label} logo URL`);
    assert.ok(mail.html.includes('alt="Crystal Beauty Center"'), `${label} logo alt`);
    assert.ok(mail.html.includes(`src="${symbolUrl}"`), `${label} OMR PNG URL`);
    assert.ok(mail.html.includes(`alt="${alt}"`), `${label} OMR symbol alt`);
    assert.ok(mail.html.includes(REFERENCE), `${label} reference`);
    assert.ok(mail.html.includes('href="https://wa.me/96896678580"'), `${label} WhatsApp link`);
    assert.ok(mail.html.includes("+968 9667 8580"), `${label} WhatsApp display number`);
    assert.ok(mail.html.includes('max-width:600px'), `${label} should use ~600px card`);
    assert.ok(mail.html.includes('role="presentation"'), `${label} should use table email layout`);
    assert.ok(mail.html.includes("@media only screen and (max-width: 620px)"), `${label} mobile styles`);
    assert.ok(!mail.html.includes("OMR 10"), `${label} HTML should not use plain OMR 10`);
    assert.ok(!mail.html.includes("10 ريال عماني"), `${label} HTML should not use plain Arabic amount`);
  }

  assert.ok(en.html.includes("Payment received"));
  assert.ok(ar.html.includes("تم استلام الدفع"));
  assert.ok(ar.html.includes('dir="ltr"'));
  assert.ok(
    ar.html.includes(
      `<span dir="ltr" style="direction:ltr;unicode-bidi:isolate;white-space:nowrap;">${REFERENCE}</span>`
    )
  );
  assert.ok(ar.html.includes('alt="ريال عماني"'));
  assert.ok(en.html.includes('alt="OMR"'));
  assert.ok(salon.html.includes("NOT CONFIRMED"));
  for (const expected of [
    REFERENCE,
    "Aisha &lt;Al&gt; &amp; Balushi",
    "Arabic (ar)",
    "+96871500881",
    "aisha@example.com",
    "sess_verified_123",
  ]) {
    assert.ok(salon.html.includes(expected), `salon HTML should include: ${expected}`);
  }

  const png = readFileSync(new URL("../assets/images/omr-symbol.png", import.meta.url));
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(png[25], 6, "OMR PNG should be RGBA with transparency");
  assert.ok(png.readUInt32BE(16) > 0 && png.readUInt32BE(20) > 0);
});

test("notification channels are email-only and configuration requires complete email envs", async () => {
  assert.deepEqual(NOTIFICATION_CHANNELS, ["emailSalon", "emailCustomer"]);

  await withEnv(
    {
      RESEND_API_KEY: undefined,
      BOOKING_FROM_EMAIL: undefined,
      BOOKING_NOTIFY_EMAIL: undefined,
      RESEND_API_BASE: undefined,
    },
    async () => {
      const empty = readNotificationsConfig();
      assert.deepEqual(Object.keys(empty), ["email"]);
      assert.equal(empty.email, null);
      const booking = makeBooking();
      assert.deepEqual(await sendNotificationChannel(empty, "emailSalon", booking), {
        ok: false,
        error: "email_not_configured",
      });
      assert.deepEqual(await sendNotificationChannel(empty, "emailCustomer", booking), {
        ok: false,
        error: "email_not_configured",
      });
      assert.deepEqual(await sendNotificationChannel(empty, "sms", booking), {
        ok: false,
        error: "unknown_channel",
      });
    }
  );

  await withEnv(
    {
      RESEND_API_KEY: TEST_RESEND_KEY,
      BOOKING_FROM_EMAIL: "bookings@example.test",
      BOOKING_NOTIFY_EMAIL: "social.media@maryanagroup.com",
    },
    async () => {
      const config = readNotificationsConfig();
      assert.ok(config.email);
      assert.equal(config.email.notify, "social.media@maryanagroup.com");
      assert.equal(config.email.from, "bookings@example.test");
      assert.equal(config.email.apiBase, "https://api.resend.com");
      assert.deepEqual(Object.keys(config), ["email"]);
    }
  );
});

test("sends Resend emails to customer and salon inbox through mocked HTTP endpoint", async () => {
  const resend = await startMockResend();
  const env = {
    RESEND_API_KEY: TEST_RESEND_KEY,
    BOOKING_FROM_EMAIL: "Crystal Beauty Center <info@crystalbeautycenter.com>",
    BOOKING_NOTIFY_EMAIL: "social.media@maryanagroup.com",
    RESEND_API_BASE: resend.url,
  };

  try {
    await withEnv(env, async () => {
      const config = readNotificationsConfig();
      const enBooking = makeBooking();
      assert.deepEqual(await sendNotificationChannel(config, "emailSalon", enBooking), { ok: true });
      assert.deepEqual(await sendNotificationChannel(config, "emailCustomer", enBooking), { ok: true });
    });

    assert.equal(resend.requests.length, 2);
    const [salonMail, customerMail] = resend.requests;
    assert.equal(salonMail.url, "/emails");
    assert.equal(salonMail.headers.authorization, `Bearer ${TEST_RESEND_KEY}`);
    assert.equal(salonMail.headers["idempotency-key"], `deposit-email-salon/${REFERENCE}`);
    assert.match(salonMail.headers["content-type"], /application\/json/);
    assert.equal(salonMail.body.from, "Crystal Beauty Center <info@crystalbeautycenter.com>");
    assert.deepEqual(salonMail.body.to, ["social.media@maryanagroup.com"]);
    assert.match(salonMail.body.subject, /appointment NOT confirmed/);
    assert.ok(salonMail.body.html.includes("<!DOCTYPE html>"));
    assert.ok(salonMail.body.text.includes(REFERENCE));
    assert.ok(!salonMail.rawBody.includes(TEST_RESEND_KEY));
    assertInvoiceAttachment(salonMail, "salon");

    assert.equal(customerMail.headers["idempotency-key"], `deposit-email-customer/${REFERENCE}`);
    assert.deepEqual(customerMail.body.to, ["aisha@example.com"]);
    assert.match(customerMail.body.subject, /^OMR 10 deposit received \(/);
    assertInvoiceAttachment(customerMail, "customer");
    assert.match(customerMail.body.text, /invoice and payment receipt is attached as a PDF/i);
    assert.ok(
      customerMail.body.text.includes(
        "Crystal Beauty Center will contact you on WhatsApp to confirm your final appointment."
      )
    );
    assert.ok(!/NOT confirmed yet/i.test(customerMail.body.text));
    assert.ok(!/Receiving the deposit does not confirm your appointment/i.test(customerMail.body.text));
  } finally {
    await resend.close();
  }
});

test("Arabic customer email uses RTL HTML and PDF attachment", async () => {
  const resend = await startMockResend();
  try {
    await withEnv(
      {
        RESEND_API_KEY: TEST_RESEND_KEY,
        BOOKING_FROM_EMAIL: "bookings@example.test",
        BOOKING_NOTIFY_EMAIL: "social.media@maryanagroup.com",
        RESEND_API_BASE: resend.url,
      },
      async () => {
        const config = readNotificationsConfig();
        const booking = makeBooking({ language: "ar" });
        assert.deepEqual(await sendNotificationChannel(config, "emailCustomer", booking), { ok: true });
      }
    );

    assert.equal(resend.requests.length, 1);
    assert.deepEqual(resend.requests[0].body.to, ["aisha@example.com"]);
    assert.match(resend.requests[0].body.subject, /تم استلام عربون 10 ريال عماني/);
    assert.ok(!/غير مؤكد/.test(resend.requests[0].body.subject));
    assert.ok(!/غير مؤكد/.test(resend.requests[0].body.text));
    assert.match(resend.requests[0].body.html, /dir="rtl"/);
    assert.match(resend.requests[0].body.text, /تم إرفاق فاتورة عربون الحجز وإيصال الدفع بصيغة PDF/);
    assert.equal(resend.requests[0].body.attachments?.length, 1);
  } finally {
    await resend.close();
  }
});

test("provider errors return safe codes without throwing or leaking tokens", async () => {
  const resend = await startMockResend();
  resend.setResponder(async () => ({
    status: 500,
    body: { message: `provider error with ${TEST_RESEND_KEY}` },
  }));

  try {
    await withEnv(
      {
        RESEND_API_KEY: TEST_RESEND_KEY,
        BOOKING_FROM_EMAIL: "bookings@example.test",
        BOOKING_NOTIFY_EMAIL: "social.media@maryanagroup.com",
        RESEND_API_BASE: resend.url,
      },
      async () => {
        const config = readNotificationsConfig();
        const booking = makeBooking();
        const emailResult = await sendNotificationChannel(config, "emailSalon", booking);
        assert.deepEqual(emailResult, { ok: false, error: "email_http_500" });
        assert.ok(!JSON.stringify(emailResult).includes(TEST_RESEND_KEY));
      }
    );
  } finally {
    await resend.close();
  }

  // Unreachable endpoint fails gracefully as a network error.
  await withEnv(
    {
      RESEND_API_KEY: TEST_RESEND_KEY,
      BOOKING_FROM_EMAIL: "bookings@example.test",
      BOOKING_NOTIFY_EMAIL: "social.media@maryanagroup.com",
      RESEND_API_BASE: "http://127.0.0.1:1",
    },
    async () => {
      const config = readNotificationsConfig();
      const booking = makeBooking();
      assert.deepEqual(await sendNotificationChannel(config, "emailCustomer", booking), {
        ok: false,
        error: "email_network",
      });
    }
  );
});

test("email channels fail without calling Resend when the PDF invoice cannot be generated", async () => {
  const resend = await startMockResend();
  try {
    await withEnv(
      {
        RESEND_API_KEY: TEST_RESEND_KEY,
        BOOKING_FROM_EMAIL: "bookings@example.test",
        BOOKING_NOTIFY_EMAIL: "social.media@maryanagroup.com",
        RESEND_API_BASE: resend.url,
      },
      async () => {
        const config = readNotificationsConfig();
        const pending = makeBooking({ status: "pending" });
        assert.deepEqual(await sendNotificationChannel(config, "emailSalon", pending), {
          ok: false,
          error: "invoice_not_paid",
        });
        assert.deepEqual(await sendNotificationChannel(config, "emailCustomer", pending), {
          ok: false,
          error: "invoice_not_paid",
        });

        const malformed = makeBooking({
          customer: { fullName: " ", phone: "+96871500888", email: "a@example.com" },
        });
        assert.deepEqual(await sendNotificationChannel(config, "emailCustomer", malformed), {
          ok: false,
          error: "invoice_invalid_booking",
        });
      }
    );
    assert.equal(resend.requests.length, 0, "no email may be sent without the invoice PDF");
  } finally {
    await resend.close();
  }
});
