import test from "node:test";
import assert from "node:assert/strict";
import handler from "../api/create-deposit.js";
import { normalizePhone } from "../api/_lib/validation.js";
import {
  TEST_PUBLIC,
  TEST_SECRET,
  invokeHandler,
  startDepositServices,
  withEnv,
} from "./helpers.mjs";

const GENERIC_ERROR = "We couldn't start the payment right now. Please try again.";

function validBody(overrides = {}) {
  return {
    fullName: "Aisha Al Balushi",
    phone: "71500881",
    email: "Aisha@Example.com",
    consent: true,
    language: "en",
    ...overrides,
  };
}

async function postDeposit(path, body, services, envOverrides = {}) {
  return withEnv(services.env(envOverrides), () =>
    invokeHandler(handler, {
      method: "POST",
      path,
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    })
  );
}

test("creates a fixed OMR 10 session with customer metadata and a pending booking", async () => {
  const services = await startDepositServices();
  try {
    const result = await postDeposit(
      "/api/create-deposit",
      {
        ...validBody(),
        amount: 1,
        price: 1,
        products: [{ name: "Fake", quantity: 1, unit_amount: 1 }],
        client_reference_id: "client-ref",
        branch: "Al Khuwair",
        service: "Facial",
        date: "2026-12-31",
        time: "10:00",
      },
      services
    );

    assert.equal(result.status, 200);
    assert.deepEqual(Object.keys(result.json).sort(), ["checkoutUrl", "reference"]);
    assert.equal(
      result.json.checkoutUrl,
      "https://checkout.thawani.om/pay/sess_test_123?key=pk_test_public"
    );
    assert.match(result.json.reference, /^mahva-deposit-\d+-[0-9a-f]{12}$/);
    assert.equal(result.headers.get("cache-control"), "no-store");
    assert.ok(!result.text.includes(TEST_SECRET), "secret key must never be returned");
    assert.ok(!result.text.includes("71500881"), "customer PII must not be echoed");

    assert.equal(services.thawani.requests.length, 1);
    const upstream = services.thawani.requests[0];
    assert.equal(upstream.method, "POST");
    assert.equal(upstream.url, "/checkout/session");
    assert.equal(upstream.headers["thawani-api-key"], TEST_SECRET);
    assert.equal(upstream.headers["content-type"], "application/json");
    assert.match(upstream.headers["accept"], /application\/json/);
    assert.equal(
      upstream.headers["user-agent"],
      "CrystalBeautyCenter/1.0 (+https://crystalbeautycenter.com)"
    );

    assert.equal(upstream.body.client_reference_id, result.json.reference);
    assert.equal(upstream.body.mode, "payment");
    assert.deepEqual(upstream.body.products, [
      { name: "Mahva Booking Deposit", quantity: 1, unit_amount: 10000 },
    ]);
    assert.equal(
      upstream.body.success_url,
      `https://crystalbeautycenter.com/deposit?payment=success&ref=${result.json.reference}`
    );
    assert.equal(
      upstream.body.cancel_url,
      `https://crystalbeautycenter.com/deposit?payment=cancelled&ref=${result.json.reference}`
    );
    assert.equal(upstream.body.expire_in_minutes, 60);
    assert.deepEqual(upstream.body.metadata, {
      staff: "Mahva",
      purpose: "Advance booking deposit",
      booking_reference: result.json.reference,
      customer_name: "Aisha Al Balushi",
      customer_phone: "+96871500881",
      customer_email: "aisha@example.com",
      language: "en",
      consent: "true",
    });
    assert.deepEqual(Object.keys(upstream.body).sort(), [
      "cancel_url",
      "client_reference_id",
      "expire_in_minutes",
      "metadata",
      "mode",
      "products",
      "success_url",
    ]);
    assert.ok(!upstream.rawBody.includes("Al Khuwair"));
    assert.ok(!upstream.rawBody.includes("2026-12-31"));

    const stored = services.redis.getJson(`deposit:booking:${result.json.reference}`);
    assert.ok(stored, "pending booking should be persisted in Redis");
    assert.equal(stored.reference, result.json.reference);
    assert.equal(stored.status, "pending");
    assert.equal(stored.sessionId, "sess_test_123");
    assert.equal(stored.language, "en");
    assert.equal(stored.consent, true);
    assert.equal(stored.amountBaisa, 10000);
    assert.equal(stored.currency, "OMR");
    assert.deepEqual(stored.customer, {
      fullName: "Aisha Al Balushi",
      phone: "+96871500881",
      email: "aisha@example.com",
    });
    assert.deepEqual(Object.keys(stored.notifications).sort(), [
      "emailCustomer",
      "emailSalon",
    ]);
    for (const flag of Object.values(stored.notifications)) {
      assert.equal(flag.status, "pending");
    }
    assert.equal(
      services.redis.store.get("deposit:session:sess_test_123"),
      result.json.reference
    );

    // Pending booking is written before the Thawani call; the session link after.
    const commands = services.redis.requests.map((request) => request.args[0]);
    assert.equal(commands[0], "SET");
    assert.match(services.redis.requests[0].args[1], /^deposit:booking:mahva-deposit-/);
  } finally {
    await services.close();
  }
});

