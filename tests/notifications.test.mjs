import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_WHATSAPP_VERSION,
  WHATSAPP_DISABLED_REASON,
  WHATSAPP_NOTIFICATIONS_FLAG,
  WHATSAPP_SENDER_NUMBER,
  buildCustomerEmail,
  buildCustomerWhatsAppPayload,
  buildSalonEmail,
  buildSalonWhatsAppPayload,
  normalizeWhatsAppNumber,
  readNotificationsConfig,
  sendNotificationChannel,
} from "../api/_lib/notifications.js";
import {
  TEST_RESEND_KEY,
  TEST_WHATSAPP_PHONE_ID,
  TEST_WHATSAPP_TOKEN,
  startMockResend,
  startMockWhatsApp,
  withEnv,
} from "./helpers.mjs";

const REFERENCE = "mahva-deposit-1767000000000-abcdef123456";

function makeBooking(overrides = {}) {
  return {
    reference: REFERENCE,
    status: "paid",
    sessionId: "sess_verified_123",
    language: "en",
    consent: true,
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

test("salon email: operational English notification with customer details", () => {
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
    "Consent to payment and booking updates by email: Yes",
    "sess_verified_123",
    "+968 9667 8580",
    "invoice and payment receipt (PDF) is attached",
    "attached PDF is the payment receipt for the OMR 10 advance booking deposit",
  ]) {
    assert.ok(mail.text.includes(expected), `salon text should include: ${expected}`);
  }
  assert.ok(!mail.text.includes("not a payment receipt"));
  assert.ok(!mail.text.includes("Consent to WhatsApp and email updates"));
  assert.match(mail.html, /<html lang="en" dir="ltr">/);
  assert.ok(mail.html.includes("Aisha &lt;Al&gt; &amp; Balushi"));
  assert.ok(!mail.html.includes("Aisha <Al>"));
  assert.ok(!mail.text.includes("appointment is confirmed"));
});

test("WhatsApp payloads: templates, languages, variables and explicit salon number", () => {
  assert.equal(DEFAULT_WHATSAPP_VERSION, "v27.0");
  assert.equal(WHATSAPP_SENDER_NUMBER, "96871500881");
  assert.equal(normalizeWhatsAppNumber("+968 7150 0881"), "96871500881");
  assert.equal(normalizeWhatsAppNumber("00968 7150 0881"), "96871500881");
  assert.equal(normalizeWhatsAppNumber("abc"), null);

  const enCustomer = buildCustomerWhatsAppPayload(makeBooking());
  assert.deepEqual(enCustomer, {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: "96871500881",
    type: "template",
    template: {
      name: "deposit_customer",
      language: { code: "en_US" },
      components: [
        {
          type: "body",
          parameters: [
            { type: "text", text: "Aisha <Al> & Balushi" },
            { type: "text", text: REFERENCE },
          ],
        },
      ],
    },
  });

  const arCustomer = buildCustomerWhatsAppPayload(makeBooking({ language: "ar" }));
  assert.equal(arCustomer.template.name, "deposit_customer");
  assert.deepEqual(arCustomer.template.language, { code: "ar" });

  const config = { salonNumber: "96870000000", whatsapp: { salonNumber: "96870000000" } };
  const salon = buildSalonWhatsAppPayload(makeBooking({ language: "ar" }), config);
  assert.equal(salon.to, "96870000000");
  assert.equal(salon.type, "template");
  assert.equal(salon.template.name, "deposit_salon");
  assert.deepEqual(salon.template.language, { code: "en_US" });
  assert.deepEqual(
    salon.template.components[0].parameters.map((parameter) => parameter.text),
    [
      "Aisha <Al> & Balushi",
      "+96871500881",
      "aisha@example.com",
      REFERENCE,
      "ar",
    ]
  );
});

