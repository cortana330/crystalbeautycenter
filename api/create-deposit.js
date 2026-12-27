"use strict";

/**
 * Creates a fresh Thawani Pay checkout session for the fixed OMR 10
 * advance-booking deposit for Mahva's clients.
 *
 * The amount, product and return URLs are fixed on the server. The only
 * client-selectable option is the return language (`?lang=ar` or `?lang=en`,
 * default `en`), which maps to a fixed local deposit path. Any request body
 * sent by the browser is intentionally ignored.
 */

const crypto = require("node:crypto");

const DEFAULT_API_BASE = "https://checkout.thawani.om/api/v1";
const DEFAULT_CHECKOUT_BASE = "https://checkout.thawani.om";
const DEFAULT_SITE_URL = "https://crystalbeautycenter.com";

const DEPOSIT_AMOUNT_BAISA = 10000;
const SESSION_EXPIRY_MINUTES = 60;
const UPSTREAM_TIMEOUT_MS = 10000;

const GENERIC_ERROR = "We couldn't start the payment right now. Please try again.";
const SUPPORTED_LANGUAGES = new Set(["ar", "en"]);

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

function sendJson(res, statusCode, payload, headers = {}) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  for (const [name, value] of Object.entries(headers)) {
    res.setHeader(name, value);
  }
  res.end(JSON.stringify(payload));
}

function logFailure(stage, detail) {
  const suffix = detail ? ` (${detail})` : "";
  console.error(`[create-deposit] ${stage}${suffix}`);
}

function readLanguage(req) {
  try {
    const requestUrl = new URL(req.url || "/", "http://localhost");
    const language = requestUrl.searchParams.get("lang");
    return SUPPORTED_LANGUAGES.has(language) ? language : "en";
  } catch {
    return "en";
  }
}

function buildSessionPayload(config, reference, language) {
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
    metadata: {
      staff: "Mahva",
      purpose: "Advance booking deposit",
    },
    expire_in_minutes: SESSION_EXPIRY_MINUTES,
  };
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    sendJson(
      res,
      405,
      { error: "Method not allowed." },
      { Allow: "POST" }
    );
    return;
  }

  // Drain any request body without reading or trusting it (amount is fixed).
  if (typeof req.resume === "function") req.resume();

  const config = readConfig();
  if (!config) {
    logFailure("Payment environment is not configured");
    sendJson(res, 500, { error: GENERIC_ERROR });
    return;
  }

  const reference = `mahva-deposit-${Date.now()}-${crypto.randomBytes(6).toString("hex")}`;
  const sessionPayload = buildSessionPayload(config, reference, readLanguage(req));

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
    sendJson(res, 502, { error: GENERIC_ERROR });
    return;
  }

  let payload = null;
  try {
    payload = await upstream.json();
  } catch (error) {
    logFailure("Thawani response was not JSON", `status=${upstream.status}`);
    sendJson(res, 502, { error: GENERIC_ERROR });
    return;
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
    sendJson(res, 502, { error: GENERIC_ERROR });
    return;
  }

  const checkoutUrl =
    `${config.checkoutBase}/pay/${encodeURIComponent(sessionId.trim())}` +
    `?key=${encodeURIComponent(config.publicKey)}`;

  sendJson(res, 200, { checkoutUrl, reference });
};