test("uses a fresh client reference for every submission", async () => {
  const services = await startDepositServices();
  try {
    const [first, second] = await withEnv(services.env(), async () => [
      await invokeHandler(handler, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(validBody()),
      }),
      await invokeHandler(handler, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(validBody()),
      }),
    ]);

    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.notEqual(first.json.reference, second.json.reference);
    assert.equal(services.thawani.requests.length, 2);
    assert.equal(services.thawani.requests[0].body.client_reference_id, first.json.reference);
    assert.equal(services.thawani.requests[1].body.client_reference_id, second.json.reference);
    assert.deepEqual(first.json.checkoutUrl, second.json.checkoutUrl);
  } finally {
    await services.close();
  }
});

test("normalizes Omani local/+968/968/00968 numbers and rejects international or malformed numbers", () => {
  const valid = [
    ["71500881", "+96871500881"],
    ["7150 0881", "+96871500881"],
    ["+968 7150 0881", "+96871500881"],
    ["+96871500881", "+96871500881"],
    ["00968 7150 0881", "+96871500881"],
    ["00968-7150-0881", "+96871500881"],
    ["96871500881", "+96871500881"],
    ["968 7150 0881", "+96871500881"],
    // Other valid 8-digit Omani local numbers (no project-specific mobile-only prefix rule).
    ["24483637", "+96824483637"],
    ["+968 2448 3637", "+96824483637"],
  ];
  for (const [input, expected] of valid) {
    assert.equal(normalizePhone(input), expected, input);
  }

  const invalid = [
    "",
    "   ",
    "12345",
    "071500881",
    "07150088",
    "7150088",
    "715008811",
    "+968 7150 088",
    "+968 7150 08811",
    "+968715008811",
    "968 7150 088",
    "00968 7150 088",
    "++96871500881",
    "abc71500881",
    "+0123456789",
    "+96871500881 ext 1",
    "71500881<script>",
    // International numbers outside Oman are rejected.
    "+971 50 123 4567",
    "00971 50 123 4567",
    "+971501234567",
    "+1 415 555 2671",
    "001 415 555 2671",
    "+44 7911 123456",
    "0044 7911 123456",
    "+974 5555 1234",
  ];
  for (const input of invalid) {
    assert.equal(normalizePhone(input), null, input);
  }
});

test("uses only fixed localized return URLs selected by a validated language, with the booking ref", async () => {
  const services = await startDepositServices();
  const enSuccess = "https://crystalbeautycenter.com/deposit?payment=success";
  const enCancel = "https://crystalbeautycenter.com/deposit?payment=cancelled";
  const arSuccess = "https://crystalbeautycenter.com/ar/deposit?payment=success";
  const arCancel = "https://crystalbeautycenter.com/ar/deposit?payment=cancelled";
  const cases = [
    { path: "/api/create-deposit?lang=ar", bodyLanguage: undefined, expectedLang: "ar", success: arSuccess, cancel: arCancel, productName: "عربون حجز ماهفا" },
    { path: "/api/create-deposit?lang=en", bodyLanguage: undefined, expectedLang: "en", success: enSuccess, cancel: enCancel, productName: "Mahva Booking Deposit" },
    { path: "/api/create-deposit?lang=fr", bodyLanguage: undefined, expectedLang: "en", success: enSuccess, cancel: enCancel, productName: "Mahva Booking Deposit" },
    { path: "/api/create-deposit?lang=AR", bodyLanguage: undefined, expectedLang: "en", success: enSuccess, cancel: enCancel, productName: "Mahva Booking Deposit" },
    { path: "/api/create-deposit?lang=ar&redirect=https://evil.example/steal", bodyLanguage: "fr", expectedLang: "ar", success: arSuccess, cancel: arCancel, productName: "عربون حجز ماهفا" },
    { path: "/api/create-deposit?lang=en&success_url=https://evil.example/", bodyLanguage: "ar", expectedLang: "ar", success: arSuccess, cancel: arCancel, productName: "عربون حجز ماهفا" },
    { path: "/api/create-deposit", bodyLanguage: "ar", expectedLang: "ar", success: arSuccess, cancel: arCancel, productName: "عربون حجز ماهفا" },
    { path: "/api/create-deposit", bodyLanguage: undefined, expectedLang: "en", success: enSuccess, cancel: enCancel, productName: "Mahva Booking Deposit" },
  ];

  try {
    for (const testCase of cases) {
      const result = await postDeposit(
        testCase.path,
        {
          ...validBody(),
          ...(testCase.bodyLanguage ? { language: testCase.bodyLanguage } : { language: undefined }),
          success_url: "https://evil.example/body",
          cancel_url: "https://evil.example/body",
        },
        services
      );
      assert.equal(result.status, 200, testCase.path);
      const upstream = services.thawani.requests[services.thawani.requests.length - 1].body;
      assert.equal(
        upstream.success_url,
        `${testCase.success}&ref=${result.json.reference}`,
        testCase.path
      );
      assert.equal(
        upstream.cancel_url,
        `${testCase.cancel}&ref=${result.json.reference}`,
        testCase.path
      );
      assert.equal(upstream.mode, "payment");
      assert.deepEqual(upstream.products, [
        { name: testCase.productName, quantity: 1, unit_amount: 10000 },
      ]);
      assert.ok(upstream.products[0].name.length < 40, testCase.path);
      assert.equal(upstream.metadata.language, testCase.expectedLang, testCase.path);
      assert.equal(upstream.expire_in_minutes, 60);
      assert.ok(!JSON.stringify(upstream).includes("evil.example"), testCase.path);
      const stored = services.redis.getJson(`deposit:booking:${result.json.reference}`);
      assert.equal(stored.language, testCase.expectedLang, testCase.path);
    }
    assert.equal(services.thawani.requests.length, cases.length);
  } finally {
    await services.close();
  }
});

