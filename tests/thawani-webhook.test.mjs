import test from "node:test";
import assert from "node:assert/strict";
import createDepositHandler from "../api/create-deposit.js";
import webhookHandler from "../api/thawani/webhook.js";
import {
  TEST_RESEND_KEY,
  TEST_SECRET,
  TEST_UPSTASH_TOKEN,
  TEST_WEBHOOK_SECRET,
  TEST_WHATSAPP_PHONE_ID,
  TEST_WHATSAPP_TOKEN,
  invokeHandler,
  signThawaniWebhook,
  startDepositServices,
  startMockResend,
  startMockWhatsApp,
  withEnv,
} from "./helpers.mjs";

const TIMESTAMP = "1767000000";
const SESSION_ID = "sess_test_123";

function validForm(overrides = {}) {
  return {
    fullName: "Aisha Al Balushi",
    phone: "71500881",
    email: "aisha@example.com",
    consent: true,
    language: "en",
    ...overrides,
  };
}

async function startServices() {
  const services = await startDepositServices();
  const resend = await startMockResend();
  const whatsapp = await startMockWhatsApp();
  return {
    thawani: services.thawani,
    redis: services.redis,
    resend,
    whatsapp,
    env(overrides = {}) {
      return services.env({
        THAWANI_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
        RESEND_API_KEY: TEST_RESEND_KEY,
        BOOKING_FROM_EMAIL: "Bookings <bookings@example.test>",
        BOOKING_NOTIFY_EMAIL: "salon@example.test",
        RESEND_API_BASE: resend.url,
        WHATSAPP_PHONE_NUMBER_ID: TEST_WHATSAPP_PHONE_ID,
        WHATSAPP_ACCESS_TOKEN: TEST_WHATSAPP_TOKEN,
        WHATSAPP_API_VERSION: undefined,
        WHATSAPP_SALON_NUMBER: undefined,
        WHATSAPP_API_BASE: whatsapp.url,
        WHATSAPP_NOTIFICATIONS_ENABLED: undefined,
        ...overrides,
      });
    },
    async close() {
      await Promise.all([services.close(), resend.close(), whatsapp.close()]);
    },
  };
}

async function seedBooking(services, formOverrides = {}) {
  let result;
  await withEnv(services.env(), async () => {
    result = await invokeHandler(createDepositHandler, {
      method: "POST",
      path: "/api/create-deposit",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validForm(formOverrides)),
    });
  });
  assert.equal(result.status, 200, "seed booking should be created");
  const reference = result.json.reference;
  const sessionId = services.redis.getJson(`deposit:booking:${reference}`).sessionId;
  return { reference, sessionId };
}

function usePaidSession(services, booking, overrides = {}) {
  services.thawani.setSessionResponder(async (record) => ({
    status: 200,
    body: {
      success: true,
      code: 2005,
      description: "Checkout session retrieved",
      data: {
        session_id: record.sessionId,
        client_reference_id: booking.reference,
        payment_status: "paid",
        currency: "OMR",
        total_amount: 10000,
        invoice: "inv_12345",
        metadata: { booking_reference: booking.reference },
        ...overrides,
      },
    },
  }));
}

function eventBody(sessionId, eventType = "checkout.completed", dataOverrides = {}) {
  return JSON.stringify({
    event_type: eventType,
    data: {
      session_id: sessionId,
      payment_status: "paid",
      total_amount: 10000,
      currency: "OMR",
      ...dataOverrides,
    },
  });
}

function assertInvoiceAttachment(email, reference) {
  assert.equal(email.body.attachments?.length, 1, "email must carry the invoice PDF");
  const [attachment] = email.body.attachments;
  assert.equal(
    attachment.filename,
    `Crystal-Beauty-Center-Deposit-Invoice-${reference}.pdf`
  );
  assert.equal(attachment.content_type, "application/pdf");
  const pdf = Buffer.from(attachment.content, "base64");
  assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
  assert.ok(pdf.toString("latin1").includes("%%EOF"));
}

