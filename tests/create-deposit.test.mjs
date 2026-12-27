import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  TEST_PUBLIC,
  TEST_SECRET,
  invokeHandler,
  startMockThawani,
  withEnv,
} from "./helpers.mjs";

const require = createRequire(import.meta.url);
const handler = require("../api/create-deposit.js");

const GENERIC_ERROR = "We couldn't start the payment right now. Please try again.";

function baseEnv(mock) {
  return {
    THAWANI_SECRET_KEY: TEST_SECRET,
    THAWANI_PUBLIC_KEY: TEST_PUBLIC,
    THAWANI_API_BASE: mock.url,
    THAWANI_CHECKOUT_BASE: undefined,
    SITE_URL: undefined,
  };
}

test("creates a fixed OMR 10 session and ignores any client-supplied amount", async () => {
  const mock = await startMockThawani();
  try {
    const result = await withEnv(baseEnv(mock), () =>
      invokeHandler(handler, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: 1,
          products: [{ name: "Fake", quantity: 1, unit_amount: 1 }],
          client_reference_id: "client-ref",
        }),
      })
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

    assert.equal(mock.requests.length, 1);
    const upstream = mock.requests[0];
    assert.equal(upstream.method, "POST");
    assert.equal(upstream.url, "/checkout/session");
    assert.equal(upstream.headers["thawani-api-key"], TEST_SECRET);
    assert.equal(upstream.headers["content-type"], "application/json");
    assert.match(upstream.headers["accept"], /application\/json/);
    assert.equal(
      upstream.headers["user-agent"],
      "CrystalBeautyCenter/1.0 (+https://crystalbeautycenter.com)"
    );

    // Production hosts are the defaults when no base override env is present.
    assert.deepEqual(upstream.body, {
      client_reference_id: result.json.reference,
      mode: "payment",
      products: [{ name: "Mahva Booking Deposit", quantity: 1, unit_amount: 10000 }],
      success_url: "https://crystalbeautycenter.com/deposit?payment=success",
      cancel_url: "https://crystalbeautycenter.com/deposit?payment=cancelled",
      metadata: { staff: "Mahva", purpose: "Advance booking deposit" },
      expire_in_minutes: 60,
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
  } finally {
    await mock.close();
  }
});

test("uses a fresh client reference for every click", async () => {
  const mock = await startMockThawani();
  try {
    const [first, second] = await withEnv(baseEnv(mock), async () => [
      await invokeHandler(handler, { method: "POST" }),
      await invokeHandler(handler, { method: "POST" }),
    ]);

    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.notEqual(first.json.reference, second.json.reference);
    assert.equal(mock.requests.length, 2);
    assert.equal(mock.requests[0].body.client_reference_id, first.json.reference);
    assert.equal(mock.requests[1].body.client_reference_id, second.json.reference);
    assert.deepEqual(first.json.checkoutUrl, second.json.checkoutUrl);
  } finally {
    await mock.close();
  }
});

test("uses only fixed localized return URLs selected by a validated lang parameter", async () => {
  const mock = await startMockThawani();
  const enSuccess = "https://crystalbeautycenter.com/deposit?payment=success";
  const enCancel = "https://crystalbeautycenter.com/deposit?payment=cancelled";
  const arSuccess = "https://crystalbeautycenter.com/ar/deposit?payment=success";
  const arCancel = "https://crystalbeautycenter.com/ar/deposit?payment=cancelled";
  const cases = [
    { path: "/api/create-deposit?lang=ar", success: arSuccess, cancel: arCancel, productName: "عربون حجز ماهفا" },
    { path: "/api/create-deposit?lang=en", success: enSuccess, cancel: enCancel, productName: "Mahva Booking Deposit" },
    { path: "/api/create-deposit?lang=fr", success: enSuccess, cancel: enCancel, productName: "Mahva Booking Deposit" },
    { path: "/api/create-deposit?lang=AR", success: enSuccess, cancel: enCancel, productName: "Mahva Booking Deposit" },
    { path: "/api/create-deposit?lang=ar&redirect=https://evil.example/steal", success: arSuccess, cancel: arCancel, productName: "عربون حجز ماهفا" },
    { path: "/api/create-deposit?lang=en&success_url=https://evil.example/", success: enSuccess, cancel: enCancel, productName: "Mahva Booking Deposit" },
    { path: "/api/create-deposit", success: enSuccess, cancel: enCancel, productName: "Mahva Booking Deposit" },
  ];

  try {
    await withEnv(baseEnv(mock), async () => {
      for (const testCase of cases) {
        const result = await invokeHandler(handler, {
          method: "POST",
          path: testCase.path,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            lang: "ar",
            success_url: "https://evil.example/body",
            cancel_url: "https://evil.example/body",
          }),
        });
        assert.equal(result.status, 200, testCase.path);
        const upstream = mock.requests[mock.requests.length - 1].body;
        assert.equal(upstream.success_url, testCase.success, testCase.path);
        assert.equal(upstream.cancel_url, testCase.cancel, testCase.path);
        assert.equal(upstream.mode, "payment");
        assert.deepEqual(upstream.products, [
          { name: testCase.productName, quantity: 1, unit_amount: 10000 },
        ]);
        assert.ok(upstream.products[0].name.length < 40, testCase.path);
        if (testCase.path.includes("lang=ar")) {
          assert.equal(upstream.products[0].name, "عربون حجز ماهفا");
        } else {
          assert.equal(upstream.products[0].name, "Mahva Booking Deposit");
        }
        assert.deepEqual(upstream.metadata, {
          staff: "Mahva",
          purpose: "Advance booking deposit",
        });
        assert.equal(upstream.expire_in_minutes, 60);
        assert.ok(!JSON.stringify(upstream).includes("evil.example"), testCase.path);
      }
    });
    assert.equal(mock.requests.length, cases.length);
  } finally {
    await mock.close();
  }
});

