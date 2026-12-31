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

const SITE_URL = "https://crystalbeautycenter.com";
const EMAIL_LOGO_URL = `${SITE_URL}/assets/images/logo.png`;
const EMAIL_OMR_SYMBOL_URL = `${SITE_URL}/assets/images/omr-symbol.png`;
const EMAIL_WHATSAPP_URL = "https://wa.me/96896678580";
const EMAIL_WHATSAPP_DISPLAY = SALON_MANUAL_WHATSAPP;
const EMAIL_COLORS = {
  page: "#f7f1e8",
  card: "#ffffff",
  navy: "#10304f",
  ink: "#15202b",
  muted: "#5d6873",
  line: "#e7dfd4",
  lineSoft: "#f0e9df",
  gold: "#b08d57",
  goldInk: "#8a6a3c",
  cream: "#fbf7f0",
};

function emailFontStack(lang) {
  return lang === "ar"
    ? "'Tajawal', 'Noto Sans Arabic', Tahoma, Arial, sans-serif"
    : "'Jost', 'Segoe UI', Helvetica, Arial, sans-serif";
}

function emailOmrAmount(lang, { symbolHeight = 26, fontSize = "36px", color = EMAIL_COLORS.navy } = {}) {
  const alt = lang === "ar" ? "ريال عماني" : "OMR";
  const symbolWidth = Math.round((symbolHeight * 922.01 / 479.53) * 10) / 10;
  const font = emailFontStack(lang);
  return `<span dir="ltr" style="display:inline-block;direction:ltr;unicode-bidi:isolate;white-space:nowrap;vertical-align:middle;font-family:${font};font-size:${fontSize};font-weight:600;line-height:1;letter-spacing:-0.02em;color:${color};"><img src="${EMAIL_OMR_SYMBOL_URL}" width="${Math.round(symbolWidth)}" height="${symbolHeight}" alt="${alt}" style="display:inline-block;width:${symbolWidth}px;height:${symbolHeight}px;max-width:100%;vertical-align:middle;border:0;outline:none;text-decoration:none;margin:0 6px 0 0;">10</span>`;
}

function emailAmountCard(lang, dir, { label, caption }) {
  const font = emailFontStack(lang);
  const align = dir === "rtl" ? "right" : "left";
  const labelTransform = lang === "ar" ? "none" : "uppercase";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin:20px 0 20px;background-color:${EMAIL_COLORS.page};border:1px solid ${EMAIL_COLORS.line};border-top:3px solid ${EMAIL_COLORS.gold};border-collapse:collapse;">
<tr><td style="padding:18px 20px 16px;text-align:${align};">
<p style="margin:0 0 8px;font-family:${font};font-size:11px;font-weight:700;line-height:1.4;letter-spacing:${lang === "ar" ? "0" : "0.14em"};text-transform:${labelTransform};color:${EMAIL_COLORS.goldInk};">${label}</p>
<div style="margin:0;padding:0;line-height:1;">${emailOmrAmount(lang)}</div>
<p style="margin:9px 0 0;font-family:${font};font-size:12px;line-height:1.6;color:${EMAIL_COLORS.muted};">${caption}</p>
</td></tr>
</table>`;
}

function emailNotice(lang, dir, { label, body, tone = "gold" }) {
  const font = emailFontStack(lang);
  const align = dir === "rtl" ? "right" : "left";
  const borderSide = dir === "rtl" ? "border-right:3px solid" : "border-left:3px solid";
  const background = tone === "warning" ? "#fdf3e3" : EMAIL_COLORS.cream;
  const accent = tone === "warning" ? "#9a5b16" : EMAIL_COLORS.goldInk;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin:0 0 20px;background-color:${background};border:1px solid #ebdfce;${borderSide} ${EMAIL_COLORS.gold};border-collapse:collapse;">
<tr><td style="padding:14px 16px;text-align:${align};">
<p style="margin:0 0 4px;font-family:${font};font-size:11px;font-weight:700;line-height:1.5;letter-spacing:${lang === "ar" ? "0" : "0.1em"};text-transform:${lang === "ar" ? "none" : "uppercase"};color:${accent};">${label}</p>
<p style="margin:0;font-family:${font};font-size:14px;line-height:1.7;color:${EMAIL_COLORS.navy};">${body}</p>
</td></tr>
</table>`;
}

