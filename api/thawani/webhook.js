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
 *    Payment verification, booking finalization and email delivery are shared
 *    with /api/deposit-status via api/_lib/finalize-booking.js.
 * 3. Store paid status and email-channel notification flags in Upstash Redis.
 *    Retries skip channels already marked sent and retry only failed channels.
 * 4. Return 2xx only after every email channel succeeded (or was already sent).
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { jsonResponse, readRawText } from "../_lib/http.js";
import {
  getBooking,
  getBookingReferenceBySession,
  readRedisConfig,
} from "../_lib/redis.js";
import { readNotificationsConfig } from "../_lib/notifications.js";
import {
  finalizeBooking,
  isValidBooking,
  readThawaniConfig,
} from "../_lib/finalize-booking.js";

const MAX_WEBHOOK_BYTES = 256 * 1024;
const HANDLED_EVENTS = new Set(["checkout.completed", "checkout.paid"]);

const GENERIC_ERROR = "Webhook could not be processed.";
const STORAGE_ERROR = "Booking service is temporarily unavailable.";
const VERIFICATION_ERROR = "Payment verification failed.";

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

    const config = readThawaniConfig();
    if (!config || !config.webhookSecret) {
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

    const result = await finalizeBooking({
      redis,
      thawaniConfig: config,
      notificationsConfig: readNotificationsConfig(),
      reference,
      sessionId,
      log: logFailure,
    });

    switch (result.outcome) {
      case "paid":
        if (result.failedChannels.length > 0) {
          return jsonResponse({ error: "Notification delivery incomplete." }, 502);
        }
        return jsonResponse({ received: true }, 200);
      case "pending":
        logFailure("Session verification rejected", result.reason || "not_paid");
        return jsonResponse({ error: VERIFICATION_ERROR }, 409);
      case "verification_failed":
        return jsonResponse({ error: VERIFICATION_ERROR }, 409);
      case "upstream_error":
        return jsonResponse({ error: VERIFICATION_ERROR }, 502);
      case "locked":
        logFailure("Duplicate webhook is already being processed");
        return jsonResponse({ error: STORAGE_ERROR }, 503, { "Retry-After": "5" });
      case "storage_error":
        return jsonResponse({ error: STORAGE_ERROR }, 503);
      case "invalid_booking":
        logFailure("Stored booking record is invalid");
        return jsonResponse({ error: VERIFICATION_ERROR }, 409);
      default:
        return jsonResponse({ error: GENERIC_ERROR }, 500);
    }
  },
};
