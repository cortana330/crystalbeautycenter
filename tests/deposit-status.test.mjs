import test from "node:test";
import assert from "node:assert/strict";
import createDepositHandler from "../api/create-deposit.js";
import depositStatusHandler from "../api/deposit-status.js";
import {
  TEST_RESEND_KEY,
  TEST_SECRET,
  invokeHandler,
  startDepositServices,
  startMockResend,
  withEnv,
} from "./helpers.mjs";

const PAID_REFERENCE = "mahva-deposit-1767000000000-abcdef123456";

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
  return {
    thawani: services.thawani,
    redis: services.redis,
    resend,
    env(overrides = {}) {
      return services.env({
        RESEND_API_KEY: TEST_RESEND_KEY,
        BOOKING_FROM_EMAIL: "Bookings <bookings@example.test>",
        BOOKING_NOTIFY_EMAIL: "social.media@maryanagroup.com",
        RESEND_API_BASE: resend.url,
        ...overrides,
      });
    },
    async close() {
      await Promise.all([services.close(), resend.close()]);
    },
  };
}

async function seedPendingBooking(services, formOverrides = {}) {
  let result;
  await withEnv(services.env(), async () => {
    result = await invokeHandler(createDepositHandler, {
      method: "POST",
      path: "/api/create-deposit",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validForm(formOverrides)),
    });
  });
  assert.equal(result.status, 200, "pending booking should be created");
  const reference = result.json.reference;
  const booking = services.redis.getJson(`deposit:booking:${reference}`);
  return { reference, sessionId: booking.sessionId, booking };
}

async function getStatus(services, path, envOverrides = {}) {
  return withEnv(services.env(envOverrides), () =>
    invokeHandler(depositStatusHandler, {
      method: "GET",
      path,
    })
  );
}

function useSession(services, reference, overrides = {}) {
  services.thawani.setSessionResponder(async (record) => ({
    status: 200,
    body: {
      success: true,
      code: 2005,
      description: "Checkout session retrieved",
      data: {
        session_id: record.sessionId,
        client_reference_id: reference,
        payment_status: "paid",
        currency: "OMR",
        total_amount: 10000,
        invoice: "inv_status_123",
        ...overrides,
      },
    },
  }));
}

function assertNoSensitiveData(text, sessionId = "sess_test_123") {
  for (const secret of [
    "aisha@example.com",
    "+96871500881",
    sessionId,
    TEST_SECRET,
    TEST_RESEND_KEY,
  ]) {
    assert.ok(!text.includes(secret), `response must not expose ${secret}`);
  }
}

test("deposit-status validates reference format and returns clean not-found/error responses", async () => {
  const services = await startServices();
  try {
    const methodResult = await withEnv(services.env(), () =>
      invokeHandler(depositStatusHandler, { method: "POST", path: "/api/deposit-status" })
    );
    assert.equal(methodResult.status, 405);
    assert.equal(methodResult.headers.get("allow"), "GET");

    for (const query of [
      "",
      "?ref=",
      `?ref=${encodeURIComponent("mahva-deposit-1-abcdef123456")}`,
      `?ref=${encodeURIComponent("mahva-deposit-1767000000000-ABCDEF123456")}`,
      `?ref=${encodeURIComponent("mahva-deposit-1767000000000-abcdef123456-extra")}`,
      `?ref=${encodeURIComponent("../deposit:booking:mahva-deposit-1767000000000-abcdef123456")}`,
    ]) {
      const result = await getStatus(services, `/api/deposit-status${query}`);
      assert.equal(result.status, 400, query);
      assert.deepEqual(result.json, { status: "invalid" });
      assert.equal(result.headers.get("cache-control"), "no-store");
    }

    const notFound = await getStatus(
      services,
      `/api/deposit-status?ref=${PAID_REFERENCE}`
    );
    assert.equal(notFound.status, 404);
    assert.deepEqual(notFound.json, { status: "not_found" });
    assert.equal(notFound.headers.get("cache-control"), "no-store");
    assert.equal(services.resend.requests.length, 0);

    const storageMissing = await getStatus(
      services,
      `/api/deposit-status?ref=${PAID_REFERENCE}`,
      { UPSTASH_REDIS_REST_URL: undefined, UPSTASH_REDIS_REST_TOKEN: undefined }
    );
    assert.equal(storageMissing.status, 503);
    assert.deepEqual(storageMissing.json, { status: "error" });
  } finally {
    await services.close();
  }
});

test("deposit-status returns sanitized paid data for a stored paid booking without calling Thawani", async () => {
  const services = await startServices();
  const booking = {
    reference: PAID_REFERENCE,
    status: "paid",
    sessionId: "sess_paid_secret_123",
    language: "ar",
    consent: true,
    customer: {
      fullName: "عائشة البلوشي",
      phone: "+96871500881",
      email: "aisha@example.com",
    },
    amountBaisa: 10000,
    currency: "OMR",
    createdAt: "2026-12-31T08:00:00.000Z",
    updatedAt: "2026-12-31T08:12:34.000Z",
    paidAt: "2026-12-31T08:12:34.000Z",
    thawaniInvoice: "inv_paid_777",
    notifications: {
      emailSalon: { status: "sent", attempts: 1 },
      emailCustomer: { status: "sent", attempts: 1 },
      whatsappSalon: { status: "failed", attempts: 2, lastError: "old" },
      whatsappCustomer: { status: "pending", attempts: 0 },
    },
  };
  services.redis.store.set(`deposit:booking:${PAID_REFERENCE}`, JSON.stringify(booking));
  try {
    const result = await getStatus(
      services,
      `/api/deposit-status?ref=${PAID_REFERENCE}`,
      { THAWANI_SECRET_KEY: undefined }
    );
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("cache-control"), "no-store");
    assert.deepEqual(result.json, {
      status: "paid",
      reference: PAID_REFERENCE,
      customerName: "عائشة البلوشي",
      paidAt: "2026-12-31T08:12:34.000Z",
      language: "ar",
      thawaniInvoice: "inv_paid_777",
      thawaniReference: "inv_paid_777",
      emailStatus: { salon: "sent", customer: "sent" },
    });
    assert.deepEqual(Object.keys(result.json).sort(), [
      "customerName",
      "emailStatus",
      "language",
      "paidAt",
      "reference",
      "status",
      "thawaniInvoice",
      "thawaniReference",
    ]);
    assertNoSensitiveData(result.text, "sess_paid_secret_123");
    assert.ok(!("email" in result.json));
    assert.ok(!("phone" in result.json));
    assert.ok(!("sessionId" in result.json));
    assert.ok(!result.text.includes("whatsapp"));
    assert.equal(services.thawani.sessionRequests.length, 0);
    assert.equal(services.resend.requests.length, 0);
  } finally {
    await services.close();
  }
});