function emailDetails(lang, dir, rows) {
  const font = emailFontStack(lang);
  const align = dir === "rtl" ? "right" : "left";
  const rendered = rows.map((row, index) => {
    const border = index === rows.length - 1 ? "none" : `1px solid ${EMAIL_COLORS.lineSoft}`;
    return `<tr>
<td class="email-detail-label" width="38%" style="width:38%;padding:10px 0;border-bottom:${border};font-family:${font};font-size:12px;line-height:1.6;color:${EMAIL_COLORS.muted};vertical-align:top;text-align:${align};">${row.label}</td>
<td class="email-detail-value" width="62%" style="width:62%;padding:10px 0;border-bottom:${border};font-family:${font};font-size:13px;line-height:1.65;font-weight:600;color:${EMAIL_COLORS.navy};vertical-align:top;text-align:${align};word-break:break-word;overflow-wrap:anywhere;">${row.value}</td>
</tr>`;
  }).join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin:0 0 20px;border-collapse:collapse;">${rendered}</table>`;
}

function emailWhatsApp(lang, dir, intro, buttonLabel) {
  const font = emailFontStack(lang);
  const align = dir === "rtl" ? "right" : "left";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin:2px 0 22px;background-color:${EMAIL_COLORS.cream};border:1px solid #ebdfce;border-collapse:collapse;">
<tr><td style="padding:16px 18px;text-align:${align};">
<p style="margin:0 0 12px;font-family:${font};font-size:13px;line-height:1.7;color:${EMAIL_COLORS.ink};">${intro}</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="${align}" style="border-collapse:separate;">
<tr><td bgcolor="${EMAIL_COLORS.navy}" style="background-color:${EMAIL_COLORS.navy};border-radius:2px;">
<a href="${EMAIL_WHATSAPP_URL}" target="_blank" style="display:inline-block;padding:11px 20px;font-family:${font};font-size:13px;font-weight:600;line-height:1.2;letter-spacing:${lang === "ar" ? "0" : "0.03em"};color:#ffffff;text-decoration:none;">${buttonLabel}</a>
</td></tr>
</table>
</td></tr>
</table>`;
}

function emailFooter(lang, dir, disclaimer) {
  const font = emailFontStack(lang);
  const align = dir === "rtl" ? "right" : "left";
  const brand = lang === "ar" ? "كريستال بيوتي سنتر" : "Crystal Beauty Center";
  const location = lang === "ar" ? "مسقط، سلطنة عمان" : "Muscat, Sultanate of Oman";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin-top:22px;border-top:1px solid ${EMAIL_COLORS.line};border-collapse:collapse;">
<tr><td style="padding:18px 0 0;text-align:${align};">
<p style="margin:0 0 6px;font-family:${font};font-size:12px;font-weight:600;line-height:1.5;color:${EMAIL_COLORS.navy};">${brand}</p>
<p style="margin:0 0 10px;font-family:${font};font-size:12px;line-height:1.65;color:${EMAIL_COLORS.muted};">${location} · <a href="${SITE_URL}" target="_blank" style="color:${EMAIL_COLORS.navy};text-decoration:underline;">crystalbeautycenter.com</a></p>
<p style="margin:0;font-family:${font};font-size:11px;line-height:1.7;color:#7a858e;">${disclaimer}</p>
</td></tr>
</table>`;
}

