"use strict";

/**
 * Shared Thawani payment verification and booking finalization for the webhook
 * and the customer-facing deposit-status / invoice endpoints.
 *
 * Security rules:
 * - A redirect query or webhook payload is never payment proof. The Thawani
 *   session is always re-fetched server-side and checked for paid status,
 *   OMR currency, the fixed 10000 baisa amount, matching session id, matching
 *   booking reference and matching stored session.
 * - A short Redis lock prevents concurrent duplicate processing and duplicate
 *   email sends.
 * - All logs contain only safe error codes/statuses, never secrets or PII.
 */

import { randomBytes } from "node:crypto";
import { acquireLock, getBooking, releaseLock, saveBooking } from "./redis.js";
import { NOTIFICATION_CHANNELS, sendNotificationChannel } from "./notifications.js";
import { DEPOSIT_AMOUNT_BAISA, isValidDepositReference } from "./validation.js";

const DEFAULT_API_BASE = "https://checkout.thawani.om/api/v1";
const UPSTREAM_TIMEOUT_MS = 10000;
const USER_AGENT = "CrystalBeautyCenter/1.0 (+https://crystalbeautycenter.com)";

function normalizeBase(value, fallback) {
  const raw = typeof value === "string" && value.trim() ? value.trim() : fallback;
  return raw.replace(/\/+$/, "");
}

function readTrimmedEnv(name) {
  const value = process.env[name];
  return typeof value === "string" ? value.trim() : "";
}

function readThawaniConfig() {
  const secretKey = readTrimmedEnv("THAWANI_SECRET_KEY");
  const webhookSecret = readTrimmedEnv("THAWANI_WEBHOOK_SECRET");
  if (!secretKey) return null;
  return {
    secretKey,
    webhookSecret: webhookSecret || null,
    apiBase: normalizeBase(process.env.THAWANI_API_BASE, DEFAULT_API_BASE),
  };
}

function safeErrorCode(error) {
  const message = error && typeof error.message === "string" ? error.message : "";
  return /^[a-z0-9_]+$/.test(message) ? message : "unknown_error";
}

async function fetchThawaniSession(config, sessionId, log = () => {}) {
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
    log("Thawani session request failed", error && error.name ? error.name : "Error");
    return null;
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    log("Thawani session response was not JSON", `status=${response.status}`);
    return null;
  }

  if (
    !response.ok ||
    !payload ||
    payload.success !== true ||
    !payload.data ||
    typeof payload.data !== "object"
  ) {
    log("Thawani rejected the session lookup", `status=${response.status}`);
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
  // Only email channels exist. Older records may still contain whatsapp* flags;
  // they are ignored and left untouched.
  for (const channel of NOTIFICATION_CHANNELS) {
    const flag = booking.notifications[channel];
    if (!flag || typeof flag !== "object") {
      booking.notifications[channel] = { status: "pending", attempts: 0 };
      changed = true;
    }
  }
  return changed;
}

async function persistBooking(redis, booking, log) {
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
      log("Could not persist booking", safeErrorCode(error));
      return false;
    }
  }
}

/**
 * Verify a booking's Thawani session and, if paid, finalize it and send any
 * pending email notifications. The Redis lock is always released.
 *
 * Returns one of:
 *   { outcome: "paid", booking, failedChannels }
 *   { outcome: "pending", reason, booking }
 *   { outcome: "verification_failed", reason, booking }
 *   { outcome: "upstream_error" }
 *   { outcome: "locked" }
 *   { outcome: "invalid_booking" }
 *   { outcome: "storage_error", booking? }
 */
async function finalizeBooking({
  redis,
  thawaniConfig,
  notificationsConfig,
  reference,
  sessionId,
  log = () => {},
}) {
  if (!isValidDepositReference(reference)) return { outcome: "invalid_booking" };
  if (!thawaniConfig) return { outcome: "upstream_error" };

  const lockToken = randomBytes(16).toString("hex");
  let locked = false;
  try {
    locked = await acquireLock(redis, reference, lockToken);
  } catch (error) {
    log("Could not acquire processing lock", safeErrorCode(error));
    return { outcome: "storage_error" };
  }
  if (!locked) return { outcome: "locked" };

  try {
    let booking;
    try {
      booking = await getBooking(redis, reference);
    } catch (error) {
      log("Could not load booking", safeErrorCode(error));
      return { outcome: "storage_error" };
    }
    if (!isValidBooking(booking, reference)) {
      return { outcome: "invalid_booking" };
    }

    const effectiveSessionId =
      typeof sessionId === "string" && sessionId ? sessionId : booking.sessionId;
    if (!effectiveSessionId) return { outcome: "invalid_booking" };

    const session = await fetchThawaniSession(thawaniConfig, effectiveSessionId, log);
    if (!session) return { outcome: "upstream_error" };

    const rejection = verifyPaidSession(session, effectiveSessionId, booking);
    if (rejection) {
      if (rejection === "not_paid") {
        return { outcome: "pending", reason: rejection, booking };
      }
      log("Session verification rejected", rejection);
      return { outcome: "verification_failed", reason: rejection, booking };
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
    } else if (
      (!booking.thawaniInvoice || booking.thawaniInvoice === "") &&
      session.invoice !== undefined &&
      session.invoice !== null
    ) {
      booking.thawaniInvoice = String(session.invoice);
      bookingChanged = true;
    }
    if (ensureNotificationFlags(booking)) bookingChanged = true;

    if (bookingChanged) {
      booking.updatedAt = now;
      if (!(await persistBooking(redis, booking, log))) {
        return { outcome: "storage_error", booking };
      }
    }

    const failedChannels = [];
    for (const channel of NOTIFICATION_CHANNELS) {
      const flag = booking.notifications[channel];
      if (flag.status === "sent" || flag.status === "skipped") continue;

      let result;
      try {
        result = await sendNotificationChannel(notificationsConfig, channel, booking);
      } catch {
        result = { ok: false, error: "notification_error" };
      }

      if (result.skipped) {
        flag.status = "skipped";
        flag.skippedReason = result.reason || "skipped";
        flag.skippedAt = new Date().toISOString();
        delete flag.lastError;
        booking.updatedAt = new Date().toISOString();
        if (!(await persistBooking(redis, booking, log))) {
          return { outcome: "storage_error", booking };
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
        log("Notification channel failed", `${channel}:${flag.lastError}`);
      }

      booking.updatedAt = new Date().toISOString();
      if (!(await persistBooking(redis, booking, log))) {
        return { outcome: "storage_error", booking };
      }
    }

    if (failedChannels.length > 0) {
      log("Notification delivery incomplete", failedChannels.join(","));
    }

    return { outcome: "paid", booking, failedChannels };
  } finally {
    await releaseLock(redis, reference, lockToken);
  }
}

export {
  fetchThawaniSession,
  finalizeBooking,
  isValidBooking,
  readThawaniConfig,
  USER_AGENT,
  verifyPaidSession,
};