async function sendWebhook(services, rawBody, options = {}) {
  const timestamp = options.timestamp ?? TIMESTAMP;
  const signature =
    options.signature === undefined
      ? signThawaniWebhook(rawBody, timestamp, options.secret ?? TEST_WEBHOOK_SECRET)
      : options.signature;
  const headers = {
    "Content-Type": "application/json",
    ...(options.omitTimestamp ? {} : { "thawani-timestamp": timestamp }),
    ...(options.omitSignature ? {} : { "thawani-signature": signature }),
    ...(options.headers ?? {}),
  };
  return withEnv(options.envOverrides ? services.env(options.envOverrides) : services.env(), () =>
    invokeHandler(webhookHandler, {
      method: options.method ?? "POST",
      path: "/api/thawani/webhook",
      headers,
      body: rawBody,
    })
  );
}

test("webhook rejects invalid signatures, missing config and malformed payloads before processing", async () => {
  const services = await startServices();
  try {
    const raw = eventBody(SESSION_ID);

    const getResult = await sendWebhook(services, raw, { method: "GET" });
    assert.equal(getResult.status, 405);
    assert.equal(getResult.headers.get("allow"), "POST");

    const missingSecret = await sendWebhook(services, raw, {
      envOverrides: { THAWANI_WEBHOOK_SECRET: undefined },
    });
    assert.equal(missingSecret.status, 500);
    assert.ok(!missingSecret.text.includes(TEST_SECRET));

    const invalidSig = await sendWebhook(services, raw, { signature: "0".repeat(64) });
    assert.equal(invalidSig.status, 401);

    const wrongSecret = await sendWebhook(services, raw, { secret: "wrong_secret" });
    assert.equal(wrongSecret.status, 401);

    const missingSignature = await sendWebhook(services, raw, { omitSignature: true });
    assert.equal(missingSignature.status, 401);

    const missingTimestamp = await sendWebhook(services, raw, { omitTimestamp: true });
    assert.equal(missingTimestamp.status, 401);

    // Signing one body and sending slightly different bytes must fail.
    const originalSig = signThawaniWebhook(raw, TIMESTAMP);
    const tampered = raw.replace('"total_amount":10000', '"total_amount":10000 ');
    const tamperedResult = await sendWebhook(services, tampered, { signature: originalSig });
    assert.equal(tamperedResult.status, 401);

    const invalidJson = await sendWebhook(services, "not json");
    assert.equal(invalidJson.status, 400);

    const missingData = await sendWebhook(services, JSON.stringify({ event_type: "checkout.completed" }));
    assert.equal(missingData.status, 400);

    const missingSessionId = await sendWebhook(
      services,
      JSON.stringify({ event_type: "checkout.completed", data: { payment_status: "paid" } })
    );
    assert.equal(missingSessionId.status, 400);

    // Empty bodies are rejected before signature acceptance.
    const emptyBody = await sendWebhook(services, "");
    assert.equal(emptyBody.status, 401);

    assert.equal(services.thawani.sessionRequests.length, 0);
    assert.equal(services.resend.requests.length, 0);
    assert.equal(services.whatsapp.requests.length, 0);
  } finally {
    await services.close();
  }
});

test("webhook ignores unhandled event types with 2xx and no side effects", async () => {
  const services = await startServices();
  try {
    const raw = eventBody("sess_unused", "checkout.created");
    const result = await sendWebhook(services, raw);
    assert.equal(result.status, 200);
    assert.deepEqual(result.json, { received: true, ignored: true });
    assert.equal(services.thawani.sessionRequests.length, 0);
  } finally {
    await services.close();
  }
});