function emailShell({ lang, dir, title, preheader, content }) {
  const font = emailFontStack(lang);
  return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light only">
<meta name="supported-color-schemes" content="light only">
<title>${escapeHtml(title)}</title>
<style>
@media only screen and (max-width: 620px) {
  .email-wrap { padding: 16px 8px 24px !important; }
  .email-pad { padding: 24px 22px 22px !important; }
  .email-title { font-size: 26px !important; line-height: 1.3 !important; }
  .email-logo { width: 170px !important; }
  .email-detail-label, .email-detail-value { display: block !important; width: 100% !important; }
  .email-detail-label { padding-bottom: 0 !important; border-bottom: 0 !important; }
  .email-detail-value { padding-top: 2px !important; }
}
</style>
</head>
<body style="margin:0;padding:0;background-color:${EMAIL_COLORS.page};color:${EMAIL_COLORS.ink};font-family:${font};-webkit-text-size-adjust:100%;">
<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${EMAIL_COLORS.page}" style="width:100%;background-color:${EMAIL_COLORS.page};border-collapse:collapse;">
<tr><td align="center" class="email-wrap" style="padding:30px 12px 34px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" align="center" class="email-card" style="width:100%;max-width:600px;background-color:${EMAIL_COLORS.card};border:1px solid ${EMAIL_COLORS.line};border-radius:2px;border-collapse:collapse;">
<tr><td align="center" style="padding:26px 32px 20px;border-bottom:1px solid #eee6da;background-color:${EMAIL_COLORS.card};">
<a href="${SITE_URL}" target="_blank" style="display:inline-block;text-decoration:none;border:0;"><img src="${EMAIL_LOGO_URL}" width="190" height="41" alt="Crystal Beauty Center" class="email-logo" style="display:block;width:190px;max-width:100%;height:auto;border:0;outline:none;text-decoration:none;"></a>
</td></tr>
<tr><td class="email-pad" style="padding:30px 32px 26px;text-align:${dir === "rtl" ? "right" : "left"};">${content}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

function buildSalonEmail(booking) {
  const customer = booking.customer;
  const reference = booking.reference;
  const languageLabel = booking.language === "ar" ? "Arabic (ar)" : "English (en)";
  const subject = `${SALON_SUBJECT_PREFIX} (${reference})`;
  const font = emailFontStack("en");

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
    `Thawani session: ${booking.sessionId || "-"}`,
    "",
    `The customer was told that paying the OMR 10 deposit does not confirm an appointment. Contact the customer to arrange and confirm the final appointment. ${SALON_MANUAL_WHATSAPP} remains the manual confirmation number on the website.`,
    "",
    "This is an operational booking notification. The attached PDF is the payment receipt for the OMR 10 advance booking deposit.",
  ];
  const text = lines.join("\n");

  const ltr = (value) => `<span dir="ltr" style="direction:ltr;unicode-bidi:isolate;white-space:nowrap;">${escapeHtml(value)}</span>`;
  const content = `
<p style="margin:0 0 10px;font-family:${font};font-size:11px;font-weight:700;line-height:1.4;letter-spacing:0.14em;text-transform:uppercase;color:${EMAIL_COLORS.goldInk};">Operational notification</p>
<h1 class="email-title" style="margin:0 0 14px;font-family:${font};font-size:30px;line-height:1.2;font-weight:600;letter-spacing:-0.015em;color:${EMAIL_COLORS.navy};">New advance booking deposit</h1>
<p style="margin:0 0 14px;font-family:${font};font-size:15px;line-height:1.75;color:${EMAIL_COLORS.ink};">A new advance booking deposit has been received through Thawani Pay. The branded advance booking deposit invoice and payment receipt (PDF) is attached to this email.</p>
${emailAmountCard("en", "ltr", { label: "Deposit received", caption: "Advance booking deposit · Paid via Thawani Pay" })}
${emailNotice("en", "ltr", { tone: "warning", label: "Appointment status: NOT CONFIRMED", body: '<strong style="color:#10304f;">Crystal Beauty Center must confirm the final appointment with the customer separately.</strong>' })}
${emailDetails("en", "ltr", [
  { label: "Booking reference", value: ltr(reference) },
  { label: "Customer name", value: escapeHtml(customer.fullName) },
  { label: "WhatsApp phone", value: ltr(customer.phone) },
  { label: "Email", value: ltr(customer.email) },
  { label: "Preferred language", value: escapeHtml(languageLabel) },
  { label: "Thawani session", value: ltr(booking.sessionId || "-") },
])}
<p style="margin:0 0 18px;font-family:${font};font-size:14px;line-height:1.75;color:${EMAIL_COLORS.ink};">The customer was told that paying the advance booking deposit does not confirm an appointment. Contact the customer to arrange and confirm the final appointment. ${ltr(EMAIL_WHATSAPP_DISPLAY)} remains the manual confirmation number on the website.</p>
${emailWhatsApp("en", "ltr", `The website WhatsApp contact remains ${ltr(EMAIL_WHATSAPP_DISPLAY)} for manual appointment confirmation.`, "Open WhatsApp line")}
${emailFooter("en", "ltr", "This is an operational booking notification. The attached PDF is the payment receipt for the advance booking deposit.")}
`;

  const html = emailShell({
    lang: "en",
    dir: "ltr",
    title: "Deposit notification — appointment NOT confirmed | Crystal Beauty Center",
    preheader: "New advance booking deposit — appointment NOT confirmed.",
    content,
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
    const font = emailFontStack("ar");
    const ltr = (value) => `<span dir="ltr" style="direction:ltr;unicode-bidi:isolate;white-space:nowrap;">${escapeHtml(value)}</span>`;
    const content = `
<p style="margin:0 0 10px;font-family:${font};font-size:11px;font-weight:700;line-height:1.5;color:${EMAIL_COLORS.goldInk};">تحديث الدفع</p>
<h1 class="email-title" style="margin:0 0 14px;font-family:${font};font-size:30px;line-height:1.35;font-weight:600;color:${EMAIL_COLORS.navy};">تم استلام العربون</h1>
<p style="margin:0 0 14px;font-family:${font};font-size:15px;line-height:1.85;color:${EMAIL_COLORS.ink};">مرحباً ${escapeHtml(customer.fullName)}،</p>
<p style="margin:0 0 14px;font-family:${font};font-size:15px;line-height:1.85;color:${EMAIL_COLORS.ink};">استلمنا عربون الحجز المقدم لموعد ماهفا في كريستال بيوتي سنتر.</p>
${emailAmountCard("ar", "rtl", { label: "عربون الحجز المقدم", caption: "مبلغ ثابت · دفع آمن عبر ثواني باي" })}
${emailNotice("ar", "rtl", { label: "تم استلام الدفع", body: "تم تسجيل دفعتك. ستتواصل معك كريستال بيوتي سنتر عبر واتساب لتأكيد موعدك النهائي." })}
${emailDetails("ar", "rtl", [
  { label: "رقم المرجع", value: ltr(reference) },
  { label: "طريقة الدفع", value: "ثواني باي" },
  { label: "الإيصال", value: "فاتورة عربون الحجز وإيصال الدفع مرفقان بصيغة PDF" },
])}
<p style="margin:0 0 14px;font-family:${font};font-size:14px;line-height:1.85;color:${EMAIL_COLORS.ink};">تم إرفاق فاتورة عربون الحجز وإيصال الدفع بصيغة PDF. هذه الرسالة تحديث للدفع والحجز وليست إيصالاً ضريبياً.</p>
<p style="margin:0 0 18px;font-family:${font};font-size:14px;line-height:1.85;color:${EMAIL_COLORS.ink};">بعد التحقق من الدفع، تُرسل تحديثات الدفع والحجز عبر البريد الإلكتروني.</p>
${emailWhatsApp("ar", "rtl", `لأي استفسار، راسلي كريستال بيوتي سنتر عبر واتساب على ${ltr(EMAIL_WHATSAPP_DISPLAY)}.`, "راسلي عبر واتساب")}
${emailFooter("ar", "rtl", "هذه الرسالة تحديث للدفع والحجز وليست إيصالاً ضريبياً.")}
`;
    const html = emailShell({
      lang: "ar",
      dir: "rtl",
      title: "تم استلام العربون | كريستال بيوتي سنتر",
      preheader: "تحديث عربون الحجز من كريستال بيوتي سنتر.",
      content,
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
  const font = emailFontStack("en");
  const ltr = (value) => `<span dir="ltr" style="direction:ltr;unicode-bidi:isolate;white-space:nowrap;">${escapeHtml(value)}</span>`;
  const content = `
<p style="margin:0 0 10px;font-family:${font};font-size:11px;font-weight:700;line-height:1.4;letter-spacing:0.14em;text-transform:uppercase;color:${EMAIL_COLORS.goldInk};">Payment update</p>
<h1 class="email-title" style="margin:0 0 14px;font-family:${font};font-size:30px;line-height:1.2;font-weight:600;letter-spacing:-0.015em;color:${EMAIL_COLORS.navy};">Deposit received</h1>
<p style="margin:0 0 14px;font-family:${font};font-size:15px;line-height:1.75;color:${EMAIL_COLORS.ink};">Hello ${escapeHtml(customer.fullName)},</p>
<p style="margin:0 0 14px;font-family:${font};font-size:15px;line-height:1.75;color:${EMAIL_COLORS.ink};">We received your advance booking deposit for Mahva at Crystal Beauty Center.</p>
${emailAmountCard("en", "ltr", { label: "Advance booking deposit", caption: "Fixed amount · Paid securely via Thawani Pay" })}
${emailNotice("en", "ltr", { label: "Payment received", body: "Your payment is recorded. Crystal Beauty Center will contact you on WhatsApp to confirm your final appointment." })}
${emailDetails("en", "ltr", [
  { label: "Booking reference", value: ltr(reference) },
  { label: "Payment method", value: "Thawani Pay" },
  { label: "Receipt", value: "PDF invoice and payment receipt attached separately" },
])}
<p style="margin:0 0 14px;font-family:${font};font-size:14px;line-height:1.75;color:${EMAIL_COLORS.ink};">Your advance booking deposit invoice and payment receipt is attached as a PDF. This email is a payment and booking update, not a tax receipt.</p>
<p style="margin:0 0 18px;font-family:${font};font-size:14px;line-height:1.75;color:${EMAIL_COLORS.ink};">After the payment is verified, payment and booking updates are sent by email.</p>
${emailWhatsApp("en", "ltr", `If you have questions, message Crystal Beauty Center on WhatsApp at ${ltr(EMAIL_WHATSAPP_DISPLAY)}.`, "Message us on WhatsApp")}
${emailFooter("en", "ltr", "This email is a payment and booking update, not a tax receipt.")}
`;
  const html = emailShell({
    lang: "en",
    dir: "ltr",
    title: "Deposit received | Crystal Beauty Center",
    preheader: "Your Crystal Beauty Center advance booking deposit update.",
    content,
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
