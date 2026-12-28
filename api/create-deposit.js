/**
 * Creates a fresh Thawani Pay checkout session for the fixed OMR 10
 * advance-booking deposit for Mahva's clients.
 *
 * Vercel Functions web-standard handler: receives a Request and returns a
 * Response. The amount, product, metadata staff/purpose and return URLs are
 * fixed on the server. Customer details are validated, normalised and stored
 * in Upstash Redis as a pending booking before payment starts. The only
 * client-selectable option is the language (`ar` or `en`, default `en`), which
 * maps to a fixed local deposit path. Prices, services, branches, dates and
 * times from the request are ignored.
 */

import { randomBytes } from "node:crypto";
import { readJsonRequest, jsonResponse } from "./_lib/http.js";
import {
  deleteBooking,
  linkSession,
  readRedisConfig,
  saveBooking,
} from "./_lib/redis.js";
import {
  DEPOSIT_AMOUNT_BAISA,
  normalizeLanguage,
  validateDepositForm,
} from "./_lib/validation.js";

const DEFAULT_API_BASE = "https://checkout.thawani.om/api/v1";
const DEFAULT_CHECKOUT_BASE = "https://checkout.thawani.om";
const DEFAULT_SITE_URL = "https://crystalbeautycenter.com";

const SESSION_EXPIRY_MINUTES = 60;
const UPSTREAM_TIMEOUT_MS = 10000;

const GENERIC_ERROR = "We couldn't start the payment right now. Please try again.";
const VALIDATION_ERROR = "Please check your booking details and try again.";
const STORAGE_ERROR = "Booking service is temporarily unavailable. Please try again.";

function normalizeBase(value, fallback) {
  const raw = typeof value === "string" && value.trim() ? value.trim() : fallback;
  return raw.replace(/\/+$/, "");
}

function readConfig() {
  const secretKey = process.env.THAWANI_SECRET_KEY;
  const publicKey = process.env.THAWANI_PUBLIC_KEY;

  if (!secretKey || !publicKey) return null;

  return {
    secretKey,
    publicKey,
    apiBase: normalizeBase(process.env.THAWANI_API_BASE, DEFAULT_API_BASE),
    checkoutBase: normalizeBase(process.env.THAWANI_CHECKOUT_BASE, DEFAULT_CHECKOUT_BASE),
    siteUrl: normalizeBase(process.env.SITE_URL, DEFAULT_SITE_URL),
  };
}

function logFailure(stage, detail) {
  const suffix = detail ? ` (${detail})` : "";
  console.error(`[create-deposit] ${stage}${suffix}`);
}

function safeErrorCode(error) {
  const message = error && typeof error.message === "string" ? error.message : "";
  return /^[a-z0-9_]+$/.test(message) ? message : "unknown_error";
}

function readLanguage(request) {
  try {
    const requestUrl = new URL(request.url);
    return normalizeLanguage(requestUrl.searchParams.get("lang"), "en");
  } catch {
    return "en";
  }
}

function buildMetadata(reference, customer, language) {
  return {
    staff: "Mahva",
    purpose: "Advance booking deposit",
    booking_reference: reference,
    customer_name: customer.fullName,
    customer_phone: customer.phone,
    customer_email: customer.email,
    language,
    consent: customer.consent ? "true" : "false",
  };
}

function buildSessionPayload(config, reference, customer, language) {
  const returnBase = `${config.siteUrl}${language === "ar" ? "/ar/deposit" : "/deposit"}`;
  const productName = language === "ar" ? "عربون حجز ماهفا" : "Mahva Booking Deposit";
  return {
    client_reference_id: reference,
    mode: "payment",
    products: [
      {
        name: productName,
        quantity: 1,
        unit_amount: DEPOSIT_AMOUNT_BAISA,
      },
    ],
    success_url: `${returnBase}?payment=success`,
    cancel_url: `${returnBase}?payment=cancelled`,
    metadata: buildMetadata(reference, customer, language),
    expire_in_minutes: SESSION_EXPIRY_MINUTES,
  };
}

