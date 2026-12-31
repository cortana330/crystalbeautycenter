import test from "node:test";
import assert from "node:assert/strict";
import createDepositHandler from "../api/create-deposit.js";
import depositInvoiceHandler from "../api/deposit-invoice.js";
import {
  TEST_RESEND_KEY,
  TEST_SECRET,
  invokeHandler,
  startDepositServices,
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
  return {
    thawani: services.thawani,
    redis: services.redis,
    env(overrides = {}) {
      return services.env({
        RESEND_API_KEY: TEST_RESEND_KEY,
        ...overrides,
      });
    },
    async close() {
      await services.close();
    },
  };
}

async function seedBooking(services, paid = false) {
  let result;
  await withEnv(services.env(), async () => {
    result = await invokeHandler(createDepositHandler, {
      method: "POST",
      path: "/api/create-deposit",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validForm()),
    });
  });
  assert.equal(result.status, 200, "booking seed should succeed");
  const reference = result.json.reference;
  if (paid) {
    const key = `deposit:booking:${reference}`;
    const booking = services.redis.getJson(key);
    booking.status = "paid";
    booking.paidAt = "2026-12-31T08:12:34.000Z";
    booking.thawaniInvoice = "inv_12345";
    booking.notifications.emailSalon = { status: "sent", attempts: 1 };
    booking.notifications.emailCustomer = { status: "sent", attempts: 1 };
    services.redis.store.set(key, JSON.stringify(booking));
  }
  return { reference, sessionId: result.json.reference };
}

async function requestInvoice(services, path, method = "GET", envOverrides = {}) {
  return withEnv(services.env(envOverrides), async () => {
    const request = new Request(`http://127.0.0.1${path}`, { method });
    const response = await depositInvoiceHandler.fetch(request);
    const bytes = Buffer.from(await response.arrayBuffer());
    let json = null;
    try {
      json = JSON.parse(bytes.toString("utf8"));
    } catch {
      json = null;
    }
    return {
      status: response.status,
      headers: response.headers,
      bytes,
      text: bytes.toString("utf8"),
      json,
    };
  });
}

test("deposit-invoice returns the generated PDF only for a paid booking", async () => {
  const services = await startServices();
  try {
    const { reference } = await seedBooking(services, true);
    const result = await requestInvoice(
      services,
      `/api/deposit-invoice?ref=${encodeURIComponent(reference)}`
    );
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("content-type"), "application/pdf");
    assert.equal(
      result.headers.get("content-disposition"),
      `attachment; filename="Crystal-Beauty-Center-Deposit-Invoice-${reference}.pdf"`
    );
    assert.equal(result.headers.get("cache-control"), "no-store");
    assert.equal(result.headers.get("x-content-type-options"), "nosniff");
    assert.equal(result.bytes.subarray(0, 5).toString("latin1"), "%PDF-");
    assert.ok(result.bytes.toString("latin1").includes("%%EOF"));
    assert.ok(result.bytes.length > 10000);
    assert.ok(!result.text.includes("aisha@example.com"));
    assert.ok(!result.text.includes("+96871500881"));
  } finally {
    await services.close();
  }
});

test("deposit-invoice refuses pending, missing, invalid and malformed requests without PII", async () => {
  const services = await startServices();
  try {
    const { reference: pendingReference } = await seedBooking(services, false);
    const pending = await requestInvoice(
      services,
      `/api/deposit-invoice?ref=${encodeURIComponent(pendingReference)}`
    );
    assert.equal(pending.status, 404);
    assert.equal(pending.json?.error, "Invoice not available.");
    assert.ok(!pending.text.includes("aisha@example.com"));
    assert.ok(!pending.text.includes("+96871500881"));
    assert.ok(!pending.text.includes(TEST_SECRET));

    const notFound = await requestInvoice(
      services,
      `/api/deposit-invoice?ref=${PAID_REFERENCE}`
    );
    assert.equal(notFound.status, 404);
    assert.equal(notFound.json?.error, "Invoice not available.");

    for (const query of [
      "",
      "?ref=",
      `?ref=${encodeURIComponent("mahva-deposit-1-abcdef123456")}`,
      `?ref=${encodeURIComponent("../deposit:booking:abc")}`,
      `?ref=${encodeURIComponent("mahva-deposit-1767000000000-ABCDEF123456")}`,
    ]) {
      const result = await requestInvoice(services, `/api/deposit-invoice${query}`);
      assert.equal(result.status, 400, query);
      assert.equal(result.json?.error, "Invalid reference.");
    }

    const post = await requestInvoice(
      services,
      `/api/deposit-invoice?ref=${encodeURIComponent(pendingReference)}`,
      "POST"
    );
    assert.equal(post.status, 405);
    assert.equal(post.headers.get("allow"), "GET");

    const storageMissing = await requestInvoice(
      services,
      `/api/deposit-invoice?ref=${PAID_REFERENCE}`,
      "GET",
      { UPSTASH_REDIS_REST_URL: undefined, UPSTASH_REDIS_REST_TOKEN: undefined }
    );
    assert.equal(storageMissing.status, 503);
    assert.equal(storageMissing.json?.error, "Service unavailable.");
  } finally {
    await services.close();
  }
});

test("deposit-invoice sanitizes invoice generation failures", async () => {
  const services = await startServices();
  try {
    const { reference } = await seedBooking(services, true);
    const key = `deposit:booking:${reference}`;
    const booking = services.redis.getJson(key);
    booking.customer.fullName = " ";
    services.redis.store.set(key, JSON.stringify(booking));

    const result = await requestInvoice(
      services,
      `/api/deposit-invoice?ref=${encodeURIComponent(reference)}`
    );
    assert.equal(result.status, 500);
    assert.deepEqual(result.json, { error: "Invoice could not be generated." });
    assert.ok(!result.text.includes("invoice_invalid_booking"));
    assert.ok(!result.text.includes("aisha@example.com"));
  } finally {
    await services.close();
  }
});