test("rejects invalid form data with 400 and never creates a payment session", async () => {
  const services = await startDepositServices();
  const invalidBodies = [
    { name: "missing name", body: validBody({ fullName: undefined }) },
    { name: "short name", body: validBody({ fullName: " A " }) },
    { name: "long name", body: validBody({ fullName: "a".repeat(101) }) },
    { name: "control char name", body: validBody({ fullName: "Aisha\nAl" }) },
    { name: "missing phone", body: validBody({ phone: undefined }) },
    { name: "bad phone", body: validBody({ phone: "12345" }) },
    { name: "UAE phone +971", body: validBody({ phone: "+971 50 123 4567" }) },
    { name: "UAE phone 00971", body: validBody({ phone: "00971 50 123 4567" }) },
    { name: "US phone +1", body: validBody({ phone: "+1 415 555 2671" }) },
    { name: "UK phone +44", body: validBody({ phone: "+44 7911 123456" }) },
    { name: "Omani phone too short", body: validBody({ phone: "+968 7150 088" }) },
    { name: "bad email", body: validBody({ email: "not-an-email" }) },
    { name: "long email", body: validBody({ email: `${"a".repeat(250)}@example.com` }) },
    { name: "consent false", body: validBody({ consent: false }) },
    { name: "consent string", body: validBody({ consent: "true" }) },
    { name: "consent missing", body: validBody({ consent: undefined }) },
    { name: "array body", body: [validBody()] },
    { name: "null body", body: null },
  ];

  try {
    for (const testCase of invalidBodies) {
      const result = await postDeposit("/api/create-deposit", testCase.body, services);
      assert.equal(result.status, 400, testCase.name);
      assert.ok(typeof result.json.error === "string" && result.json.error.length > 0, testCase.name);
    }

    for (const rawBody of ["", "not json", '{"fullName":']) {
      const result = await postDeposit("/api/create-deposit", rawBody, services);
      assert.equal(result.status, 400, `raw body: ${rawBody}`);
    }

    const tooLarge = await postDeposit(
      "/api/create-deposit",
      JSON.stringify(validBody({ fullName: "a".repeat(20 * 1024) })),
      services
    );
    assert.equal(tooLarge.status, 413);
    assert.equal(services.thawani.requests.length, 0);
    assert.equal(services.redis.requests.length, 0);
  } finally {
    await services.close();
  }
});