test("rejects non-POST methods with 405 and never calls Thawani", async () => {
  const mock = await startMockThawani();
  try {
    await withEnv(baseEnv(mock), async () => {
      for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
        const result = await invokeHandler(handler, { method });
        assert.equal(result.status, 405, `${method} should be rejected`);
        assert.equal(result.headers.get("allow"), "POST");
        assert.equal(result.json.error, "Method not allowed.");
      }
    });
    assert.equal(mock.requests.length, 0);
  } finally {
    await mock.close();
  }
});

test("fails closed with a generic 500 when required Thawani keys are missing", async () => {
  const mock = await startMockThawani();
  try {
    const result = await withEnv(
      {
        ...baseEnv(mock),
        THAWANI_SECRET_KEY: undefined,
        THAWANI_PUBLIC_KEY: undefined,
      },
      () => invokeHandler(handler, { method: "POST" })
    );

    assert.equal(result.status, 500);
    assert.equal(result.json.error, GENERIC_ERROR);
    assert.ok(!result.text.includes(TEST_SECRET));
    assert.equal(mock.requests.length, 0);
  } finally {
    await mock.close();
  }
});

test("returns a generic 502 when Thawani rejects, fails, or returns an incomplete session", async () => {
  const mock = await startMockThawani();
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
    await withEnv(baseEnv(mock), async () => {
      for (const testCase of cases) {
        mock.setResponder(async () => testCase.response);
        const result = await invokeHandler(handler, { method: "POST" });

        assert.equal(result.status, 502, testCase.name);
        assert.equal(result.json.error, GENERIC_ERROR, testCase.name);
        assert.ok(!result.text.includes(TEST_SECRET), testCase.name);
        assert.ok(!result.text.includes("upstream secret detail"), testCase.name);
        assert.ok(!result.text.includes("session_id"), testCase.name);
        assert.deepEqual(Object.keys(result.json), ["error"], testCase.name);
      }
    });
    assert.equal(mock.requests.length, cases.length);
  } finally {
    await mock.close();
  }
});

test("encodes URL values and supports explicit non-production base overrides", async () => {
  const mock = await startMockThawani();
  mock.setResponder(async () => ({
    status: 200,
    body: { success: true, code: 2004, data: { session_id: "sess/with?chars" } },
  }));

  try {
    const result = await withEnv(
      {
        ...baseEnv(mock),
        THAWANI_PUBLIC_KEY: "pk+test/with?chars",
        THAWANI_CHECKOUT_BASE: "https://checkout.example.test/",
        SITE_URL: "https://preview.example.test/",
      },
      () => invokeHandler(handler, { method: "POST" })
    );

    assert.equal(result.status, 200);
    assert.equal(
      result.json.checkoutUrl,
      "https://checkout.example.test/pay/sess%2Fwith%3Fchars?key=pk%2Btest%2Fwith%3Fchars"
    );
    assert.equal(
      mock.requests[0].body.success_url,
      "https://preview.example.test/deposit?payment=success"
    );
    assert.equal(
      mock.requests[0].body.cancel_url,
      "https://preview.example.test/deposit?payment=cancelled"
    );
  } finally {
    await mock.close();
  }
});