test("notification configuration requires complete envs and falls back to valid defaults", async () => {
  await withEnv(
    {
      RESEND_API_KEY: undefined,
      BOOKING_FROM_EMAIL: undefined,
      BOOKING_NOTIFY_EMAIL: undefined,
      WHATSAPP_PHONE_NUMBER_ID: undefined,
      WHATSAPP_ACCESS_TOKEN: undefined,
      WHATSAPP_API_VERSION: undefined,
      WHATSAPP_SALON_NUMBER: undefined,
      WHATSAPP_API_BASE: undefined,
      RESEND_API_BASE: undefined,
      [WHATSAPP_NOTIFICATIONS_FLAG]: undefined,
    },
    async () => {
      const empty = readNotificationsConfig();
      assert.equal(empty.email, null);
      assert.equal(empty.whatsapp, null);
      assert.equal(empty.salonNumber, null);
      assert.equal(empty.whatsappEnabled, false);

      const booking = makeBooking();
      assert.deepEqual(await sendNotificationChannel(empty, "emailSalon", booking), {
        ok: false,
        error: "email_not_configured",
      });
      assert.deepEqual(await sendNotificationChannel(empty, "whatsappCustomer", booking), {
        ok: true,
        skipped: true,
        reason: WHATSAPP_DISABLED_REASON,
      });
      assert.deepEqual(await sendNotificationChannel(empty, "whatsappSalon", booking), {
        ok: true,
        skipped: true,
        reason: WHATSAPP_DISABLED_REASON,
      });
    }
  );

  await withEnv(
    {
      RESEND_API_KEY: undefined,
      BOOKING_FROM_EMAIL: undefined,
      BOOKING_NOTIFY_EMAIL: undefined,
      WHATSAPP_PHONE_NUMBER_ID: undefined,
      WHATSAPP_ACCESS_TOKEN: undefined,
      WHATSAPP_SALON_NUMBER: undefined,
      [WHATSAPP_NOTIFICATIONS_FLAG]: "true",
    },
    async () => {
      const config = readNotificationsConfig();
      assert.equal(config.whatsappEnabled, true);
      const booking = makeBooking();
      assert.deepEqual(await sendNotificationChannel(config, "whatsappCustomer", booking), {
        ok: false,
        error: "whatsapp_not_configured",
      });
      assert.deepEqual(await sendNotificationChannel(config, "whatsappSalon", booking), {
        ok: true,
        skipped: true,
        reason: "salon_whatsapp_skipped",
      });
    }
  );

  await withEnv(
    {
      RESEND_API_KEY: TEST_RESEND_KEY,
      BOOKING_FROM_EMAIL: "bookings@example.test",
      BOOKING_NOTIFY_EMAIL: "salon@example.test",
      WHATSAPP_PHONE_NUMBER_ID: TEST_WHATSAPP_PHONE_ID,
      WHATSAPP_ACCESS_TOKEN: TEST_WHATSAPP_TOKEN,
      WHATSAPP_API_VERSION: "not-a-version/../x",
      WHATSAPP_SALON_NUMBER: "+968 7000 0000",
      [WHATSAPP_NOTIFICATIONS_FLAG]: "true",
    },
    async () => {
      const config = readNotificationsConfig();
      assert.equal(config.whatsappEnabled, true);
      assert.ok(config.email);
      assert.ok(config.whatsapp);
      assert.equal(config.whatsapp.apiVersion, "v27.0");
      assert.equal(config.salonNumber, "96870000000");
      assert.equal(config.whatsapp.salonNumber, "96870000000");
    }
  );

  await withEnv(
    {
      WHATSAPP_PHONE_NUMBER_ID: TEST_WHATSAPP_PHONE_ID,
      WHATSAPP_ACCESS_TOKEN: TEST_WHATSAPP_TOKEN,
      WHATSAPP_API_VERSION: "v26.0",
      WHATSAPP_SALON_NUMBER: undefined,
      [WHATSAPP_NOTIFICATIONS_FLAG]: "true",
    },
    async () => {
      const config = readNotificationsConfig();
      assert.equal(config.whatsappEnabled, true);
      assert.equal(config.whatsapp.apiVersion, "v26.0");
      assert.equal(config.salonNumber, null);
      assert.equal(config.whatsapp.salonNumber, null);
    }
  );

  // Unset, empty, invalid or same-as-sender salon numbers are skipped cleanly.
  for (const value of [undefined, "", "abc", "96871500881", "+968 7150 0881", "00968 7150 0881"]) {
    await withEnv(
      {
        WHATSAPP_PHONE_NUMBER_ID: TEST_WHATSAPP_PHONE_ID,
        WHATSAPP_ACCESS_TOKEN: TEST_WHATSAPP_TOKEN,
        WHATSAPP_SALON_NUMBER: value,
        [WHATSAPP_NOTIFICATIONS_FLAG]: "true",
      },
      async () => {
        const config = readNotificationsConfig();
        assert.equal(config.salonNumber, null, `salon number should be ignored: ${value}`);
        assert.equal(config.whatsapp.salonNumber, null, `whatsapp config should not self-send: ${value}`);
        assert.deepEqual(await sendNotificationChannel(config, "whatsappSalon", makeBooking()), {
          ok: true,
          skipped: true,
          reason: "salon_whatsapp_skipped",
        });
      }
    );
  }
});

