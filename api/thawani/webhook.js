/**
 * Thawani Pay webhook: /api/thawani/webhook
 *
 * Vercel Functions web-standard handler: receives a Request and returns a
 * Response. The signature is verified over the raw body read with
 * request.text() before any JSON parsing.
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

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { jsonResponse, readRawText } from "../_lib/http.js";
import {
  acquireLock,
  getBooking,
  getBookingReferenceBySession,
  readRedisConfig,
  releaseLock,
  saveBooking,
} from "../_lib/redis.js";
import {
  NOTIFICATION_CHANNELS,
  readNotificationsConfig,
  sendNotificationChannel,
} from "../_lib/notifications.js";
import { DEPOSIT_AMOUNT_BAISA } from "../_lib/validation.js";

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

function verifySignature(rawBody, timestamp, signature, secret) {
  if (!rawBody || !timestamp || !signature || !secret) return false;
  if (!/^\d{1,20}$/.test(timestamp)) return false;
  const provided = signature.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(provided)) return false;
  const expected = createHmac("sha256", secret)
    .update(`${rawBody}-${timestamp}`, "utf8")
    .digest("hex");
  const expectedBuffer = Buffer.from(expected, "utf8");
  const providedBuffer = Buffer.from(provided, "utf8");
  return (
    expectedBuffer.length === providedBuffer.length &&
    timingSafeEqual(expectedBuffer, providedBuffer)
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

export default {
  async fetch(request) {
    if (request.method !== "POST") {
      return jsonResponse({ error: "Method not allowed." }, 405, { Allow: "POST" });
    }

    let rawResult;
    try {
      rawResult = await readRawText(request, MAX_WEBHOOK_BYTES);
    } catch (error) {
      logFailure("Could not read raw body", safeErrorCode(error));
      return jsonResponse({ error: GENERIC_ERROR }, 400);
    }
    if (!rawResult.ok) {
      return jsonResponse(
        { error: GENERIC_ERROR },
        rawResult.code === "too_large" ? 413 : 400
      );
    }
    const rawBody = rawResult.raw;

    const config = readConfig();
    if (!config) {
      logFailure("Webhook or Thawani environment is not configured");
      return jsonResponse({ error: GENERIC_ERROR }, 500);
    }

    const timestamp = (request.headers.get("thawani-timestamp") || "").trim();
    const signature = request.headers.get("thawani-signature") || "";
    if (!verifySignature(rawBody, timestamp, signature, config.webhookSecret)) {
      logFailure("Rejected webhook with invalid signature");
      return jsonResponse({ error: "Invalid signature." }, 401);
    }

    let event;
    try {
      event = JSON.parse(rawBody);
    } catch {
      return jsonResponse({ error: "Invalid JSON." }, 400);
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
      return jsonResponse({ error: "Invalid event payload." }, 400);
    }

    if (!HANDLED_EVENTS.has(event.event_type)) {
      return jsonResponse({ received: true, ignored: true }, 200);
    }

    const sessionId =
      typeof event.data.session_id === "string" ? event.data.session_id.trim() : "";
    if (!sessionId || sessionId.length > 256) {
      return jsonResponse({ error: "Invalid event payload." }, 400);
    }

    const redis = readRedisConfig();
    if (!redis) {
      logFailure("Booking storage is not configured");
      return jsonResponse({ error: STORAGE_ERROR }, 503);
    }

    let reference;
    let booking;
    try {
      reference = await getBookingReferenceBySession(redis, sessionId);
      if (!reference) {
        // A shared Thawani merchant webhook can also deliver valid signed events
        // for other sites. Ignore unknown sessions with 2xx so Thawani stops retrying.
        console.info("[thawani-webhook] Ignored event for unknown session");
        return jsonResponse({ received: true, ignored: true }, 200);
      }
      booking = await getBooking(redis, reference);
    } catch (error) {
      logFailure("Could not load booking", safeErrorCode(error));
      return jsonResponse({ error: STORAGE_ERROR }, 503);
    }

    if (!isValidBooking(booking, reference)) {
      logFailure("Stored booking record is invalid");
      return jsonResponse({ error: VERIFICATION_ERROR }, 409);
    }

    const lockToken = randomBytes(16).toString("hex");
    let locked = false;
    try {
      locked = await acquireLock(redis, reference, lockToken);
    } catch (error) {
      logFailure("Could not acquire processing lock", safeErrorCode(error));
      return jsonResponse({ error: STORAGE_ERROR }, 503);
    }
    if (!locked) {
      logFailure("Duplicate webhook is already being processed");
      return jsonResponse({ error: STORAGE_ERROR }, 503, { "Retry-After": "5" });
    }

    try {
      const session = await fetchThawaniSession(config, sessionId);
      if (!session) {
        return jsonResponse({ error: VERIFICATION_ERROR }, 502);
      }

      const rejection = verifyPaidSession(session, sessionId, booking);
      if (rejection) {
        logFailure("Session verification rejected", rejection);
        return jsonResponse({ error: VERIFICATION_ERROR }, 409);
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
          return jsonResponse({ error: STORAGE_ERROR }, 503);
        }
      }

      const notificationConfig = readNotificationsConfig();
      const failedChannels = [];

      for (const channel of NOTIFICATION_CHANNELS) {
        const flag = booking.notifications[channel];
        if (flag.status === "sent" || flag.status === "skipped") continue;

        const result = await sendNotificationChannel(notificationConfig, channel, booking);

        if (result.skipped) {
          flag.status = "skipped";
          flag.skippedReason = result.reason || "skipped";
          flag.skippedAt = new Date().toISOString();
          delete flag.lastError;
          booking.updatedAt = new Date().toISOString();
          if (!(await persistBooking(redis, booking))) {
            return jsonResponse({ error: STORAGE_ERROR }, 503);
          }
          continue;
        }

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
          return jsonResponse({ error: STORAGE_ERROR }, 503);
        }
      }

      if (failedChannels.length > 0) {
        logFailure("Notification delivery incomplete", failedChannels.join(","));
        return jsonResponse({ error: "Notification delivery incomplete." }, 502);
      }

      return jsonResponse({ received: true }, 200);
    } finally {
      await releaseLock(redis, reference, lockToken);
    }
  },
};