test("webhook returns 503 when Upstash Redis is not configured", async () => {
  const services = await startServices();
  try {
    const raw = eventBody(SESSION_ID);
    const result = await sendWebhook(services, raw, {
      envOverrides: { UPSTASH_REDIS_REST_URL: undefined, UPSTASH_REDIS_REST_TOKEN: undefined },
    });
    assert.equal(result.status, 503);
    assert.match(result.json.error, /temporarily unavailable/i);
    assert.ok(!result.text.includes(TEST_UPSTASH_TOKEN));
    assert.equal(services.thawani.sessionRequests.length, 0);
  } finally {
    await services.close();
  }
});

test("webhook ignores unknown sessions with 200 without calling Thawani or sending notifications", async () => {
  const services = await startServices();
  try {
    const raw = eventBody("sess_does_not_exist");
    const result = await sendWebhook(services, raw);
    assert.equal(result.status, 200);
    assert.deepEqual(result.json, { received: true, ignored: true });
    assert.ok(!result.text.includes(TEST_SECRET));
    assert.ok(!result.text.includes(TEST_UPSTASH_TOKEN));
    assert.equal(services.thawani.sessionRequests.length, 0);
    assert.equal(services.resend.requests.length, 0);
    assert.equal(services.whatsapp.requests.length, 0);
  } finally {
    await services.close();
  }
});

test("webhook still rejects malformed events before ignoring unknown sessions", async () => {
  const services = await startServices();
  try {
    const missingSession = await sendWebhook(
      services,
      JSON.stringify({ event_type: "checkout.completed", data: { payment_status: "paid" } })
    );
    assert.equal(missingSession.status, 400);

    const invalidSignature = await sendWebhook(services, eventBody("sess_does_not_exist"), {
      signature: "0".repeat(64),
    });
    assert.equal(invalidSignature.status, 401);
    assert.equal(services.thawani.sessionRequests.length, 0);
  } finally {
    await services.close();
  }
});

test("webhook refuses unpaid or mismatched sessions and leaves the booking pending", async () => {
  const services = await startServices();
  try {
    const booking = await seedBooking(services);
    const cases = [
      { name: "unpaid", overrides: { payment_status: "unpaid" } },
      { name: "wrong currency", overrides: { currency: "USD" } },
      { name: "wrong amount", overrides: { total_amount: 9999 } },
      { name: "wrong reference", overrides: { client_reference_id: "mahva-deposit-other" } },
      { name: "wrong session id", overrides: { session_id: "sess_other" } },
    ];

    for (const testCase of cases) {
      usePaidSession(services, booking, testCase.overrides);
      const result = await sendWebhook(services, eventBody(booking.sessionId));
      assert.equal(result.status, 409, testCase.name);
      assert.equal(result.json.error, "Payment verification failed.", testCase.name);
      const stored = services.redis.getJson(`deposit:booking:${booking.reference}`);
      assert.equal(stored.status, "pending", testCase.name);
      assert.equal(stored.paidAt, null, testCase.name);
      assert.equal(services.resend.requests.length, 0, `no email for unpaid ${testCase.name}`);
      assert.equal(services.whatsapp.requests.length, 0, `no WhatsApp for unpaid ${testCase.name}`);
    }

    // Upstream failures are non-2xx and do not mark paid.
    services.thawani.setSessionResponder(async () => ({
      status: 500,
      body: { success: false, code: 5000, description: "upstream detail" },
    }));
    const upstreamFailure = await sendWebhook(services, eventBody(booking.sessionId));
    assert.equal(upstreamFailure.status, 502);
    assert.ok(!upstreamFailure.text.includes("upstream detail"));

    services.thawani.setSessionResponder(async (record) => ({
      status: 200,
      body: {
        success: true,
        code: 2005,
        data: {
          session_id: record.sessionId,
          client_reference_id: booking.reference,
          payment_status: "paid",
          currency: "OMR",
          total_amount: 10000,
        },
      },
    }));
    // The session lookup itself must use the secret key and GET method.
    const final = await sendWebhook(services, eventBody(booking.sessionId));
    assert.equal(final.status, 200);
    const lastLookup = services.thawani.sessionRequests.at(-1);
    assert.equal(lastLookup.method, "GET");
    assert.equal(lastLookup.url, `/checkout/session/${booking.sessionId}`);
    assert.equal(lastLookup.headers["thawani-api-key"], TEST_SECRET);
    assert.equal(
      lastLookup.headers["user-agent"],
      "CrystalBeautyCenter/1.0 (+https://crystalbeautycenter.com)"
    );

    assert.equal(services.resend.requests.length, 2);
    assert.equal(services.whatsapp.requests.length, 0, "WhatsApp is disabled by default");
    const stored = services.redis.getJson(`deposit:booking:${booking.reference}`);
    assert.equal(stored.status, "paid");
    assert.equal(stored.notifications.whatsappSalon.status, "skipped");
    assert.equal(stored.notifications.whatsappSalon.skippedReason, "whatsapp_disabled");
    assert.equal(stored.notifications.whatsappCustomer.status, "skipped");
    assert.equal(stored.notifications.whatsappCustomer.skippedReason, "whatsapp_disabled");
  } finally {
    await services.close();
  }
});

