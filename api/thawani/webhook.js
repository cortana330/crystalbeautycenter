"use strict";

/**
 * Thawani Pay webhook: /api/thawani/webhook
 *
 * Security and processing rules:
 * 1. Verify the official Thawani HMAC-SHA256 signature over the raw body and
 *    timestamp (`thawani-signature`, `thawani-timestamp`) before reading JSON.
 * 2. Never trust the webhook payload or redirect query as payment proof.
 *    Re-fetch the session from Thawani and require payment_status "paid",
 *    currency "OMR", total_amount 10000 baisa (OMR 10) and a matching
 *    client_reference_id / session_id / stored booking.
 * 3. Store paid status and per-channel notification flags in Upstash Redis.
 *    Retries skip channels already marked sent and retry only failed channels.
 * 4. Return 2xx only after every channel succeeded (or was already sent).
 */

const crypto = require("node:crypto");
const {
  BodyError,
  readRawBody,
  sendJson,
} = require("../_lib/http");
const {
  acquireLock,
  getBooking,
  getBookingReferenceBySession,
  readRedisConfig,
  releaseLock,
  saveBooking,
} = require("../_lib/redis");
const {
  NOTIFICATION_CHANNELS,
  readNotificationsConfig,
  sendNotificationChannel,
} = require("../_lib/notifications");
const { DEPOSIT_AMOUNT_BAISA } = require("../_lib/validation");

const DEFAULT_API_BASE = "https://checkout.thawani.om/api/v1";
const UPSTREAM_TIMEOUT_MS = 10000;
const MAX_WEBHOOK_BYTES = 256 * 1024;
const HANDLED_EVENTS = new Set(["checkout.completed", "checkout.paid"]);
const USER_AGENT = "CrystalBeautyCenter/1.0 (+https://crystalbeautycenter.com)";

const GENERIC_ERROR = "Webhook could not be processed.";
const STORAGE_ERROR = "Booking service is temporarily unavailable.";
const VERIFICATION_ERROR = "Payment verification failed.";

function normalizeBase(value, fallback) {
  const raw = typeof value === "string" && value.trim() ? value.trim() : fallback;
  return raw.replace(/\/+$/, "");
}

function readConfig() {
  const secretKey = process.env.THAWANI_SECRET_KEY;
  const webhookSecret = process.env.THAWANI_WEBHOOK_SECRET;
  if (!secretKey || !webhookSecret) return null;
  return {
    secretKey,
    webhookSecret,
    apiBase: normalizeBase(process.env.THAWANI_API_BASE, DEFAULT_API_BASE),
  };
}

function headerValue(req, name) {
  const value = req.headers ? req.headers[name] : undefined;
  if (Array.isArray(value)) return typeof value[0] === "string" ? value[0] : "";
  return typeof value === "string" ? value : "";
}

