"use strict";

/**
 * Operational notifications for paid OMR 10 deposit bookings.
 *
 * Email: Resend HTTP API (no SDK).
 * WhatsApp: Meta WhatsApp Cloud API template messages (no SDK).
 *
 * Nothing here logs message bodies, recipient details or tokens. Callers only
 * receive small, safe error codes and store per-channel delivery flags.
 */

import { InvoiceError, buildInvoicePdf } from "./invoice.js";

const REQUEST_TIMEOUT_MS = 10000;
const DEFAULT_RESEND_BASE = "https://api.resend.com";
const DEFAULT_WHATSAPP_BASE = "https://graph.facebook.com";
const DEFAULT_WHATSAPP_VERSION = "v27.0";
const MAX_WHATSAPP_ERROR_TOKEN_LENGTH = 120;
const MAX_WHATSAPP_DETAIL_LENGTH = 48;
const WHATSAPP_SENDER_NUMBER = "96871500881";
const SALON_MANUAL_WHATSAPP = "+968 9667 8580";
const WHATSAPP_NOTIFICATIONS_FLAG = "WHATSAPP_NOTIFICATIONS_ENABLED";
const WHATSAPP_DISABLED_REASON = "whatsapp_disabled";

const EMAIL_SUBJECT_EN = "OMR 10 deposit received";
const SALON_SUBJECT_PREFIX =
  "OMR 10 deposit received — appointment NOT confirmed";

const NOTIFICATION_CHANNELS = [
  "emailSalon",
  "emailCustomer",
  "whatsappSalon",
  "whatsappCustomer",
];

function normalizeBase(value, fallback) {
  const raw = typeof value === "string" && value.trim() ? value.trim() : fallback;
  return raw.replace(/\/+$/, "");
}

function readTrimmedEnv(name) {
  const value = process.env[name];
  return typeof value === "string" ? value.trim() : "";
}

function readBooleanFlag(name) {
  const value = readTrimmedEnv(name).toLowerCase();
  return value === "true" || value === "1" || value === "yes";
}

function normalizeWhatsAppNumber(raw) {
  if (typeof raw !== "string") return null;
  let digits = raw.trim().replace(/[\s().\-]/g, "");
  if (digits.startsWith("+")) digits = digits.slice(1);
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (!/^[1-9]\d{7,14}$/.test(digits)) return null;
  return digits;
}