test("webhook confirms a paid booking, emails both invoices with WhatsApp skipped by default, and is idempotent on duplicates", async () => {
  const services = await startServices();
  try {
    const booking = await seedBooking(services);
    usePaidSession(services, booking);
    const raw = eventBody(booking.sessionId);

    const first = await sendWebhook(services, raw);
    assert.equal(first.status, 200);
    assert.deepEqual(first.json, { received: true });
    assert.ok(!first.text.includes(TEST_SECRET));
    assert.ok(!first.text.includes(TEST_WHATSAPP_TOKEN));
    assert.ok(!first.text.includes(TEST_RESEND_KEY));
    assert.ok(!first.text.includes("aisha@example.com"));
    assert.ok(!first.text.includes("71500881"));

    assert.equal(services.thawani.sessionRequests.length, 1);
    const lookup = services.thawani.sessionRequests[0];
    assert.equal(lookup.method, "GET");
    assert.equal(lookup.url, `/checkout/session/${booking.sessionId}`);
    assert.equal(lookup.headers["thawani-api-key"], TEST_SECRET);

    const stored = services.redis.getJson(`deposit:booking:${booking.reference}`);
    assert.equal(stored.status, "paid");
    assert.equal(stored.thawaniInvoice, "inv_12345");
    assert.ok(stored.paidAt);
    for (const channel of ["emailSalon", "emailCustomer"]) {
      assert.equal(stored.notifications[channel].status, "sent", channel);
      assert.equal(stored.notifications[channel].attempts, 1, channel);
      assert.ok(stored.notifications[channel].sentAt, channel);
      assert.equal(stored.notifications[channel].lastError, undefined, channel);
    }
    for (const channel of ["whatsappSalon", "whatsappCustomer"]) {
      assert.equal(stored.notifications[channel].status, "skipped", channel);
      assert.equal(stored.notifications[channel].skippedReason, "whatsapp_disabled", channel);
      assert.equal(stored.notifications[channel].attempts, 0, channel);
      assert.ok(stored.notifications[channel].skippedAt, channel);
      assert.equal(stored.notifications[channel].sentAt, undefined, channel);
      assert.equal(stored.notifications[channel].lastError, undefined, channel);
    }

    assert.equal(services.resend.requests.length, 2);
    const [salonEmail, customerEmail] = services.resend.requests;
    assert.deepEqual(salonEmail.body.to, ["salon@example.test"]);
    assert.equal(salonEmail.headers["idempotency-key"], `deposit-email-salon/${booking.reference}`);
    assert.match(salonEmail.body.subject, /appointment NOT confirmed/);
    assertInvoiceAttachment(salonEmail, booking.reference);
    assert.deepEqual(customerEmail.body.to, ["aisha@example.com"]);
    assert.equal(customerEmail.headers["idempotency-key"], `deposit-email-customer/${booking.reference}`);
    assert.match(customerEmail.body.subject, /^OMR 10 deposit received \(/);
    assertInvoiceAttachment(customerEmail, booking.reference);
    assert.match(
      customerEmail.body.text,
      /Crystal Beauty Center will contact you on WhatsApp to confirm your final appointment\./
    );
    assert.ok(!/NOT confirmed yet/i.test(customerEmail.body.text));
    assert.ok(!/Receiving the deposit does not confirm your appointment/i.test(customerEmail.body.text));
    assert.ok(!/NOT confirmed yet/i.test(customerEmail.body.html));

    assert.equal(services.whatsapp.requests.length, 0, "Meta must not be called while disabled");

    // Duplicate delivery: no channel is resent and skipped remains skipped.
    const duplicate = await sendWebhook(services, raw);
    assert.equal(duplicate.status, 200);
    assert.deepEqual(duplicate.json, { received: true });
    assert.equal(services.resend.requests.length, 2);
    assert.equal(services.whatsapp.requests.length, 0);
    const afterDuplicate = services.redis.getJson(`deposit:booking:${booking.reference}`);
    for (const channel of ["emailSalon", "emailCustomer"]) {
      assert.equal(afterDuplicate.notifications[channel].attempts, 1, channel);
    }
    for (const channel of ["whatsappSalon", "whatsappCustomer"]) {
      assert.equal(afterDuplicate.notifications[channel].status, "skipped", channel);
      assert.equal(afterDuplicate.notifications[channel].skippedReason, "whatsapp_disabled", channel);
      assert.equal(afterDuplicate.notifications[channel].attempts, 0, channel);
    }
  } finally {
    await services.close();
  }
});

test("webhook retries only failed channels and never resends successful ones", async () => {
  const services = await startServices();
  try {
    const booking = await seedBooking(services, { language: "ar" });
    usePaidSession(services, booking);

    let failCustomerEmail = true;
    let failSalonWhatsApp = true;
    services.resend.setResponder(async (record) => {
      if (failCustomerEmail && record.body.to[0] === "aisha@example.com") {
        return { status: 500, body: { message: "mock resend failure" } };
      }
      return { status: 200, body: { id: "email_ok" } };
    });
    services.whatsapp.setResponder(async (record) => {
      if (
        failSalonWhatsApp &&
        record.body.to === "96870000000" &&
        record.body.template.name === "deposit_salon"
      ) {
        return {
          status: 400,
          body: {
            error: {
              code: 10,
              error_subcode: 2593181,
              message: `mock meta failure ${TEST_WHATSAPP_TOKEN}`,
              error_data: {
                details: `Blocked aisha@example.com +96871500881 Aisha Al Balushi ${TEST_WHATSAPP_TOKEN}`,
              },
            },
          },
        };
      }
      return { status: 200, body: { messages: [{ id: "wamid.ok" }] } };
    });

    const raw = eventBody(booking.sessionId);
    const retryEnv = {
      WHATSAPP_NOTIFICATIONS_ENABLED: "true",
      WHATSAPP_SALON_NUMBER: "+968 7000 0000",
    };
    const first = await sendWebhook(services, raw, { envOverrides: retryEnv });
    assert.equal(first.status, 502);
    assert.match(first.json.error, /incomplete/i);
    assert.ok(!first.text.includes("aisha@example.com"));
    assert.ok(!first.text.includes(TEST_WHATSAPP_TOKEN));
    assert.ok(!first.text.includes(TEST_RESEND_KEY));

    // Every channel was attempted once: Meta failures did not stop email and
    // the customer email failure did not stop later channels.
    assert.equal(services.resend.requests.length, 2);
    assert.equal(services.whatsapp.requests.length, 2);
    assert.deepEqual(
      services.whatsapp.requests.map((request) => request.body.template.name),
      ["deposit_salon", "deposit_customer"]
    );

    const afterFirst = services.redis.getJson(`deposit:booking:${booking.reference}`);
    assert.equal(afterFirst.status, "paid");
    assert.equal(afterFirst.notifications.emailSalon.status, "sent");
    assert.equal(afterFirst.notifications.emailSalon.attempts, 1);
    assert.equal(afterFirst.notifications.emailCustomer.status, "failed");
    assert.equal(afterFirst.notifications.emailCustomer.attempts, 1);
    assert.equal(afterFirst.notifications.emailCustomer.lastError, "email_http_500");
    assert.equal(afterFirst.notifications.whatsappSalon.status, "failed");
    assert.equal(afterFirst.notifications.whatsappSalon.attempts, 1);
    assert.match(
      afterFirst.notifications.whatsappSalon.lastError,
      /^whatsapp_http_400_code10_subcode2593181_blocked$/
    );
    for (const secret of [
      TEST_WHATSAPP_TOKEN,
      "aisha@example.com",
      "+96871500881",
      "Aisha Al Balushi",
    ]) {
      assert.ok(
        !afterFirst.notifications.whatsappSalon.lastError.includes(secret),
        "stored WhatsApp error must not contain secrets or customer PII"
      );
      assert.ok(!first.text.includes(secret), "webhook response must not contain secrets or PII");
    }
    assert.equal(afterFirst.notifications.whatsappCustomer.status, "sent");
    assert.equal(afterFirst.notifications.whatsappCustomer.attempts, 1);

    // Retry succeeds; only failed channels are attempted again.
    failCustomerEmail = false;
    failSalonWhatsApp = false;
    const second = await sendWebhook(services, raw, { envOverrides: retryEnv });
    assert.equal(second.status, 200);
    assert.deepEqual(second.json, { received: true });

    assert.equal(services.resend.requests.length, 3);
    assert.deepEqual(
      services.resend.requests.map((request) => request.body.to[0]),
      ["salon@example.test", "aisha@example.com", "aisha@example.com"]
    );
    // Every email attempt, including the retry, still carries the PDF invoice.
    assertInvoiceAttachment(services.resend.requests[0], booking.reference);
    assertInvoiceAttachment(services.resend.requests[2], booking.reference);
    // Retried email reuses the same idempotency key.
    assert.equal(
      services.resend.requests[2].headers["idempotency-key"],
      `deposit-email-customer/${booking.reference}`
    );
    // Customer email was already failed, so the second send is Arabic.
    assert.match(services.resend.requests[2].body.subject, /تم استلام عربون 10 ريال عماني/);
    assert.ok(!/غير مؤكد/.test(services.resend.requests[2].body.text));

    assert.equal(services.whatsapp.requests.length, 3);
    assert.deepEqual(
      services.whatsapp.requests.map((request) => `${request.body.template.name}:${request.body.template.language.code}`),
      ["deposit_salon:en_US", "deposit_customer:ar", "deposit_salon:en_US"]
    );

    const afterSecond = services.redis.getJson(`deposit:booking:${booking.reference}`);
    assert.equal(afterSecond.notifications.emailSalon.status, "sent");
    assert.equal(afterSecond.notifications.emailSalon.attempts, 1);
    assert.equal(afterSecond.notifications.emailCustomer.status, "sent");
    assert.equal(afterSecond.notifications.emailCustomer.attempts, 2);
    assert.equal(afterSecond.notifications.emailCustomer.lastError, undefined);
    assert.equal(afterSecond.notifications.whatsappSalon.status, "sent");
    assert.equal(afterSecond.notifications.whatsappSalon.attempts, 2);
    assert.equal(afterSecond.notifications.whatsappSalon.lastError, undefined);
    assert.equal(afterSecond.notifications.whatsappCustomer.status, "sent");
    assert.equal(afterSecond.notifications.whatsappCustomer.attempts, 1);

    // Third delivery is a no-op success.
    const third = await sendWebhook(services, raw, { envOverrides: retryEnv });
    assert.equal(third.status, 200);
    assert.equal(services.resend.requests.length, 3);
    assert.equal(services.whatsapp.requests.length, 3);
  } finally {
    await services.close();
  }
});

test("webhook returns non-2xx when notification providers are not configured and retries once available", async () => {
  const services = await startServices();
  try {
    const booking = await seedBooking(services);
    usePaidSession(services, booking);
    const envMissing = {
      RESEND_API_KEY: undefined,
      BOOKING_FROM_EMAIL: undefined,
      BOOKING_NOTIFY_EMAIL: undefined,
      WHATSAPP_PHONE_NUMBER_ID: undefined,
      WHATSAPP_ACCESS_TOKEN: undefined,
      WHATSAPP_SALON_NUMBER: "+968 7000 0000",
    };

    const first = await sendWebhook(services, eventBody(booking.sessionId), {
      envOverrides: envMissing,
    });
    assert.equal(first.status, 502);
    const stored = services.redis.getJson(`deposit:booking:${booking.reference}`);
    assert.equal(stored.status, "paid");
    for (const channel of ["emailSalon", "emailCustomer"]) {
      assert.equal(stored.notifications[channel].status, "failed", channel);
      assert.equal(stored.notifications[channel].lastError, "email_not_configured", channel);
    }
    for (const channel of ["whatsappSalon", "whatsappCustomer"]) {
      assert.equal(stored.notifications[channel].status, "skipped", channel);
      assert.equal(stored.notifications[channel].skippedReason, "whatsapp_disabled", channel);
      assert.equal(stored.notifications[channel].attempts, 0, channel);
    }
    assert.equal(services.resend.requests.length, 0);
    assert.equal(services.whatsapp.requests.length, 0);

    const retry = await sendWebhook(services, eventBody(booking.sessionId), {
      envOverrides: { WHATSAPP_SALON_NUMBER: "+968 7000 0000" },
    });
    assert.equal(retry.status, 200);
    assert.equal(services.resend.requests.length, 2);
    assertInvoiceAttachment(services.resend.requests[0], booking.reference);
    assertInvoiceAttachment(services.resend.requests[1], booking.reference);
    assert.equal(services.whatsapp.requests.length, 0);
  } finally {
    await services.close();
  }
});

test("webhook fails WhatsApp channels only when explicitly enabled and credentials are missing", async () => {
  const services = await startServices();
  try {
    const booking = await seedBooking(services);
    usePaidSession(services, booking);
    const raw = eventBody(booking.sessionId);
    const missingWhatsApp = {
      WHATSAPP_NOTIFICATIONS_ENABLED: "true",
      WHATSAPP_PHONE_NUMBER_ID: undefined,
      WHATSAPP_ACCESS_TOKEN: undefined,
      WHATSAPP_SALON_NUMBER: "+968 7000 0000",
    };

    const first = await sendWebhook(services, raw, { envOverrides: missingWhatsApp });
    assert.equal(first.status, 502);
    const stored = services.redis.getJson(`deposit:booking:${booking.reference}`);
    assert.equal(stored.notifications.emailSalon.status, "sent");
    assert.equal(stored.notifications.emailCustomer.status, "sent");
    assert.equal(stored.notifications.whatsappSalon.status, "failed");
    assert.equal(stored.notifications.whatsappSalon.lastError, "whatsapp_not_configured");
    assert.equal(stored.notifications.whatsappCustomer.status, "failed");
    assert.equal(stored.notifications.whatsappCustomer.lastError, "whatsapp_not_configured");
    assert.equal(services.resend.requests.length, 2);
    assert.equal(services.whatsapp.requests.length, 0);

    const retry = await sendWebhook(services, raw, {
      envOverrides: {
        WHATSAPP_NOTIFICATIONS_ENABLED: "true",
        WHATSAPP_SALON_NUMBER: "+968 7000 0000",
      },
    });
    assert.equal(retry.status, 200);
    assert.equal(services.resend.requests.length, 2, "already-sent emails are not resent");
    assert.equal(services.whatsapp.requests.length, 2);
    const afterRetry = services.redis.getJson(`deposit:booking:${booking.reference}`);
    assert.equal(afterRetry.notifications.whatsappSalon.status, "sent");
    assert.equal(afterRetry.notifications.whatsappSalon.attempts, 2);
    assert.equal(afterRetry.notifications.whatsappCustomer.status, "sent");
    assert.equal(afterRetry.notifications.whatsappCustomer.attempts, 2);
  } finally {
    await services.close();
  }
});

test("webhook skips salon WhatsApp when WHATSAPP_SALON_NUMBER is unset and keeps email salon alert", async () => {
  const services = await startServices();
  try {
    const booking = await seedBooking(services);
    usePaidSession(services, booking);
    const raw = eventBody(booking.sessionId);

    const result = await sendWebhook(services, raw, {
      envOverrides: { WHATSAPP_NOTIFICATIONS_ENABLED: "true" },
    });
    assert.equal(result.status, 200);
    assert.deepEqual(result.json, { received: true });
    assert.equal(services.resend.requests.length, 2, "salon and customer emails both sent");
    assert.equal(services.resend.requests[0].body.to[0], "salon@example.test");
    assert.match(services.resend.requests[0].body.subject, /appointment NOT confirmed/);
    assert.equal(services.whatsapp.requests.length, 1, "only customer WhatsApp sent");
    assert.equal(services.whatsapp.requests[0].body.template.name, "deposit_customer");

    const stored = services.redis.getJson(`deposit:booking:${booking.reference}`);
    assert.equal(stored.notifications.emailSalon.status, "sent");
    assert.equal(stored.notifications.whatsappSalon.status, "skipped");
    assert.equal(stored.notifications.whatsappSalon.skippedReason, "salon_whatsapp_skipped");
    assert.equal(stored.notifications.whatsappSalon.attempts, 0);
    assert.equal(stored.notifications.whatsappSalon.lastError, undefined);

    // A retry does not attempt the skipped self-send and does not resend others.
    const duplicate = await sendWebhook(services, raw, {
      envOverrides: { WHATSAPP_NOTIFICATIONS_ENABLED: "true" },
    });
    assert.equal(duplicate.status, 200);
    assert.equal(services.resend.requests.length, 2);
    assert.equal(services.whatsapp.requests.length, 1);
  } finally {
    await services.close();
  }
});

test("webhook skips salon WhatsApp when WHATSAPP_SALON_NUMBER equals the sender number", async () => {
  const services = await startServices();
  try {
    const booking = await seedBooking(services);
    usePaidSession(services, booking);
    const raw = eventBody(booking.sessionId);
    const sameSenderEnv = {
      WHATSAPP_NOTIFICATIONS_ENABLED: "true",
      WHATSAPP_SALON_NUMBER: "+968 7150 0881",
    };

    const result = await sendWebhook(services, raw, { envOverrides: sameSenderEnv });
    assert.equal(result.status, 200);
    assert.deepEqual(result.json, { received: true });
    assert.equal(services.resend.requests.length, 2);
    assert.equal(services.whatsapp.requests.length, 1);
    assert.equal(services.whatsapp.requests[0].body.template.name, "deposit_customer");

    const stored = services.redis.getJson(`deposit:booking:${booking.reference}`);
    assert.equal(stored.notifications.emailSalon.status, "sent");
    assert.equal(stored.notifications.whatsappSalon.status, "skipped");
    assert.equal(stored.notifications.whatsappSalon.skippedReason, "salon_whatsapp_skipped");
    assert.equal(stored.notifications.whatsappSalon.attempts, 0);
  } finally {
    await services.close();
  }
});