function verifySignature(rawBody, timestamp, signature, secret) {
  if (!rawBody || !timestamp || !signature || !secret) return false;
  if (!/^\d{1,20}$/.test(timestamp)) return false;
  const provided = signature.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(provided)) return false;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${rawBody}-${timestamp}`, "utf8")
    .digest("hex");
  const expectedBuffer = Buffer.from(expected, "utf8");
  const providedBuffer = Buffer.from(provided, "utf8");
  return (
    expectedBuffer.length === providedBuffer.length &&
    crypto.timingSafeEqual(expectedBuffer, providedBuffer)
  );
}

function safeErrorCode(error) {
  const message = error && typeof error.message === "string" ? error.message : "";
  return /^[a-z0-9_]+$/.test(message) ? message : "unknown_error";
}

function logFailure(stage, detail) {
  const suffix = detail ? ` (${detail})` : "";
  console.error(`[thawani-webhook] ${stage}${suffix}`);
}

async function fetchThawaniSession(config, sessionId) {
  let response;
  try {
    response = await fetch(
      `${config.apiBase}/checkout/session/${encodeURIComponent(sessionId)}`,
      {
        method: "GET",
        headers: {
          "thawani-api-key": config.secretKey,
          Accept: "application/json",
          "User-Agent": USER_AGENT,
        },
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      }
    );
  } catch (error) {
    logFailure("Thawani session request failed", error && error.name ? error.name : "Error");
    return null;
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    logFailure("Thawani session response was not JSON", `status=${response.status}`);
    return null;
  }

  if (
    !response.ok ||
    !payload ||
    payload.success !== true ||
    !payload.data ||
    typeof payload.data !== "object"
  ) {
    logFailure("Thawani rejected the session lookup", `status=${response.status}`);
    return null;
  }

  return payload.data;
}

function verifyPaidSession(session, sessionId, booking) {
  if (!session || typeof session !== "object") return "missing_session";
  if (session.payment_status !== "paid") return "not_paid";
  if (session.currency !== "OMR") return "currency_mismatch";
  if (session.total_amount !== DEPOSIT_AMOUNT_BAISA) return "amount_mismatch";
  if (session.session_id !== sessionId) return "session_mismatch";
  if (session.client_reference_id !== booking.reference) return "reference_mismatch";
  if (booking.sessionId !== sessionId) return "booking_session_mismatch";
  return null;
}

function isValidBooking(booking, reference) {
  if (!booking || typeof booking !== "object" || Array.isArray(booking)) return false;
  if (booking.reference !== reference) return false;
  if (booking.consent !== true) return false;
  if (!booking.customer || typeof booking.customer !== "object") return false;
  for (const field of ["fullName", "phone", "email"]) {
    if (typeof booking.customer[field] !== "string" || !booking.customer[field].trim()) {
      return false;
    }
  }
  if (typeof booking.sessionId !== "string" || !booking.sessionId) return false;
  return true;
}

function ensureNotificationFlags(booking) {
  if (!booking.notifications || typeof booking.notifications !== "object") {
    booking.notifications = {};
  }
  let changed = false;
  for (const channel of NOTIFICATION_CHANNELS) {
    const flag = booking.notifications[channel];
    if (!flag || typeof flag !== "object") {
      booking.notifications[channel] = { status: "pending", attempts: 0 };
      changed = true;
    }
  }
  return changed;
}

async function persistBooking(redis, booking) {
  try {
    await saveBooking(redis, booking);
    return true;
  } catch {
    // One quick retry; per-channel flags must reach storage so a retry does
    // not resend an already-successful notification.
    try {
      await saveBooking(redis, booking);
      return true;
    } catch (error) {
      logFailure("Could not persist booking", safeErrorCode(error));
      return false;
    }
  }
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "Method not allowed." }, { Allow: "POST" });
    return;
  }

  let rawBody;
  try {
    rawBody = await readRawBody(req, MAX_WEBHOOK_BYTES);
  } catch (error) {
    if (error instanceof BodyError) {
      sendJson(res, 413, { error: GENERIC_ERROR });
      return;
    }
    logFailure("Could not read raw body", safeErrorCode(error));
    sendJson(res, 400, { error: GENERIC_ERROR });
    return;
  }

  const config = readConfig();
  if (!config) {
    logFailure("Webhook or Thawani environment is not configured");
    sendJson(res, 500, { error: GENERIC_ERROR });
    return;
  }

  const timestamp = headerValue(req, "thawani-timestamp").trim();
  const signature = headerValue(req, "thawani-signature");
  if (!verifySignature(rawBody, timestamp, signature, config.webhookSecret)) {
    logFailure("Rejected webhook with invalid signature");
    sendJson(res, 401, { error: "Invalid signature." });
    return;
  }

  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    sendJson(res, 400, { error: "Invalid JSON." });
    return;
  }

  if (
    !event ||
    typeof event !== "object" ||
    Array.isArray(event) ||
    typeof event.event_type !== "string" ||
    !event.data ||
    typeof event.data !== "object" ||
    Array.isArray(event.data)
  ) {
    sendJson(res, 400, { error: "Invalid event payload." });
    return;
  }

  if (!HANDLED_EVENTS.has(event.event_type)) {
    sendJson(res, 200, { received: true, ignored: true });
    return;
  }

  const sessionId =
    typeof event.data.session_id === "string" ? event.data.session_id.trim() : "";
  if (!sessionId || sessionId.length > 256) {
    sendJson(res, 400, { error: "Invalid event payload." });
    return;
  }

  const redis = readRedisConfig();
  if (!redis) {
    logFailure("Booking storage is not configured");
    sendJson(res, 503, { error: STORAGE_ERROR });
    return;
  }

  let reference;
  let booking;
  try {
    reference = await getBookingReferenceBySession(redis, sessionId);
    if (!reference) {
      logFailure("No booking linked to Thawani session");
      sendJson(res, 404, { error: VERIFICATION_ERROR });
      return;
    }
    booking = await getBooking(redis, reference);
  } catch (error) {
    logFailure("Could not load booking", safeErrorCode(error));
    sendJson(res, 503, { error: STORAGE_ERROR });
    return;
  }

  if (!isValidBooking(booking, reference)) {
    logFailure("Stored booking record is invalid");
    sendJson(res, 409, { error: VERIFICATION_ERROR });
    return;
  }

  const lockToken = crypto.randomBytes(16).toString("hex");
  let locked = false;
  try {
    locked = await acquireLock(redis, reference, lockToken);
  } catch (error) {
    logFailure("Could not acquire processing lock", safeErrorCode(error));
    sendJson(res, 503, { error: STORAGE_ERROR });
    return;
  }
  if (!locked) {
    logFailure("Duplicate webhook is already being processed");
    sendJson(res, 503, { error: STORAGE_ERROR }, { "Retry-After": "5" });
    return;
  }

  try {
    const session = await fetchThawaniSession(config, sessionId);
    if (!session) {
      sendJson(res, 502, { error: VERIFICATION_ERROR });
      return;
    }

    const rejection = verifyPaidSession(session, sessionId, booking);
    if (rejection) {
      logFailure("Session verification rejected", rejection);
      sendJson(res, 409, { error: VERIFICATION_ERROR });
      return;
    }

    const now = new Date().toISOString();
    let bookingChanged = false;

    if (booking.status !== "paid") {
      booking.status = "paid";
      booking.paidAt = booking.paidAt || now;
      if (session.invoice !== undefined && session.invoice !== null) {
        booking.thawaniInvoice = String(session.invoice);
      }
      bookingChanged = true;
    }
    if (ensureNotificationFlags(booking)) bookingChanged = true;

    if (bookingChanged) {
      booking.updatedAt = now;
      if (!(await persistBooking(redis, booking))) {
        sendJson(res, 503, { error: STORAGE_ERROR });
        return;
      }
    }

    const notificationConfig = readNotificationsConfig();
    const failedChannels = [];

    for (const channel of NOTIFICATION_CHANNELS) {
      const flag = booking.notifications[channel];
      if (flag.status === "sent") continue;

      const result = await sendNotificationChannel(notificationConfig, channel, booking);
      flag.attempts = Number.isInteger(flag.attempts) ? flag.attempts + 1 : 1;
      flag.lastAttemptAt = new Date().toISOString();

      if (result.ok) {
        flag.status = "sent";
        flag.sentAt = new Date().toISOString();
        delete flag.lastError;
      } else {
        flag.status = "failed";
        flag.lastError = result.error || "send_failed";
        failedChannels.push(channel);
        logFailure("Notification channel failed", `${channel}:${flag.lastError}`);
      }

      booking.updatedAt = new Date().toISOString();
      if (!(await persistBooking(redis, booking))) {
        sendJson(res, 503, { error: STORAGE_ERROR });
        return;
      }
    }

    if (failedChannels.length > 0) {
      logFailure("Notification delivery incomplete", failedChannels.join(","));
      sendJson(res, 502, { error: "Notification delivery incomplete." });
      return;
    }

    sendJson(res, 200, { received: true });
  } finally {
    await releaseLock(redis, reference, lockToken);
  }
};

module.exports._private = {
  verifySignature,
  verifyPaidSession,
  isValidBooking,
};