function createPendingBooking(reference, customer, language) {
  const now = new Date().toISOString();
  return {
    reference,
    status: "pending",
    sessionId: null,
    customer: {
      fullName: customer.fullName,
      phone: customer.phone,
      email: customer.email,
    },
    language,
    consent: true,
    amountBaisa: DEPOSIT_AMOUNT_BAISA,
    currency: "OMR",
    createdAt: now,
    updatedAt: now,
    paidAt: null,
    thawaniInvoice: null,
    notifications: {
      emailSalon: { status: "pending", attempts: 0 },
      emailCustomer: { status: "pending", attempts: 0 },
      whatsappSalon: { status: "pending", attempts: 0 },
      whatsappCustomer: { status: "pending", attempts: 0 },
    },
  };
}

async function discardPendingBooking(redis, reference) {
  try {
    await deleteBooking(redis, reference);
  } catch {
    // Best-effort cleanup only.
  }
}

export default {
  async fetch(request) {
    if (request.method !== "POST") {
      return jsonResponse({ error: "Method not allowed." }, 405, { Allow: "POST" });
    }

    const config = readConfig();
    if (!config) {
      logFailure("Payment environment is not configured");
      return jsonResponse({ error: GENERIC_ERROR }, 500);
    }

    // Storage must be available before a checkout session is created, otherwise
    // a verified payment could not be linked to a booking later.
    const redis = readRedisConfig();
    if (!redis) {
      logFailure("Booking storage is not configured");
      return jsonResponse({ error: STORAGE_ERROR }, 503);
    }

    let body;
    try {
      body = await readJsonRequest(request);
    } catch (error) {
      logFailure("Could not read request body", safeErrorCode(error));
      return jsonResponse({ error: VALIDATION_ERROR }, 400);
    }

    if (!body.ok) {
      const status = body.code === "too_large" ? 413 : 400;
      return jsonResponse({ error: VALIDATION_ERROR }, status);
    }

    const validated = validateDepositForm(body.value);
    if (!validated.ok) {
      return jsonResponse({ error: VALIDATION_ERROR }, 400);
    }

    const customer = validated.value;
    const language = normalizeLanguage(customer.language, readLanguage(request));
    const reference = `mahva-deposit-${Date.now()}-${randomBytes(6).toString("hex")}`;
    const booking = createPendingBooking(reference, customer, language);

    try {
      await saveBooking(redis, booking);
    } catch (error) {
      logFailure("Could not persist pending booking", safeErrorCode(error));
      return jsonResponse({ error: STORAGE_ERROR }, 503);
    }

    const sessionPayload = buildSessionPayload(config, reference, customer, language);

    let upstream;
    try {
      upstream = await fetch(`${config.apiBase}/checkout/session`, {
        method: "POST",
        headers: {
          "thawani-api-key": config.secretKey,
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "CrystalBeautyCenter/1.0 (+https://crystalbeautycenter.com)",
        },
        body: JSON.stringify(sessionPayload),
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
    } catch (error) {
      const name = error && error.name ? error.name : "Error";
      logFailure("Thawani request failed", name);
      await discardPendingBooking(redis, reference);
      return jsonResponse({ error: GENERIC_ERROR }, 502);
    }

    let payload = null;
    try {
      payload = await upstream.json();
    } catch {
      logFailure("Thawani response was not JSON", `status=${upstream.status}`);
      await discardPendingBooking(redis, reference);
      return jsonResponse({ error: GENERIC_ERROR }, 502);
    }

    const sessionId = payload && payload.data && payload.data.session_id;
    if (
      !upstream.ok ||
      !payload ||
      payload.success !== true ||
      typeof sessionId !== "string" ||
      !sessionId.trim()
    ) {
      logFailure("Thawani rejected the session", `status=${upstream.status}`);
      await discardPendingBooking(redis, reference);
      return jsonResponse({ error: GENERIC_ERROR }, 502);
    }

    const cleanSessionId = sessionId.trim();
    booking.sessionId = cleanSessionId;
    booking.updatedAt = new Date().toISOString();

    try {
      await saveBooking(redis, booking);
      await linkSession(redis, cleanSessionId, reference);
    } catch (error) {
      logFailure("Could not link Thawani session to booking", safeErrorCode(error));
      await discardPendingBooking(redis, reference);
      return jsonResponse({ error: GENERIC_ERROR }, 502);
    }

    const checkoutUrl =
      `${config.checkoutBase}/pay/${encodeURIComponent(cleanSessionId)}` +
      `?key=${encodeURIComponent(config.publicKey)}`;

    return jsonResponse({ checkoutUrl, reference }, 200);
  },
};
