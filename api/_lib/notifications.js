"use strict";

/**
 * Operational email notifications for paid OMR 10 deposit bookings.
 *
 * Delivery: Resend HTTP API (no SDK).
 * Manual WhatsApp contact numbers and links are handled by the pages and the
 * generated invoice; this module never calls any messaging API.
 *
 * Nothing here logs message bodies, recipient details or tokens. Callers only
 * receive small, safe error codes and store per-channel delivery flags.
 */

import { InvoiceError, buildInvoicePdf } from "./invoice.js";

const REQUEST_TIMEOUT_MS = 10000;
const DEFAULT_RESEND_BASE = "https://api.resend.com";
const SALON_MANUAL_WHATSAPP = "+968 9667 8580";

const EMAIL_SUBJECT_EN = "OMR 10 deposit received";
const SALON_SUBJECT_PREFIX =
  "OMR 10 deposit received — appointment NOT confirmed";

const NOTIFICATION_CHANNELS = ["emailSalon", "emailCustomer"];

function normalizeBase(value, fallback) {
  const raw = typeof value === "string" && value.trim() ? value.trim() : fallback;
  return raw.replace(/\/+$/, "");
}

function readTrimmedEnv(name) {
  const value = process.env[name];
  return typeof value === "string" ? value.trim() : "";
}

function readNotificationsConfig() {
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

  return { email };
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
<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;color:#0a2338;">${escapeHtml(title)}</h1>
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

async function sendNotificationChannel(config, channel, booking) {
  switch (channel) {
    case "emailSalon":
      return sendEmail(config, "salon", booking);
    case "emailCustomer":
      return sendEmail(config, "customer", booking);
    default:
      return { ok: false, error: "unknown_channel" };
  }
}

export {
  EMAIL_SUBJECT_EN,
  NOTIFICATION_CHANNELS,
  SALON_SUBJECT_PREFIX,
  buildCustomerEmail,
  buildSalonEmail,
  escapeHtml,
  readNotificationsConfig,
  sendNotificationChannel,
};
