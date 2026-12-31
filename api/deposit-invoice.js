/**
 * GET /api/deposit-invoice?ref=...
 *
 * Serves the generated PDF invoice only for a verified paid booking. Returns
 * safe JSON errors for invalid, missing, unpaid or failed cases without PII.
 */

import { jsonResponse } from "./_lib/http.js";
import { getBooking, readRedisConfig } from "./_lib/redis.js";
import { InvoiceError, buildInvoicePdf } from "./_lib/invoice.js";
import { isValidDepositReference } from "./_lib/validation.js";

function logFailure(stage, code) {
  console.error(`[deposit-invoice] ${stage} (${code})`);
}

function safeInvoiceErrorCode(error) {
  return error instanceof InvoiceError && /^invoice_[a-z_]+$/.test(error.code)
    ? error.code
    : "invoice_generation_failed";
}

export default {
  async fetch(request) {
    if (request.method !== "GET") {
      return jsonResponse({ error: "Method not allowed." }, 405, { Allow: "GET" });
    }

    let ref = "";
    try {
      ref = (new URL(request.url).searchParams.get("ref") || "").trim();
    } catch {
      ref = "";
    }
    if (!isValidDepositReference(ref)) {
      return jsonResponse({ error: "Invalid reference." }, 400);
    }

    const redis = readRedisConfig();
    if (!redis) {
      logFailure("Booking storage is not configured", "storage_unavailable");
      return jsonResponse({ error: "Service unavailable." }, 503);
    }

    let booking;
    try {
      booking = await getBooking(redis, ref);
    } catch (error) {
      const code = error && typeof error.message === "string" ? error.message : "";
      logFailure("Could not load booking", /^[a-z0-9_]+$/.test(code) ? code : "unknown_error");
      return jsonResponse({ error: "Service unavailable." }, 503);
    }

    if (
      !booking ||
      typeof booking !== "object" ||
      Array.isArray(booking) ||
      booking.reference !== ref ||
      booking.status !== "paid"
    ) {
      return jsonResponse({ error: "Invoice not available." }, 404);
    }

    let invoice;
    try {
      invoice = await buildInvoicePdf(booking);
    } catch (error) {
      logFailure("Could not generate invoice", safeInvoiceErrorCode(error));
      return jsonResponse({ error: "Invoice could not be generated." }, 500);
    }

    return new Response(invoice.bytes, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${invoice.filename}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  },
};