test("deposit-status keeps a pending booking pending when the Thawani session is unpaid", async () => {
  const services = await startServices();
  try {
    const { reference, sessionId } = await seedPendingBooking(services);
    useSession(services, reference, { payment_status: "unpaid" });

    const result = await getStatus(services, `/api/deposit-status?ref=${reference}`);
    assert.equal(result.status, 200);
    assert.deepEqual(result.json, { status: "pending", reference });
    assert.equal(result.headers.get("cache-control"), "no-store");
    assertNoSensitiveData(result.text, sessionId);
    assert.equal(services.thawani.sessionRequests.length, 1);
    assert.equal(services.thawani.sessionRequests[0].method, "GET");
    assert.equal(services.thawani.sessionRequests[0].headers["thawani-api-key"], TEST_SECRET);
    assert.equal(services.resend.requests.length, 0);
    const stored = services.redis.getJson(`deposit:booking:${reference}`);
    assert.equal(stored.status, "pending");
    assert.equal(stored.paidAt, null);
  } finally {
    await services.close();
  }
});

test("deposit-status finalizes a paid session server-side and returns idempotent sanitized success data", async () => {
  const services = await startServices();
  try {
    const { reference, sessionId } = await seedPendingBooking(services);
    useSession(services, reference, { invoice: "inv_status_123" });

    const first = await getStatus(services, `/api/deposit-status?ref=${reference}`);
    assert.equal(first.status, 200);
    assert.equal(first.json.status, "paid");
    assert.equal(first.json.reference, reference);
    assert.equal(first.json.customerName, "Aisha Al Balushi");
    assert.equal(first.json.language, "en");
    assert.equal(first.json.thawaniInvoice, "inv_status_123");
    assert.equal(first.json.thawaniReference, "inv_status_123");
    assert.match(first.json.paidAt, /^\d{4}-\d{2}-\d{2}T/);
    assert.deepEqual(first.json.emailStatus, { salon: "sent", customer: "sent" });
    assert.equal(first.headers.get("cache-control"), "no-store");
    assertNoSensitiveData(first.text, sessionId);
    assert.ok(first.text.includes("inv_status_123"));
    assert.ok(!("phone" in first.json) && !("email" in first.json));

    const stored = services.redis.getJson(`deposit:booking:${reference}`);
    assert.equal(stored.status, "paid");
    assert.equal(stored.thawaniInvoice, "inv_status_123");
    assert.ok(stored.paidAt);
    assert.equal(stored.notifications.emailSalon.status, "sent");
    assert.equal(stored.notifications.emailCustomer.status, "sent");
    assert.deepEqual(Object.keys(stored.notifications).sort(), ["emailCustomer", "emailSalon"]);

    assert.equal(services.thawani.sessionRequests.length, 1);
    assert.equal(services.resend.requests.length, 2);
    assert.deepEqual(services.resend.requests.map((request) => request.body.to[0]), [
      "social.media@maryanagroup.com",
      "aisha@example.com",
    ]);
    for (const mail of services.resend.requests) {
      assert.equal(mail.body.attachments?.length, 1);
      const pdf = Buffer.from(mail.body.attachments[0].content, "base64");
      assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
    }

    // A second request for the now-paid booking returns the same data without
    // re-fetching Thawani or resending emails.
    const second = await getStatus(services, `/api/deposit-status?ref=${reference}`);
    assert.equal(second.status, 200);
    assert.deepEqual(second.json, first.json);
    assert.equal(services.thawani.sessionRequests.length, 1);
    assert.equal(services.resend.requests.length, 2);
  } finally {
    await services.close();
  }
});

test("deposit-status reports upstream failure cleanly without marking paid or leaking data", async () => {
  const services = await startServices();
  try {
    const { reference, sessionId } = await seedPendingBooking(services);
    services.thawani.setSessionResponder(async () => ({
      status: 500,
      body: { success: false, code: 5000, description: "upstream private detail aisha@example.com" },
    }));
    const result = await getStatus(services, `/api/deposit-status?ref=${reference}`);
    assert.equal(result.status, 503);
    assert.deepEqual(result.json, { status: "error" });
    assertNoSensitiveData(result.text, sessionId);
    assert.ok(!result.text.includes("upstream private detail"));
    assert.equal(services.resend.requests.length, 0);
    const stored = services.redis.getJson(`deposit:booking:${reference}`);
    assert.equal(stored.status, "pending");
    assert.equal(stored.paidAt, null);
  } finally {
    await services.close();
  }
});