function readNotificationsConfig() {
  const whatsappEnabled = readBooleanFlag(WHATSAPP_NOTIFICATIONS_FLAG);
  const resendKey = readTrimmedEnv("RESEND_API_KEY");
  const fromEmail = readTrimmedEnv("BOOKING_FROM_EMAIL");
  const notifyEmail = readTrimmedEnv("BOOKING_NOTIFY_EMAIL");
  const email =
    resendKey && fromEmail && notifyEmail
      ? {
          apiKey: resendKey,
          from: fromEmail,
          notify: notifyEmail,
          apiBase: normalizeBase(process.env.RESEND_API_BASE, DEFAULT_RESEND_BASE),
        }
      : null;

  const phoneNumberId = readTrimmedEnv("WHATSAPP_PHONE_NUMBER_ID");
  const accessToken = readTrimmedEnv("WHATSAPP_ACCESS_TOKEN");
  const rawVersion = readTrimmedEnv("WHATSAPP_API_VERSION");
  const apiVersion = /^v\d+\.\d+$/.test(rawVersion)
    ? rawVersion
    : DEFAULT_WHATSAPP_VERSION;
  const rawSalonNumber = readTrimmedEnv("WHATSAPP_SALON_NUMBER");
  const normalizedSalonNumber = normalizeWhatsAppNumber(rawSalonNumber);
  // Cloud API rejects self-sends (error 131021). If no distinct salon/staff
  // number is configured, skip the salon WhatsApp channel and rely on email.
  const salonNumber =
    normalizedSalonNumber && normalizedSalonNumber !== WHATSAPP_SENDER_NUMBER
      ? normalizedSalonNumber
      : null;
  const whatsapp =
    phoneNumberId && accessToken
      ? {
          phoneNumberId,
          accessToken,
          apiVersion,
          salonNumber,
          apiBase: normalizeBase(
            process.env.WHATSAPP_API_BASE,
            DEFAULT_WHATSAPP_BASE
          ),
        }
      : null;

  return { email, whatsapp, salonNumber, whatsappEnabled };
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function emailShell({ lang, dir, title, paragraphs, footer }) {
  const body = paragraphs
    .map((paragraph) => `<p style="margin:0 0 16px;line-height:1.65;">${paragraph}</p>`)
    .join("");
  return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:24px;background:#faf8f4;color:#14283c;font-family:Arial,sans-serif;">
<div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e7e1d8;padding:28px;">
<h1 style="margin:0 0 20px;font-size:22px;line-height:1.3;color:#0a2338;">${escapeHtml(title)}</h1>
${body}
<p style="margin:24px 0 0;padding-top:16px;border-top:1px solid #e7e1d8;color:#5b6672;font-size:12px;line-height:1.6;">${escapeHtml(footer)}</p>
</div>
</body>
</html>`;
}

function buildSalonEmail(booking) {
  const customer = booking.customer;
  const reference = booking.reference;
  const languageLabel = booking.language === "ar" ? "Arabic (ar)" : "English (en)";
  const subject = `${SALON_SUBJECT_PREFIX} (${reference})`;

  const lines = [
    "A new OMR 10 advance booking deposit has been received through Thawani Pay.",
    "The branded advance booking deposit invoice and payment receipt (PDF) is attached.",
    "",
    "Appointment status: NOT CONFIRMED. Crystal Beauty Center must confirm the final appointment with the customer separately.",
    "",
    `Booking reference: ${reference}`,
    `Customer name: ${customer.fullName}`,
    `WhatsApp phone: ${customer.phone}`,
    `Email: ${customer.email}`,
    `Preferred language: ${languageLabel}`,
    `Consent to payment and booking updates by email: ${booking.consent ? "Yes" : "No"}`,
    `Thawani session: ${booking.sessionId || "-"}`,
    "",
    `The customer was told that paying the OMR 10 deposit does not confirm an appointment. Contact the customer to arrange and confirm the final appointment. ${SALON_MANUAL_WHATSAPP} remains the manual confirmation number on the website.`,
    "",
    "This is an operational booking notification. The attached PDF is the payment receipt for the OMR 10 advance booking deposit.",
  ];
  const text = lines.join("\n");

  const html = emailShell({
    lang: "en",
    dir: "ltr",
    title: "OMR 10 deposit received — appointment NOT confirmed",
    paragraphs: [
      "A new OMR 10 advance booking deposit has been received through Thawani Pay.",
      "The branded advance booking deposit invoice and payment receipt (PDF) is attached to this email.",
      "<strong>Appointment status: NOT CONFIRMED.</strong> Crystal Beauty Center must confirm the final appointment with the customer separately.",
      `Booking reference: <strong dir="ltr">${escapeHtml(reference)}</strong><br>
Customer name: ${escapeHtml(customer.fullName)}<br>
WhatsApp phone: <span dir="ltr">${escapeHtml(customer.phone)}</span><br>
Email: ${escapeHtml(customer.email)}<br>
Preferred language: ${escapeHtml(languageLabel)}<br>
Consent to payment and booking updates by email: ${booking.consent ? "Yes" : "No"}<br>
Thawani session: <span dir="ltr">${escapeHtml(booking.sessionId || "-")}</span>`,
      `The customer was told that paying the OMR 10 deposit does not confirm an appointment. Contact the customer to arrange and confirm the final appointment. <span dir="ltr">${SALON_MANUAL_WHATSAPP}</span> remains the manual confirmation number on the website.`,
    ],
    footer:
      "This is an operational booking notification. The attached PDF is the payment receipt for the OMR 10 advance booking deposit.",
  });

  return { subject, html, text };
}

function buildCustomerEmail(booking) {
  const customer = booking.customer;
  const reference = booking.reference;

  if (booking.language === "ar") {
    const subject = `تم استلام عربون 10 ريال عماني (${reference})`;
    const lines = [
      `مرحباً ${customer.fullName}،`,
      "",
      "استلمنا عربون الحجز المقدم البالغ 10 ريال عماني لموعد ماهفا في كريستال بيوتي سنتر.",
      `رقم المرجع: ${reference}`,
      "تم إرفاق فاتورة عربون الحجز وإيصال الدفع بصيغة PDF.",
      "",
      "ستتواصل معك كريستال بيوتي سنتر عبر واتساب لتأكيد موعدك النهائي.",
      "",
      "بعد التحقق من الدفع، تُرسل تحديثات الدفع والحجز عبر البريد الإلكتروني.",
      `لأي استفسار، راسلي كريستال بيوتي سنتر عبر واتساب على ${SALON_MANUAL_WHATSAPP}.`,
      "",
      "كريستال بيوتي سنتر، مسقط، سلطنة عمان",
      "هذه الرسالة تحديث للدفع والحجز وليست إيصالاً ضريبياً.",
    ];
    const text = lines.join("\n");
    const html = emailShell({
      lang: "ar",
      dir: "rtl",
      title: "تم استلام عربون 10 ريال عماني",
      paragraphs: [
        `مرحباً ${escapeHtml(customer.fullName)}،`,
        "استلمنا عربون الحجز المقدم البالغ 10 ريال عماني لموعد ماهفا في كريستال بيوتي سنتر.",
        `رقم المرجع: <strong dir="ltr">${escapeHtml(reference)}</strong>`,
        "تم إرفاق فاتورة عربون الحجز وإيصال الدفع بصيغة PDF.",
        "ستتواصل معك كريستال بيوتي سنتر عبر واتساب لتأكيد موعدك النهائي.",
        "بعد التحقق من الدفع، تُرسل تحديثات الدفع والحجز عبر البريد الإلكتروني.",
        `لأي استفسار، راسلي كريستال بيوتي سنتر عبر واتساب على <span dir="ltr">${SALON_MANUAL_WHATSAPP}</span>.`,
        "كريستال بيوتي سنتر، مسقط، سلطنة عمان",
      ],
      footer: "هذه الرسالة تحديث للدفع والحجز وليست إيصالاً ضريبياً.",
    });
    return { subject, html, text };
  }

  const subject = `${EMAIL_SUBJECT_EN} (${reference})`;
  const lines = [
    `Hello ${customer.fullName},`,
    "",
    "We received your OMR 10 advance booking deposit for Mahva at Crystal Beauty Center.",
    `Reference: ${reference}`,
    "Your advance booking deposit invoice and payment receipt is attached as a PDF.",
    "",
    "Crystal Beauty Center will contact you on WhatsApp to confirm your final appointment.",
    "",
    "After the payment is verified, payment and booking updates are sent by email.",
    `If you have questions, message Crystal Beauty Center on WhatsApp at ${SALON_MANUAL_WHATSAPP}.`,
    "",
    "Crystal Beauty Center, Muscat, Sultanate of Oman",
    "Your PDF invoice is attached. This email is a payment and booking update, not a tax receipt.",
  ];
  const text = lines.join("\n");
  const html = emailShell({
    lang: "en",
    dir: "ltr",
    title: "OMR 10 deposit received",
    paragraphs: [
      `Hello ${escapeHtml(customer.fullName)},`,
      "We received your OMR 10 advance booking deposit for Mahva at Crystal Beauty Center.",
      `Reference: <strong dir="ltr">${escapeHtml(reference)}</strong>`,
      "Your advance booking deposit invoice and payment receipt is attached as a PDF.",
      "Crystal Beauty Center will contact you on WhatsApp to confirm your final appointment.",
      "After the payment is verified, payment and booking updates are sent by email.",
      `If you have questions, message Crystal Beauty Center on WhatsApp at <span dir="ltr">${SALON_MANUAL_WHATSAPP}</span>.`,
      "Crystal Beauty Center, Muscat, Sultanate of Oman",
    ],
    footer: "This email is a payment and booking update, not a tax receipt.",
  });
  return { subject, html, text };
}

function buildCustomerWhatsAppPayload(booking) {
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: booking.customer.phone.replace(/^\+/, ""),
    type: "template",
    template: {
      name: "deposit_customer",
      language: { code: booking.language === "ar" ? "ar" : "en_US" },
      components: [
        {
          type: "body",
          parameters: [
            { type: "text", text: booking.customer.fullName },
            { type: "text", text: booking.reference },
          ],
        },
      ],
    },
  };
}

function buildSalonWhatsAppPayload(booking, config) {
  const salonNumber =
    config.salonNumber || (config.whatsapp && config.whatsapp.salonNumber);
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: salonNumber,
    type: "template",
    template: {
      name: "deposit_salon",
      language: { code: "en_US" },
      components: [
        {
          type: "body",
          parameters: [
            { type: "text", text: booking.customer.fullName },
            { type: "text", text: booking.customer.phone },
            { type: "text", text: booking.customer.email },
            { type: "text", text: booking.reference },
            { type: "text", text: booking.language === "ar" ? "ar" : "en" },
          ],
        },
      ],
    },
  };
}

async function sendEmail(config, kind, booking) {
  if (!config.email) return { ok: false, error: "email_not_configured" };

  let invoice;
  try {
    invoice = await buildInvoicePdf(booking);
  } catch (error) {
    return {
      ok: false,
      error: error instanceof InvoiceError ? error.code : "invoice_generation_failed",
    };
  }

  const message =
    kind === "salon" ? buildSalonEmail(booking) : buildCustomerEmail(booking);
  const to = kind === "salon" ? config.email.notify : booking.customer.email;
  const idempotencyKey = `deposit-email-${kind}/${booking.reference}`;

  let response;
  try {
    response = await fetch(`${config.email.apiBase}/emails`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.email.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        from: config.email.from,
        to: [to],
        subject: message.subject,
        html: message.html,
        text: message.text,
        attachments: [
          {
            filename: invoice.filename,
            content: invoice.base64,
            content_type: "application/pdf",
          },
        ],
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, error: "email_network" };
  }

  if (!response.ok) {
    return { ok: false, error: `email_http_${response.status}` };
  }

  return { ok: true };
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function safeMetaNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    const text = String(Math.trunc(value));
    return /^\d{1,10}$/.test(text) ? text : "";
  }
  if (typeof value === "string") {
    const text = value.trim();
    return /^\d{1,10}$/.test(text) ? text : "";
  }
  return "";
}

function sanitizeMetaDetail(value, sensitiveValues = []) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  let text = String(value).trim();
  if (!text) return "";
  text = text.slice(0, 300);

  const sensitive = sensitiveValues
    .filter((item) => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => item.length >= 3)
    .sort((a, b) => b.length - a.length);
  for (const secret of sensitive) {
    text = text.replace(new RegExp(escapeRegExp(secret), "gi"), " ");
  }

  text = text
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, " ")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\+?\d[\d\s().-]{5,}\d/g, " ")
    .replace(/\b\d{5,}\b/g, " ")
    .replace(/\b[A-Za-z0-9_-]{20,}\b/g, " ")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();

  for (const secret of sensitive) {
    const slug = secret.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    if (slug.length >= 3) text = text.split(slug).join("_");
  }

  return text
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, MAX_WHATSAPP_DETAIL_LENGTH)
    .replace(/_+$/g, "");
}

function buildWhatsAppHttpError(status, payload, sensitiveValues = []) {
  const base = `whatsapp_http_${status}`;
  const metaError =
    payload &&
    typeof payload === "object" &&
    !Array.isArray(payload) &&
    payload.error &&
    typeof payload.error === "object" &&
    !Array.isArray(payload.error)
      ? payload.error
      : null;
  if (!metaError) return base;

  const parts = [base];
  const code = safeMetaNumber(metaError.code);
  const subcode = safeMetaNumber(metaError.error_subcode);
  if (code) parts.push(`code${code}`);
  if (subcode) parts.push(`subcode${subcode}`);

  const details =
    metaError.error_data &&
    typeof metaError.error_data === "object" &&
    !Array.isArray(metaError.error_data) &&
    typeof metaError.error_data.details === "string"
      ? metaError.error_data.details
      : "";
  const detail =
    sanitizeMetaDetail(details, sensitiveValues) ||
    sanitizeMetaDetail(metaError.message, sensitiveValues);
  if (detail) parts.push(detail);

  return parts
    .join("_")
    .slice(0, MAX_WHATSAPP_ERROR_TOKEN_LENGTH)
    .replace(/_+$/g, "");
}

async function readWhatsAppHttpError(response, sensitiveValues = []) {
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  return buildWhatsAppHttpError(response.status, payload, sensitiveValues);
}

async function sendWhatsApp(config, kind, booking) {
  // Email-only by default: WhatsApp is a dormant opt-in channel until
  // WHATSAPP_NOTIFICATIONS_ENABLED is explicitly enabled.
  if (!config || config.whatsappEnabled !== true) {
    return { ok: true, skipped: true, reason: WHATSAPP_DISABLED_REASON };
  }

  if (kind === "salon") {
    const salonNumber =
      config.salonNumber || (config.whatsapp && config.whatsapp.salonNumber);
    if (!salonNumber) return { ok: true, skipped: true, reason: "salon_whatsapp_skipped" };
    if (!config.whatsapp) return { ok: false, error: "whatsapp_not_configured" };
  } else if (!config.whatsapp) {
    return { ok: false, error: "whatsapp_not_configured" };
  }

  const payload =
    kind === "salon"
      ? buildSalonWhatsAppPayload(booking, config)
      : buildCustomerWhatsAppPayload(booking);
  const url =
    `${config.whatsapp.apiBase}/${config.whatsapp.apiVersion}/` +
    `${encodeURIComponent(config.whatsapp.phoneNumberId)}/messages`;

  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.whatsapp.accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, error: "whatsapp_network" };
  }

  if (!response.ok) {
    const sensitiveValues = [
      config.whatsapp.accessToken,
      config.whatsapp.salonNumber,
      config.salonNumber,
      booking && booking.customer ? booking.customer.fullName : "",
      booking && booking.customer ? booking.customer.email : "",
      booking && booking.customer ? booking.customer.phone : "",
    ];
    return { ok: false, error: await readWhatsAppHttpError(response, sensitiveValues) };
  }

  return { ok: true };
}

async function sendNotificationChannel(config, channel, booking) {
  switch (channel) {
    case "emailSalon":
      return sendEmail(config, "salon", booking);
    case "emailCustomer":
      return sendEmail(config, "customer", booking);
    case "whatsappSalon":
      return sendWhatsApp(config, "salon", booking);
    case "whatsappCustomer":
      return sendWhatsApp(config, "customer", booking);
    default:
      return { ok: false, error: "unknown_channel" };
  }
}

export {
  DEFAULT_WHATSAPP_VERSION,
  EMAIL_SUBJECT_EN,
  NOTIFICATION_CHANNELS,
  SALON_SUBJECT_PREFIX,
  WHATSAPP_DISABLED_REASON,
  WHATSAPP_NOTIFICATIONS_FLAG,
  WHATSAPP_SENDER_NUMBER,
  buildCustomerEmail,
  buildCustomerWhatsAppPayload,
  buildSalonEmail,
  buildSalonWhatsAppPayload,
  escapeHtml,
  normalizeWhatsAppNumber,
  readNotificationsConfig,
  sendNotificationChannel,
};