test("returns a clean 503 before payment when Upstash storage is missing or failing", async () => {
  const services = await startDepositServices();
  const missingCases = [
    { name: "missing URL", overrides: { UPSTASH_REDIS_REST_URL: undefined } },
    { name: "missing token", overrides: { UPSTASH_REDIS_REST_TOKEN: undefined } },
    { name: "both missing", overrides: { UPSTASH_REDIS_REST_URL: undefined, UPSTASH_REDIS_REST_TOKEN: undefined } },
  ];
  try {
    for (const testCase of missingCases) {
      const result = await postDeposit(
        "/api/create-deposit",
        validBody(),
        services,
        testCase.overrides
      );
      assert.equal(result.status, 503, testCase.name);
      assert.match(result.json.error, /temporarily unavailable/i);
      assert.ok(!result.text.includes(TEST_SECRET));
      assert.ok(!result.text.includes("test_upstash_token_do_not_leak"));
    }
    assert.equal(services.thawani.requests.length, 0);

    services.redis.setFailing(true);
    const failedWrite = await postDeposit("/api/create-deposit", validBody(), services);
    assert.equal(failedWrite.status, 503);
    assert.match(failedWrite.json.error, /temporarily unavailable/i);
    assert.equal(services.thawani.requests.length, 0);
  } finally {
    await services.close();
  }
});

test("rejects non-POST methods with 405 and never calls Thawani", async () => {
  const services = await startDepositServices();
  try {
    await withEnv(services.env(), async () => {
      for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
        const result = await invokeHandler(handler, { method, path: "/api/create-deposit" });
        assert.equal(result.status, 405, `${method} should be rejected`);
        assert.equal(result.headers.get("allow"), "POST");
        assert.equal(result.json.error, "Method not allowed.");
      }
    });
    assert.equal(services.thawani.requests.length, 0);
  } finally {
    await services.close();
  }
});

test("fails closed with a generic 500 when required Thawani keys are missing", async () => {
  const services = await startDepositServices();
  try {
    const result = await postDeposit("/api/create-deposit", validBody(), services, {
      THAWANI_SECRET_KEY: undefined,
      THAWANI_PUBLIC_KEY: undefined,
    });

    assert.equal(result.status, 500);
    assert.equal(result.json.error, GENERIC_ERROR);
    assert.ok(!result.text.includes(TEST_SECRET));
    assert.equal(services.thawani.requests.length, 0);
  } finally {
    await services.close();
  }
});

test("returns a generic 502 when Thawani rejects, fails, or returns an incomplete session", async () => {
  const services = await startDepositServices();
  const cases = [
    {
      name: "HTTP 500 with upstream detail",
      response: {
        status: 500,
        body: { success: false, code: 5000, description: "upstream secret detail" },
      },
    },
    {
      name: "HTTP 200 with success false",
      response: {
        status: 200,
        body: { success: false, code: 5000, description: "upstream secret detail" },
      },
    },
    {
      name: "HTTP 200 success true without session_id",
      response: { status: 200, body: { success: true, code: 2004, data: {} } },
    },
    {
      name: "HTTP 200 with non-JSON body",
      response: { status: 200, raw: "<html>upstream secret detail</html>" },
    },
  ];

  try {
    for (const testCase of cases) {
      services.thawani.setResponder(async () => testCase.response);
      const result = await postDeposit("/api/create-deposit", validBody(), services);

      assert.equal(result.status, 502, testCase.name);
      assert.equal(result.json.error, GENERIC_ERROR, testCase.name);
      assert.ok(!result.text.includes(TEST_SECRET), testCase.name);
      assert.ok(!result.text.includes("upstream secret detail"), testCase.name);
      assert.ok(!result.text.includes("session_id"), testCase.name);
      assert.deepEqual(Object.keys(result.json), ["error"], testCase.name);
      assert.equal(services.redis.store.size, 0, `${testCase.name}: pending booking cleaned up`);
    }
    assert.equal(services.thawani.requests.length, cases.length);
  } finally {
    await services.close();
  }
});

test("encodes URL values and supports explicit non-production base overrides", async () => {
  const services = await startDepositServices();
  services.thawani.setResponder(async () => ({
    status: 200,
    body: { success: true, code: 2004, data: { session_id: "sess/with?chars" } },
  }));

  try {
    const result = await postDeposit("/api/create-deposit", validBody(), services, {
      THAWANI_PUBLIC_KEY: "pk+test/with?chars",
      THAWANI_CHECKOUT_BASE: "https://checkout.example.test/",
      SITE_URL: "https://preview.example.test/",
    });

    assert.equal(result.status, 200);
    assert.equal(
      result.json.checkoutUrl,
      "https://checkout.example.test/pay/sess%2Fwith%3Fchars?key=pk%2Btest%2Fwith%3Fchars"
    );
    assert.equal(
      services.thawani.requests[0].body.success_url,
      `https://preview.example.test/deposit?payment=success&ref=${result.json.reference}`
    );
    assert.equal(
      services.thawani.requests[0].body.cancel_url,
      `https://preview.example.test/deposit?payment=cancelled&ref=${result.json.reference}`
    );
    assert.equal(TEST_PUBLIC, "pk_test_public");
  } finally {
    await services.close();
  }
});