test("sends Resend emails and WhatsApp templates through mocked HTTP endpoints", async () => {
  const resend = await startMockResend();
  const whatsapp = await startMockWhatsApp();
  const env = {
    RESEND_API_KEY: TEST_RESEND_KEY,
    BOOKING_FROM_EMAIL: "Bookings <bookings@crystalbeautycenter.com>",
    BOOKING_NOTIFY_EMAIL: "salon@crystalbeautycenter.com",
    RESEND_API_BASE: resend.url,
    WHATSAPP_PHONE_NUMBER_ID: TEST_WHATSAPP_PHONE_ID,
    WHATSAPP_ACCESS_TOKEN: TEST_WHATSAPP_TOKEN,
    WHATSAPP_API_VERSION: undefined,
    WHATSAPP_SALON_NUMBER: "+968 7000 0000",
    WHATSAPP_API_BASE: whatsapp.url,
    [WHATSAPP_NOTIFICATIONS_FLAG]: "true",
  };

  try {
    await withEnv(env, async () => {
      const config = readNotificationsConfig();
      const enBooking = makeBooking();

      assert.deepEqual(await sendNotificationChannel(config, "emailSalon", enBooking), { ok: true });
      assert.deepEqual(await sendNotificationChannel(config, "emailCustomer", enBooking), { ok: true });
      assert.deepEqual(await sendNotificationChannel(config, "whatsappSalon", enBooking), { ok: true });
      assert.deepEqual(await sendNotificationChannel(config, "whatsappCustomer", enBooking), { ok: true });
    });

    assert.equal(resend.requests.length, 2);
    const [salonMail, customerMail] = resend.requests;
    assert.equal(salonMail.url, "/emails");
    assert.equal(salonMail.headers.authorization, `Bearer ${TEST_RESEND_KEY}`);
    assert.equal(salonMail.headers["idempotency-key"], `deposit-email-salon/${REFERENCE}`);
    assert.match(salonMail.headers["content-type"], /application\/json/);
    assert.equal(salonMail.body.from, "Bookings <bookings@crystalbeautycenter.com>");
    assert.deepEqual(salonMail.body.to, ["salon@crystalbeautycenter.com"]);
    assert.match(salonMail.body.subject, /appointment NOT confirmed/);
    assert.ok(salonMail.body.html.includes("<!DOCTYPE html>"));
    assert.ok(salonMail.body.text.includes(REFERENCE));
    assert.ok(!salonMail.rawBody.includes(TEST_RESEND_KEY));

    assert.equal(customerMail.headers["idempotency-key"], `deposit-email-customer/${REFERENCE}`);
    assert.deepEqual(customerMail.body.to, ["aisha@example.com"]);
    assert.match(customerMail.body.subject, /^OMR 10 deposit received \(/);
    for (const [label, mail] of [["salon", salonMail], ["customer", customerMail]]) {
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
    assert.match(customerMail.body.text, /invoice and payment receipt is attached as a PDF/i);
    assert.ok(
      customerMail.body.text.includes(
        "Crystal Beauty Center will contact you on WhatsApp to confirm your final appointment."
      )
    );
    assert.ok(!/NOT confirmed yet/i.test(customerMail.body.text));
    assert.ok(!/Receiving the deposit does not confirm your appointment/i.test(customerMail.body.text));

    assert.equal(whatsapp.requests.length, 2);
    const [salonWhatsApp, customerWhatsApp] = whatsapp.requests;
    assert.equal(salonWhatsApp.url, `/v27.0/${TEST_WHATSAPP_PHONE_ID}/messages`);
    assert.equal(salonWhatsApp.headers.authorization, `Bearer ${TEST_WHATSAPP_TOKEN}`);
    assert.equal(salonWhatsApp.body.template.name, "deposit_salon");
    assert.deepEqual(salonWhatsApp.body.template.language, { code: "en_US" });
    assert.equal(salonWhatsApp.body.to, "96870000000");
    assert.ok(!salonWhatsApp.rawBody.includes(TEST_WHATSAPP_TOKEN));

    assert.equal(customerWhatsApp.body.template.name, "deposit_customer");
    assert.deepEqual(customerWhatsApp.body.template.language, { code: "en_US" });
    assert.equal(customerWhatsApp.body.to, "96871500881");
    assert.deepEqual(
      customerWhatsApp.body.template.components[0].parameters.map((parameter) => parameter.text),
      ["Aisha <Al> & Balushi", REFERENCE]
    );
  } finally {
    await Promise.all([resend.close(), whatsapp.close()]);
  }
});

test("Arabic customer notification uses ar language code in email and WhatsApp", async () => {
  const resend = await startMockResend();
  const whatsapp = await startMockWhatsApp();
  try {
    await withEnv(
      {
        RESEND_API_KEY: TEST_RESEND_KEY,
        BOOKING_FROM_EMAIL: "bookings@example.test",
        BOOKING_NOTIFY_EMAIL: "salon@example.test",
        RESEND_API_BASE: resend.url,
        WHATSAPP_PHONE_NUMBER_ID: TEST_WHATSAPP_PHONE_ID,
        WHATSAPP_ACCESS_TOKEN: TEST_WHATSAPP_TOKEN,
        WHATSAPP_API_VERSION: undefined,
        WHATSAPP_SALON_NUMBER: undefined,
        WHATSAPP_API_BASE: whatsapp.url,
        [WHATSAPP_NOTIFICATIONS_FLAG]: "true",
      },
      async () => {
        const config = readNotificationsConfig();
        const booking = makeBooking({ language: "ar" });
        assert.deepEqual(await sendNotificationChannel(config, "emailCustomer", booking), { ok: true });
        assert.deepEqual(await sendNotificationChannel(config, "whatsappCustomer", booking), { ok: true });
      }
    );

    assert.equal(resend.requests.length, 1);
    assert.match(resend.requests[0].body.subject, /تم استلام عربون 10 ريال عماني/);
    assert.ok(!/غير مؤكد/.test(resend.requests[0].body.subject));
    assert.ok(!/غير مؤكد/.test(resend.requests[0].body.text));
    assert.match(resend.requests[0].body.html, /dir="rtl"/);
    assert.match(resend.requests[0].body.text, /تم إرفاق فاتورة عربون الحجز وإيصال الدفع بصيغة PDF/);
    assert.equal(resend.requests[0].body.attachments?.length, 1);
    assert.equal(whatsapp.requests.length, 1);
    assert.deepEqual(whatsapp.requests[0].body.template.language, { code: "ar" });
  } finally {
    await Promise.all([resend.close(), whatsapp.close()]);
  }
});

test("provider errors return safe codes without throwing or leaking tokens", async () => {
  const resend = await startMockResend();
  const whatsapp = await startMockWhatsApp();
  resend.setResponder(async () => ({
    status: 500,
    body: { message: `provider error with ${TEST_RESEND_KEY}` },
  }));
  whatsapp.setResponder(async () => ({
    status: 400,
    body: { error: { code: 132000, message: `bad template ${TEST_WHATSAPP_TOKEN}` } },
  }));

  try {
    await withEnv(
      {
        RESEND_API_KEY: TEST_RESEND_KEY,
        BOOKING_FROM_EMAIL: "bookings@example.test",
        BOOKING_NOTIFY_EMAIL: "salon@example.test",
        RESEND_API_BASE: resend.url,
        WHATSAPP_PHONE_NUMBER_ID: TEST_WHATSAPP_PHONE_ID,
        WHATSAPP_ACCESS_TOKEN: TEST_WHATSAPP_TOKEN,
        WHATSAPP_SALON_NUMBER: "+968 7000 0000",
        WHATSAPP_API_BASE: whatsapp.url,
        [WHATSAPP_NOTIFICATIONS_FLAG]: "true",
      },
      async () => {
        const config = readNotificationsConfig();
        const booking = makeBooking();
        const emailResult = await sendNotificationChannel(config, "emailSalon", booking);
        const whatsappResult = await sendNotificationChannel(config, "whatsappSalon", booking);
        assert.deepEqual(emailResult, { ok: false, error: "email_http_500" });
        assert.deepEqual(whatsappResult, {
          ok: false,
          error: "whatsapp_http_400_code132000_bad_template",
        });
        assert.ok(!JSON.stringify(emailResult).includes(TEST_RESEND_KEY));
        assert.ok(!JSON.stringify(whatsappResult).includes(TEST_WHATSAPP_TOKEN));
      }
    );
  } finally {
    await Promise.all([resend.close(), whatsapp.close()]);
  }

  // Unreachable endpoints fail gracefully as network errors.
  await withEnv(
    {
      RESEND_API_KEY: TEST_RESEND_KEY,
      BOOKING_FROM_EMAIL: "bookings@example.test",
      BOOKING_NOTIFY_EMAIL: "salon@example.test",
      RESEND_API_BASE: "http://127.0.0.1:1",
      WHATSAPP_PHONE_NUMBER_ID: TEST_WHATSAPP_PHONE_ID,
      WHATSAPP_ACCESS_TOKEN: TEST_WHATSAPP_TOKEN,
      WHATSAPP_API_BASE: "http://127.0.0.1:1",
      [WHATSAPP_NOTIFICATIONS_FLAG]: "true",
    },
    async () => {
      const config = readNotificationsConfig();
      const booking = makeBooking();
      assert.deepEqual(await sendNotificationChannel(config, "emailCustomer", booking), {
        ok: false,
        error: "email_network",
      });
      assert.deepEqual(await sendNotificationChannel(config, "whatsappCustomer", booking), {
        ok: false,
        error: "whatsapp_network",
      });
    }
  );
});

test("WhatsApp is skipped by default even when all WhatsApp credentials are configured", async () => {
  const whatsapp = await startMockWhatsApp();
  try {
    await withEnv(
      {
        [WHATSAPP_NOTIFICATIONS_FLAG]: undefined,
        WHATSAPP_PHONE_NUMBER_ID: TEST_WHATSAPP_PHONE_ID,
        WHATSAPP_ACCESS_TOKEN: TEST_WHATSAPP_TOKEN,
        WHATSAPP_SALON_NUMBER: "+968 7000 0000",
        WHATSAPP_API_BASE: whatsapp.url,
      },
      async () => {
        const config = readNotificationsConfig();
        assert.equal(config.whatsappEnabled, false);
        assert.ok(config.whatsapp, "credentials remain parsed for later re-enablement");

        const booking = makeBooking();
        for (const channel of ["whatsappSalon", "whatsappCustomer"]) {
          assert.deepEqual(await sendNotificationChannel(config, channel, booking), {
            ok: true,
            skipped: true,
            reason: WHATSAPP_DISABLED_REASON,
          });
        }
      }
    );
    assert.equal(whatsapp.requests.length, 0, "Meta must not be called when disabled");
  } finally {
    await whatsapp.close();
  }
});

test("email channels fail without calling Resend when the PDF invoice cannot be generated", async () => {
  const resend = await startMockResend();
  try {
    await withEnv(
      {
        RESEND_API_KEY: TEST_RESEND_KEY,
        BOOKING_FROM_EMAIL: "bookings@example.test",
        BOOKING_NOTIFY_EMAIL: "salon@example.test",
        RESEND_API_BASE: resend.url,
        [WHATSAPP_NOTIFICATIONS_FLAG]: undefined,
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

test("WhatsApp HTTP errors persist sanitized Meta code, subcode and detail without secrets or PII", async () => {
  const whatsapp = await startMockWhatsApp();
  try {
    const booking = makeBooking();
    const details = [
      "Permission denied for",
      booking.customer.phone,
      booking.customer.email,
      booking.customer.fullName,
      TEST_WHATSAPP_TOKEN,
      "https://example.test/private",
    ].join(" ");
    whatsapp.setResponder(async () => ({
      status: 400,
      body: {
        error: {
          code: 10,
          error_subcode: 2593181,
          message: `Application does not have permission for this action ${TEST_WHATSAPP_TOKEN}`,
          error_data: { details },
        },
      },
    }));

    await withEnv(
      {
        WHATSAPP_PHONE_NUMBER_ID: TEST_WHATSAPP_PHONE_ID,
        WHATSAPP_ACCESS_TOKEN: TEST_WHATSAPP_TOKEN,
        WHATSAPP_SALON_NUMBER: "+968 7000 0000",
        WHATSAPP_API_BASE: whatsapp.url,
        [WHATSAPP_NOTIFICATIONS_FLAG]: "true",
      },
      async () => {
        const config = readNotificationsConfig();
        const result = await sendNotificationChannel(config, "whatsappCustomer", booking);
        assert.equal(result.ok, false);
        assert.match(result.error, /^whatsapp_http_400_code10_subcode2593181_[a-z0-9_]+$/);
        assert.ok(result.error.length <= 120);
        for (const secret of [
          TEST_WHATSAPP_TOKEN,
          booking.customer.phone,
          booking.customer.email,
          booking.customer.fullName,
          "example.test",
        ]) {
          assert.ok(!result.error.includes(secret), `error must not contain ${secret}`);
        }
        assert.ok(!result.error.includes("+"));
        assert.ok(!result.error.includes("@"));
      }
    );
  } finally {
    await whatsapp.close();
  }
});
