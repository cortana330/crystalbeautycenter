/**
 * GET /api/deposit-status?ref=...
 *
 * Returns sanitized payment state for a deposit booking. The return URL query
 * is never proof: paid status is only returned after the stored booking is
 * verified (or finalized against Thawani server-side, using the same helper
 * as the webhook). Never returns phone numbers, email addresses, session ids
 * or other PII/secrets.
 */

import { jsonResponse } from "./_lib/http.js";
import { getBooking, readRedisConfig } from "./_lib/redis.js";
import { readNotificationsConfig } from "./_lib/notifications.js";
import {
  finalizeBooking,
  isValidBooking,
  readThawaniConfig,
} from "./_lib/finalize-booking.js";
import { isValidDepositReference } from "./_lib/validation.js";

function logFailure(stage, detail) {
  const suffix = detail ? ` (${detail})` : "";
  console.error(`[deposit-status] ${stage}${suffix}`);
}

function cleanText(value, maxLength) {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function toIsoDate(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function sanitizeEmailStatus(booking) {
  const notifications =
    booking.notifications &&
    typeof booking.notifications === "object" &&
    !Array.isArray(booking.notifications)
      ? booking.notifications
      : {};
  const statusFor = (channel) => {
    const flag = notifications[channel];
    const status =
      flag && typeof flag === "object" && typeof flag.status === "string"
        ? flag.status
        : "";
    return ["pending", "sent", "failed", "skipped"].includes(status)
      ? status
      : "pending";
  };
  return {
    salon: statusFor("emailSalon"),
    customer: statusFor("emailCustomer"),
  };
}

function buildPaidPayload(booking) {
  const thawaniInvoice =
    cleanText(
      booking.thawaniInvoice === undefined || booking.thawaniInvoice === null
        ? ""
        : String(booking.thawaniInvoice),
      80
    ) || null;
  return {
    status: "paid",
    reference: booking.reference,
    customerName: cleanText(booking.customer.fullName, 100),
    paidAt:
      toIsoDate(booking.paidAt) ||
      toIsoDate(booking.updatedAt) ||
      toIsoDate(booking.createdAt),
    language: booking.language === "ar" ? "ar" : "en",
    thawaniInvoice,
    thawaniReference: thawaniInvoice,
    emailStatus: sanitizeEmailStatus(booking),
  };
}

export default {
  async fetch(request) {
    if (request.method !== "GET") {
      return jsonResponse({ status: "invalid", error: "Method not allowed." }, 405, {
        Allow: "GET",
      });
    }

    let ref = "";
    try {
      ref = (new URL(request.url).searchParams.get("ref") || "").trim();
    } catch {
      ref = "";
    }
    if (!isValidDepositReference(ref)) {
      return jsonResponse({ status: "invalid" }, 400);
    }

    const redis = readRedisConfig();
    if (!redis) {
      logFailure("Booking storage is not configured");
      return jsonResponse({ status: "error" }, 503);
    }

    let booking;
    try {
      booking = await getBooking(redis, ref);
    } catch (error) {
      const code = error && typeof error.message === "string" ? error.message : "";
      logFailure("Could not load booking", /^[a-z0-9_]+$/.test(code) ? code : "unknown_error");
      return jsonResponse({ status: "error" }, 503);
    }

    if (!booking || typeof booking !== "object" || Array.isArray(booking)) {
      return jsonResponse({ status: "not_found" }, 404);
    }
    if (booking.reference !== ref) {
      return jsonResponse({ status: "not_found" }, 404);
    }

    if (!isValidBooking(booking, ref)) {
      logFailure("Stored booking record is invalid");
      return jsonResponse({ status: "error" }, 409);
    }

    if (booking.status === "paid") {
      return jsonResponse(buildPaidPayload(booking), 200);
    }

    // Pending booking: try to verify/finalize with Thawani server-side so a
    // late webhook does not leave the customer on a waiting screen.
    const thawaniConfig = readThawaniConfig();
    if (!thawaniConfig) {
      logFailure("Thawani environment is not configured");
      return jsonResponse({ status: "error" }, 503);
    }

    const result = await finalizeBooking({
      redis,
      thawaniConfig,
      notificationsConfig: readNotificationsConfig(),
      reference: ref,
      log: logFailure,
    });

    switch (result.outcome) {
      case "paid":
        return jsonResponse(buildPaidPayload(result.booking), 200);
      case "pending":
      case "locked":
        return jsonResponse({ status: "pending", reference: ref }, 200);
      case "storage_error":
        return jsonResponse({ status: "error" }, 503);
      case "upstream_error":
        return jsonResponse({ status: "error" }, 503);
      case "invalid_booking":
      case "verification_failed":
        return jsonResponse({ status: "error" }, 409);
      default:
        return jsonResponse({ status: "error" }, 503);
    }
  },
};
