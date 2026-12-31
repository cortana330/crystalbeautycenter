"use strict";

/**
 * Branded PDF invoice / payment receipt for a verified advance booking deposit.
 *
 * Pure JavaScript (pdf-lib + @pdf-lib/fontkit); no browser, no native code.
 * The salon logo, Latin brand typeface (Jost) and the Arabic-capable Tajawal
 * family are bundled project assets and embedded into the generated PDF,
 * never hotlinked.
 *
 * English bookings receive an English invoice. Arabic bookings
 * (booking.language === "ar") receive a full right-to-left Arabic invoice.
 * Amounts use the official Omani Rial symbol drawn as a crisp vector path, not
 * a Unicode glyph and not the literal text "OMR". One A4 page per invoice.
 */

import { readFileSync } from "node:fs";
import { PDFDocument, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { DEPOSIT_AMOUNT_BAISA } from "./validation.js";

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;

const LOGO_URL = new URL("../../assets/images/logo.png", import.meta.url);
const FONT_URLS = {
  jostRegular: new URL("../../assets/fonts/Jost-Regular.ttf", import.meta.url),
  jostSemiBold: new URL("../../assets/fonts/Jost-SemiBold.ttf", import.meta.url),
  tajawalRegular: new URL("../../assets/fonts/Tajawal-Regular.ttf", import.meta.url),
  tajawalBold: new URL("../../assets/fonts/Tajawal-Bold.ttf", import.meta.url),
};

const BRAND_NAME = "Crystal Beauty Center";
const BRAND_NAME_AR = "كريستال بيوتي سنتر";
const BRAND_WEBSITE = "crystalbeautycenter.com";
const BRAND_EMAIL = "info@crystalbeautycenter.com";
const BRAND_WHATSAPP = "+968 9667 8580";
const COMMERCIAL_REGISTRATION_NUMBER = "1806343";
const VAT_REGISTRATION_NUMBER = "OM1100044303";

const FOOTER_NOTE =
  "This document is an advance booking deposit invoice and payment receipt. It is not a tax invoice.";
const FOOTER_NOTE_AR =
  "هذه الوثيقة فاتورة عربون حجز مقدم وإيصال دفع، وليست فاتورة ضريبية.";
const INVOICE_TITLE = "Advance Booking Deposit Invoice";
const INVOICE_TITLE_AR = "فاتورة عربون الحجز المقدم";

/**
 * Official Omani Rial currency mark used on the Crystal Beauty Center site
 * (deposit pages inline SVG). viewBox: 0 0 922.01 479.53.
 * Drawn via pdf-lib drawSvgPath so it stays sharp at any zoom and never
 * depends on a Unicode currency glyph.
 */
const OMR_SYMBOL_PATH =
  "M922.01,236.09l-59.34,95.95-333.24-.07c25.34,15.62,52.07,30.01,80.14,40.23,7.12,2.58,30.02,10.71,36.24,10.71h179.3l-56.94,96.38c-12.64.7-651.61-.33-755.19-.49-5.78,0-9.89,0-12.13,0h-.85l55.44-95.88h343.63c.12,0-26.38-33.78-38.46-50.94l-264.7-.49,56.43-95.39h173.31c-.8-61.59,16.04-121.33,49.53-172.7,31.83-48.8,63.2-75.17,125.05-58.28,41.3,11.29,78.52,39.73,107.65,70.21l-36.5,142.79c-1.77.36-12.58-12.88-16.95-17.5-37.63-39.81-102.37-90.88-160.53-66.57-14.35,6-29.47,19.14-30.02,35.91-.73,22.61,27.02,49.43,40.69,65.64l517.44.5Z";
const OMR_VIEWBOX_WIDTH = 922.01;
const OMR_VIEWBOX_HEIGHT = 479.53;

const COLORS = {
  navy: rgb(16 / 255, 48 / 255, 79 / 255),
  ink: rgb(21 / 255, 32 / 255, 43 / 255),
  muted: rgb(93 / 255, 104 / 255, 115 / 255),
  line: rgb(228 / 255, 222 / 255, 213 / 255),
  gold: rgb(176 / 255, 141 / 255, 87 / 255),
};

/**
 * Draws a logical RTL line from separate runs placed from right to left.
 * Each run is shaped on its own, so pure Arabic words keep connected
 * right-to-left shaping while Latin words, phone numbers and digit groups stay
 * left-to-right instead of being reordered inside a mixed bidi string.
 * A run immediately before a comma/Arabic comma receives no extra gap.
 */
function drawRtlSegments(page, segments, { rightX, y, size, color = COLORS.ink, gap = 2.2 }, ctx) {
  let cursor = rightX;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    const text = typeof segment === "string" ? segment : segment.text;
    const segSize = typeof segment === "string" ? size : segment.size || size;
    const role = typeof segment === "string" ? "body" : segment.role || "body";
    const prepared = prepareText(text, role, ctx);
    const width = measurePrepared(prepared, segSize);
    drawPrepared(page, prepared, {
      x: cursor,
      y,
      size: segSize,
      color: typeof segment === "string" ? color : segment.color || color,
      align: "right",
    });
    const next = segments[index + 1];
    const nextText = typeof next === "string" ? next : next && next.text;
    let step = typeof segment === "string" ? gap : segment.gapAfter ?? gap;
    if (nextText && /^[،,]/.test(nextText)) step = 0;
    cursor -= width + step;
  }
  return cursor;
}

/**
 * Draws the Arabic date as separate runs. pdf-lib/fontkit shapes pure Arabic
 * and pure numeric tokens correctly, but mixed Arabic + digit runs inside one
 * string can be reordered; laying out each token from the right keeps
 * "31 ديسمبر 2026، 12:12" in its true reading order.
 */
function drawArabicDateRtl(page, issueDate, { rightX, y, size, color }, ctx, gap = 2.4) {
  const match = String(issueDate).match(/^(\S+)\s+(\S+)\s+(\S+?)[،,]\s*(\S+)$/);
  if (!match) return null;
  const [, day, month, year, time] = match;
  return drawRtlSegments(
    page,
    [day, month, year, "،", time],
    { rightX, y, size, color, gap },
    ctx
  );
}

const COPY = {
  en: {
    kicker: "PAYMENT RECEIPT",
    kickerSubtitle: "Advance booking deposit",
    title: INVOICE_TITLE,
    issuedBy: "Issued by Crystal Beauty Center · Muscat, Sultanate of Oman",
    billTo: "BILL TO",
    paymentDetails: "PAYMENT DETAILS",
    email: "Email",
    whatsapp: "WhatsApp",
    invoiceNo: "INVOICE NUMBER",
    issueDate: "ISSUE DATE (ASIA/MUSCAT)",
    paymentMethod: "PAYMENT METHOD",
    paymentMethodValue: "Thawani Pay",
    paymentStatus: "PAYMENT STATUS",
    paymentStatusValue: "PAID",
    bookingRef: "BOOKING REFERENCE",
    description: "DESCRIPTION",
    qty: "QTY",
    amount: "AMOUNT",
    lineDescription: "Advance booking deposit",
    lineDetail: "Mahva appointment · Crystal Beauty Center",
    totalLabel: "Total paid",
    paidLine: "Paid in full via Thawani Pay",
    noticeTitle: "APPOINTMENT NOT CONFIRMED",
    noticeBody:
      "This payment is an advance booking deposit. It does not confirm your appointment. " +
      "Crystal Beauty Center will confirm your appointment separately with you after payment verification.",
    branches: [
      {
        label: "AL KHUWAIR",
        lines: [
          "Building 317, Al Maha Street",
          "Al Khuwair 33, Muscat, Oman",
          "Tel +968 2448 3637",
        ],
      },
      {
        label: "AL MOUJ",
        lines: ["The Walk, 1st Floor", "Al Mouj, Muscat, Oman", "Tel +968 2454 3343"],
      },
      {
        label: "CONTACT",
        lines: [BRAND_WEBSITE, BRAND_EMAIL, `WhatsApp ${BRAND_WHATSAPP}`],
      },
    ],
    crNumberLabel: "CR No.",
    vatNumberLabel: "VAT No.",
    finePrint: FOOTER_NOTE,
  },
  ar: {
    kicker: "إيصال دفع",
    kickerSubtitle: "عربون حجز مقدم",
    title: INVOICE_TITLE_AR,
    issuedBy: "صادرة عن كريستال بيوتي سنتر · مسقط، سلطنة عمان",
    billTo: "الفاتورة إلى",
    paymentDetails: "تفاصيل الدفع",
    email: "البريد الإلكتروني",
    whatsapp: "واتساب",
    invoiceNo: "رقم الفاتورة",
    issueDate: "تاريخ الإصدار بتوقيت مسقط",
    paymentMethod: "طريقة الدفع",
    paymentMethodValue: "ثواني باي",
    paymentStatus: "حالة الدفع",
    paymentStatusValue: "مدفوع",
    bookingRef: "رقم مرجع الحجز",
    description: "الوصف",
    qty: "الكمية",
    amount: "المبلغ",
    lineDescription: "عربون حجز مقدم",
    lineDetail: "موعد ماهفا · كريستال بيوتي سنتر",
    totalLabel: "إجمالي المدفوع",
    paidLine: "تم الدفع كاملاً عبر ثواني باي",
    noticeTitle: "الموعد غير مؤكد",
    noticeBody:
      "هذا المبلغ عربون حجز مقدم، ودفعه لا يؤكد الموعد. " +
      "ستتواصل معك كريستال بيوتي سنتر لتأكيد موعدك النهائي بشكل منفصل بعد التحقق من الدفع.",
    branches: [
      {
        label: "الخوير",
        lines: [
          ["المبنى", "317", "،", "شارع المها"],
          ["الخوير", "33", "،", "مسقط، سلطنة عمان"],
        ],
        phone: "+968 2448 3637",
      },
      {
        label: "الموج",
        lines: ["الووك، الطابق الأول", "الموج، مسقط، سلطنة عمان"],
        phone: "+968 2454 3343",
      },
      {
        label: "التواصل",
        lines: [BRAND_WEBSITE, BRAND_EMAIL],
        phone: BRAND_WHATSAPP,
        phoneLabel: "واتساب",
      },
    ],
    phoneLabel: "هاتف",
    crNumberLabel: "السجل التجاري:",
    vatNumberLabel: "الرقم الضريبي:",
    finePrint: FOOTER_NOTE_AR,
  },
};

const assetCache = new Map();

class InvoiceError extends Error {
  constructor(code) {
    super(code);
    this.name = "InvoiceError";
    this.code = code;
  }
}

function readAsset(url) {
  const key = url.href;
  if (!assetCache.has(key)) {
    let bytes;
    try {
      bytes = readFileSync(url);
    } catch {
      throw new InvoiceError("invoice_assets_unavailable");
    }
    assetCache.set(key, bytes);
  }
  return assetCache.get(key);
}

function cleanText(value, maxLength) {
  if (typeof value !== "string") return "";
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.slice(0, maxLength);
}

function parseDate(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Formats a timestamp in the Oman (Asia/Muscat, GMT+4) timezone used for all
 * customer-facing booking dates. Arabic invoices use an Arabic month name with
 * Latin digits; numeric tokens are laid out as separate runs at render time.
 */
function formatMuscatDate(date, language = "en") {
  if (language === "ar") {
    const parts = new Intl.DateTimeFormat("ar-OM-u-nu-latn", {
      timeZone: "Asia/Muscat",
      day: "numeric",
      month: "long",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(date);
    const values = {};
    for (const part of parts) {
      if (part.type !== "literal") values[part.type] = part.value;
    }
    return `${values.day} ${values.month} ${values.year}، ${values.hour}:${values.minute}`;
  }

  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Muscat",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const values = {};
  for (const part of parts) {
    if (part.type !== "literal") values[part.type] = part.value;
  }
  return `${values.day} ${values.month} ${values.year}, ${values.hour}:${values.minute} (GMT+4)`;
}

function formatAmountFromBaisa(amountBaisa) {
  return (amountBaisa / 1000).toFixed(3);
}

function sanitizeFilenamePart(value) {
  return String(value)
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 96);
}

function normalizeLanguage(value) {
  return typeof value === "string" && value.toLowerCase() === "ar" ? "ar" : "en";
}

/**
 * Pure data model for the invoice. Kept separate from PDF layout so the
 * verified booking fields can be asserted directly and reused by callers.
 */
function buildInvoiceModel(booking) {
  if (!booking || typeof booking !== "object" || Array.isArray(booking)) {
    throw new InvoiceError("invoice_invalid_booking");
  }
  if (booking.status !== "paid") {
    throw new InvoiceError("invoice_not_paid");
  }

  const customer = booking.customer;
  if (!customer || typeof customer !== "object" || Array.isArray(customer)) {
    throw new InvoiceError("invoice_invalid_booking");
  }

  const customerName = cleanText(customer.fullName, 100);
  const customerEmail = cleanText(customer.email, 254);
  const customerPhone = cleanText(customer.phone, 32);
  const reference = cleanText(booking.reference, 100);
  const thawaniInvoice = cleanText(
    booking.thawaniInvoice === undefined || booking.thawaniInvoice === null
      ? ""
      : String(booking.thawaniInvoice),
    80
  );

  if (!customerName || !customerEmail || !customerPhone || !reference) {
    throw new InvoiceError("invoice_invalid_booking");
  }

  const invoiceNumber = thawaniInvoice || reference;
  const filenameReference = sanitizeFilenamePart(reference);
  if (!filenameReference) {
    throw new InvoiceError("invoice_invalid_booking");
  }

  const language = normalizeLanguage(booking.language);
  const paidDate =
    parseDate(booking.paidAt) || parseDate(booking.updatedAt) || new Date();
  const amountValue = formatAmountFromBaisa(DEPOSIT_AMOUNT_BAISA);

  return {
    language,
    invoiceNumber,
    bookingReference: reference,
    issueDate: formatMuscatDate(paidDate, language),
    customer: {
      name: customerName,
      email: customerEmail,
      phone: customerPhone,
    },
    lineItem: {
      description: COPY.en.lineDescription,
      detail: COPY.en.lineDetail,
      quantity: 1,
      amountValue,
      amountLabel: amountValue,
    },
    totalValue: amountValue,
    totalLabel: amountValue,
    currency: "OMR",
    currencySymbol: "OMR_VECTOR",
    commercialRegistration: COMMERCIAL_REGISTRATION_NUMBER,
    vatRegistration: VAT_REGISTRATION_NUMBER,
    paymentStatus: "PAID",
    paymentMethod: "Thawani Pay",
    note: COPY.en.noticeBody,
    filename: `Crystal-Beauty-Center-Deposit-Invoice-${filenameReference}.pdf`,
  };
}

const ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

function containsArabic(text) {
  return ARABIC_RE.test(String(text));
}

function drawLine(page, x1, y1, x2, y2, color, thickness = 0.75, opacity = 1) {
  page.drawLine({
    start: { x: x1, y: y1 },
    end: { x: x2, y: y2 },
    color,
    thickness,
    opacity,
  });
}

async function embedFont(pdfDoc, url) {
  return pdfDoc.embedFont(readAsset(url), { subset: true });
}

async function loadFonts(pdfDoc, model) {
  pdfDoc.registerFontkit(fontkit);
  const language = model.language;

  if (language === "ar") {
    const regular = await embedFont(pdfDoc, FONT_URLS.tajawalRegular);
    const bold = await embedFont(pdfDoc, FONT_URLS.tajawalBold);
    return { regular, strong: bold, allArabic: true };
  }

  const regular = await embedFont(pdfDoc, FONT_URLS.jostRegular);
  const strong = await embedFont(pdfDoc, FONT_URLS.jostSemiBold);
  const needsArabicFallback =
    containsArabic(model.customer.name) ||
    containsArabic(model.invoiceNumber) ||
    containsArabic(model.bookingReference);

  let arabicRegular = null;
  let arabicBold = null;
  if (needsArabicFallback) {
    arabicRegular = await embedFont(pdfDoc, FONT_URLS.tajawalRegular);
    arabicBold = await embedFont(pdfDoc, FONT_URLS.tajawalBold);
  }

  return { regular, strong, arabicRegular, arabicBold, allArabic: false };
}

const charsetCache = new Map();

function charsetFor(font) {
  if (!charsetCache.has(font)) {
    charsetCache.set(font, new Set(font.getCharacterSet()));
  }
  return charsetCache.get(font);
}

function sanitizeForFont(text, font) {
  const charset = charsetFor(font);
  let output = "";
  for (const char of Array.from(String(text))) {
    const codePoint = char.codePointAt(0);
    output += charset.has(codePoint) || codePoint === 0x20 ? char : "?";
  }
  return output;
}

function resolveFont(text, role, ctx) {
  if (ctx.fonts.allArabic) {
    return role === "body" ? ctx.fonts.regular : ctx.fonts.strong;
  }
  if (containsArabic(text)) {
    const fallback = role === "body" ? ctx.fonts.arabicRegular : ctx.fonts.arabicBold;
    return fallback || ctx.fonts.strong;
  }
  if (role === "strong") return ctx.fonts.strong;
  return ctx.fonts.regular;
}

function prepareText(text, role, ctx) {
  const font = resolveFont(String(text), role, ctx);
  return { font, text: sanitizeForFont(String(text), font) };
}

function measurePrepared(prepared, size) {
  return prepared.font.widthOfTextAtSize(prepared.text, size);
}

function fitStringPrepared(prepared, size, maxWidth) {
  if (measurePrepared(prepared, size) <= maxWidth) return prepared.text;
  const chars = Array.from(prepared.text);
  const ellipsis = "...";
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = `${chars.slice(0, mid).join("").trimEnd()}${ellipsis}`;
    if (prepared.font.widthOfTextAtSize(candidate, size) <= maxWidth) low = mid;
    else high = mid - 1;
  }
  const base = chars.slice(0, low).join("").trimEnd();
  return base ? `${base}${ellipsis}` : ellipsis;
}

function wrapText(text, font, size, maxWidth, maxLines = Infinity) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let current = "";

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      current = candidate;
      continue;
    }
    if (current) {
      lines.push(current);
      current = "";
    }
    if (font.widthOfTextAtSize(word, size) <= maxWidth) {
      current = word;
      continue;
    }
    let chunk = "";
    for (const char of Array.from(word)) {
      const next = chunk + char;
      if (chunk && font.widthOfTextAtSize(next, size) > maxWidth) {
        lines.push(chunk);
        chunk = char;
      } else {
        chunk = next;
      }
    }
    current = chunk;
  }
  if (current) lines.push(current);
  if (!lines.length) return [""];

  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    const last = kept[maxLines - 1];
    const prepared = { font, text: last };
    kept[maxLines - 1] = fitStringPrepared(prepared, size, maxWidth);
    return kept;
  }
  return lines;
}

function drawPrepared(page, prepared, { x, y, size, color = COLORS.ink, align = "left" }) {
  const width = measurePrepared(prepared, size);
  let drawX = x;
  if (align === "right") drawX = x - width;
  else if (align === "center") drawX = x - width / 2;
  page.drawText(prepared.text, {
    x: drawX,
    y,
    size,
    font: prepared.font,
    color,
  });
  return width;
}

function drawText(page, text, { x, y, size, color = COLORS.ink, role = "body", align = "left" }, ctx) {
  const prepared = prepareText(text, role, ctx);
  return drawPrepared(page, prepared, { x, y, size, color, align });
}

function drawFittedText(
  page,
  text,
  { x, y, size, minSize = size, maxWidth, color = COLORS.ink, role = "body", align = "left" },
  ctx
) {
  const prepared = prepareText(text, role, ctx);
  let finalSize = size;
  while (finalSize > minSize && measurePrepared(prepared, finalSize) > maxWidth) {
    finalSize = Math.max(minSize, finalSize - 0.25);
  }
  prepared.text = fitStringPrepared(prepared, finalSize, maxWidth);
  return drawPrepared(page, prepared, { x, y, size: finalSize, color, align });
}

function drawRunsRtl(page, runs, rightX, y, ctx, gap = 6) {
  let cursor = rightX;
  for (const run of runs) {
    const prepared = prepareText(run.text, run.role || "body", ctx);
    const width = measurePrepared(prepared, run.size);
    drawPrepared(page, prepared, {
      x: cursor,
      y: run.y ?? y,
      size: run.size,
      color: run.color || COLORS.ink,
      align: "right",
    });
    cursor -= width + gap;
  }
  return cursor;
}

function drawContactLineEn(page, label, value, x, y, maxWidth, ctx) {
  const labelPrepared = prepareText(label, "strong", ctx);
  const labelSize = 6.7;
  const labelWidth = measurePrepared(labelPrepared, labelSize);
  drawPrepared(page, labelPrepared, { x, y, size: labelSize, color: COLORS.muted, align: "left" });

  const valueSize = 8.4;
  const valuePrepared = prepareText(value, "body", ctx);
  const available = Math.max(30, maxWidth - labelWidth - 8);
  let finalSize = valueSize;
  while (finalSize > 7 && measurePrepared(valuePrepared, finalSize) > available) {
    finalSize -= 0.25;
  }
  valuePrepared.text = fitStringPrepared(valuePrepared, finalSize, available);
  drawPrepared(page, valuePrepared, {
    x: x + labelWidth + 8,
    y,
    size: finalSize,
    color: COLORS.ink,
    align: "left",
  });
}

function drawContactLineAr(page, label, value, rightX, y, maxWidth, ctx) {
  const labelPrepared = prepareText(label, "strong", ctx);
  const labelSize = 7.2;
  const labelWidth = measurePrepared(labelPrepared, labelSize);
  drawPrepared(page, labelPrepared, { x: rightX, y, size: labelSize, color: COLORS.muted, align: "right" });

  const valueSize = 8.2;
  const valuePrepared = prepareText(value, "body", ctx);
  const available = Math.max(30, maxWidth - labelWidth - 8);
  let finalSize = valueSize;
  while (finalSize > 6.8 && measurePrepared(valuePrepared, finalSize) > available) {
    finalSize -= 0.25;
  }
  valuePrepared.text = fitStringPrepared(valuePrepared, finalSize, available);
  drawPrepared(page, valuePrepared, {
    x: rightX - labelWidth - 8,
    y,
    size: finalSize,
    color: COLORS.ink,
    align: "right",
  });
}

/**
 * Draws the official Omani Rial mark from the inline SVG path followed by an
 * amount (for example 10.000). No literal "OMR" text is emitted; the mark is
 * vector and scales cleanly with the requested type size.
 */
function drawAmount(page, amount, { x, y, size, font, color = COLORS.navy, align = "left" }) {
  const symbolHeight = size * 0.55;
  const symbolWidth = symbolHeight * (OMR_VIEWBOX_WIDTH / OMR_VIEWBOX_HEIGHT);
  const gap = size * 0.25;
  const textWidth = font.widthOfTextAtSize(amount, size);
  const totalWidth = symbolWidth + gap + textWidth;

  let startX = x;
  if (align === "right") startX = x - totalWidth;
  else if (align === "center") startX = x - totalWidth / 2;

  // drawSvgPath's x/y anchor is the top-left of the SVG path, with SVG y down.
  page.drawSvgPath(OMR_SYMBOL_PATH, {
    x: startX,
    y: y + size * 0.65,
    scale: symbolHeight / OMR_VIEWBOX_HEIGHT,
    color,
  });
  page.drawText(amount, {
    x: startX + symbolWidth + gap,
    y,
    size,
    font,
    color,
  });
  return totalWidth;
}

async function drawInvoicePage(pdfDoc, model) {
  const language = model.language;
  const rtl = language === "ar";
  const copy = COPY[language];
  const fonts = await loadFonts(pdfDoc, model);
  const ctx = { fonts, model, language, rtl };

  const logoImage = await pdfDoc.embedPng(readAsset(LOGO_URL));
  const page = pdfDoc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);

  const LEFT = 54;
  const RIGHT = PAGE_WIDTH - 54;
  const CONTENT_WIDTH = RIGHT - LEFT;
  const startX = rtl ? RIGHT : LEFT;
  const align = rtl ? "right" : "left";

  // --- Header -------------------------------------------------------------
  const logoWidth = 152;
  const logoHeight = logoWidth * (104 / 480);
  const logoTop = PAGE_HEIGHT - 54;
  const logoX = rtl ? RIGHT - logoWidth : LEFT;
  page.drawImage(logoImage, {
    x: logoX,
    y: logoTop - logoHeight,
    width: logoWidth,
    height: logoHeight,
  });

  // Verified legal registration numbers sit directly below the logo mark,
  // aligned to the same side as the logo, and never in the footer.
  if (rtl) {
    drawRtlSegments(
      page,
      [
        { text: copy.crNumberLabel, role: "strong", size: 7.3, color: COLORS.navy },
        { text: model.commercialRegistration, role: "body", size: 7.6, color: COLORS.navy },
        { text: "·", role: "body", size: 7.6, color: COLORS.muted },
        { text: copy.vatNumberLabel, role: "strong", size: 7.3, color: COLORS.navy },
        { text: model.vatRegistration, role: "body", size: 7.6, color: COLORS.navy },
      ],
      { rightX: RIGHT, y: 741, size: 7.6, color: COLORS.navy, gap: 3.2 },
      ctx
    );
  } else {
    drawText(
      page,
      `${copy.crNumberLabel} ${model.commercialRegistration} · ${copy.vatNumberLabel} ${model.vatRegistration}`,
      { x: LEFT, y: 741, size: 7.0, color: COLORS.navy, role: "strong", align: "left" },
      ctx
    );
  }

  const headerTextX = rtl ? LEFT : RIGHT;
  const headerAlign = rtl ? "left" : "right";
  drawText(
    page,
    copy.kicker,
    { x: headerTextX, y: 781, size: rtl ? 9.2 : 7.2, color: COLORS.gold, role: "strong", align: headerAlign },
    ctx
  );
  drawText(
    page,
    copy.kickerSubtitle,
    { x: headerTextX, y: 766, size: rtl ? 8.8 : 8.4, color: COLORS.muted, role: "body", align: headerAlign },
    ctx
  );

  const headerRuleY = 727;
  drawLine(page, LEFT, headerRuleY, RIGHT, headerRuleY, COLORS.gold, 0.8, 0.9);

  // --- Title --------------------------------------------------------------
  const titlePrepared = prepareText(copy.title, "strong", ctx);
  let titleSize = rtl ? 22.5 : 27;
  while (titleSize > 18 && measurePrepared(titlePrepared, titleSize) > CONTENT_WIDTH) {
    titleSize -= 0.5;
  }
  drawPrepared(page, titlePrepared, {
    x: startX,
    y: 698,
    size: titleSize,
    color: COLORS.navy,
    align,
  });
  drawText(
    page,
    copy.issuedBy,
    { x: startX, y: 681, size: rtl ? 8.8 : 8.5, color: COLORS.muted, role: "body", align },
    ctx
  );

  // --- Customer + payment metadata ---------------------------------------
  const colGap = 18;
  const colWidth = (CONTENT_WIDTH - colGap) / 2;
  const leftColX = LEFT;
  const rightColX = LEFT + colWidth + colGap;
  const billRight = rightColX + colWidth;
  const detailsRight = leftColX + colWidth;

  const billAnchor = rtl ? RIGHT : LEFT;
  const billMaxWidth = colWidth;
  const detailsAnchor = rtl ? detailsRight : rightColX;
  const detailsMaxWidth = colWidth;

  const infoTopY = 660;
  const sectionLabelStyle = { size: 7.0, color: COLORS.navy, role: "strong", align };

  drawText(page, copy.billTo, { x: billAnchor, y: infoTopY, ...sectionLabelStyle }, ctx);
  drawText(page, copy.paymentDetails, { x: detailsAnchor, y: infoTopY, ...sectionLabelStyle }, ctx);

  // Customer name
  drawFittedText(
    page,
    model.customer.name,
    {
      x: billAnchor,
      y: 640,
      size: 12.5,
      minSize: 10.5,
      maxWidth: billMaxWidth,
      color: COLORS.navy,
      role: "strong",
      align,
    },
    ctx
  );

  // Customer contact lines
  if (rtl) {
    drawContactLineAr(page, copy.email, model.customer.email, RIGHT, 622, billMaxWidth, ctx);
    drawContactLineAr(page, copy.whatsapp, model.customer.phone, RIGHT, 606, billMaxWidth, ctx);
  } else {
    drawContactLineEn(page, copy.email, model.customer.email, LEFT, 622, billMaxWidth, ctx);
    drawContactLineEn(page, copy.whatsapp, model.customer.phone, LEFT, 606, billMaxWidth, ctx);
  }

  // Payment detail rows: stacked label/value pairs on the opposite column.
  const detailRows = [
    { label: copy.invoiceNo, value: model.invoiceNumber, role: "strong", size: 8.4 },
    { label: copy.issueDate, value: model.issueDate, role: "body", size: 8.4, isDate: true },
    { label: copy.paymentMethod, value: copy.paymentMethodValue, role: "body", size: 8.6 },
    { label: copy.paymentStatus, value: copy.paymentStatusValue, role: "strong", size: 8.6 },
    { label: copy.bookingRef, value: model.bookingReference, role: "strong", size: 8.0 },
  ];
  let detailLabelY = 642;
  for (const row of detailRows) {
    drawText(
      page,
      row.label,
      { x: detailsAnchor, y: detailLabelY, size: 6.4, color: COLORS.muted, role: "strong", align },
      ctx
    );
    const valueColor = row.role === "strong" ? COLORS.navy : COLORS.ink;
    let drewArabicDate = false;
    if (rtl && row.isDate) {
      const endX = drawArabicDateRtl(
        page,
        row.value,
        { rightX: detailsAnchor, y: detailLabelY - 10.5, size: row.size, color: valueColor },
        ctx
      );
      drewArabicDate = endX !== null;
    }
    if (!drewArabicDate) {
      drawFittedText(
        page,
        row.value,
        {
          x: detailsAnchor,
          y: detailLabelY - 10.5,
          size: row.size,
          minSize: 7.0,
          maxWidth: detailsMaxWidth,
          color: valueColor,
          role: row.role,
          align,
        },
        ctx
      );
    }
    detailLabelY -= 21;
  }

  // --- Line item ----------------------------------------------------------
  const tableHeaderY = 500;
  const tableRuleY = 492;
  const rowMainY = 468;
  const rowDetailY = 453;
  const rowRuleY = 438;
  const totalY = 412;
  const qtyXEn = 430;
  const qtyXAr = PAGE_WIDTH - qtyXEn;

  const headerStyle = { size: 6.7, color: COLORS.muted, role: "strong" };
  if (rtl) {
    drawText(page, copy.description, { x: RIGHT, y: tableHeaderY, ...headerStyle, align: "right" }, ctx);
    drawText(page, copy.qty, { x: qtyXAr, y: tableHeaderY, ...headerStyle, align: "center" }, ctx);
    drawText(page, copy.amount, { x: LEFT, y: tableHeaderY, ...headerStyle, align: "left" }, ctx);
  } else {
    drawText(page, copy.description, { x: LEFT, y: tableHeaderY, ...headerStyle, align: "left" }, ctx);
    drawText(page, copy.qty, { x: qtyXEn, y: tableHeaderY, ...headerStyle, align: "center" }, ctx);
    drawText(page, copy.amount, { x: RIGHT, y: tableHeaderY, ...headerStyle, align: "right" }, ctx);
  }
  drawLine(page, LEFT, tableRuleY, RIGHT, tableRuleY, COLORS.line, 0.8);

  drawText(
    page,
    copy.lineDescription,
    {
      x: startX,
      y: rowMainY,
      size: 10.5,
      color: COLORS.navy,
      role: "strong",
      align,
    },
    ctx
  );
  drawText(
    page,
    copy.lineDetail,
    {
      x: startX,
      y: rowDetailY,
      size: 8.1,
      color: COLORS.muted,
      role: "body",
      align,
    },
    ctx
  );
  drawText(
    page,
    "1",
    {
      x: rtl ? qtyXAr : qtyXEn,
      y: rowMainY,
      size: 9,
      color: COLORS.ink,
      role: "body",
      align: "center",
    },
    ctx
  );

  const amountFont = fonts.strong;
  const amountText = sanitizeForFont(model.lineItem.amountValue, amountFont);
  drawAmount(page, amountText, {
    x: rtl ? LEFT : RIGHT,
    y: rowMainY,
    size: 11,
    font: amountFont,
    color: COLORS.navy,
    align: rtl ? "left" : "right",
  });
  drawLine(page, LEFT, rowRuleY, RIGHT, rowRuleY, COLORS.line, 0.8);

  // Total row
  const totalAmountSize = 14;
  const totalWidth = drawAmount(page, amountText, {
    x: rtl ? LEFT : RIGHT,
    y: totalY,
    size: totalAmountSize,
    font: amountFont,
    color: COLORS.navy,
    align: rtl ? "left" : "right",
  });
  const totalLabelSize = rtl ? 8.8 : 8.4;
  if (rtl) {
    drawText(
      page,
      copy.totalLabel,
      {
        x: LEFT + totalWidth + 12,
        y: totalY,
        size: totalLabelSize,
        color: COLORS.muted,
        role: "body",
        align: "left",
      },
      ctx
    );
    drawText(
      page,
      copy.paidLine,
      { x: RIGHT, y: totalY, size: 8.2, color: COLORS.muted, role: "body", align: "right" },
      ctx
    );
  } else {
    drawText(
      page,
      copy.totalLabel,
      {
        x: RIGHT - totalWidth - 12,
        y: totalY,
        size: totalLabelSize,
        color: COLORS.muted,
        role: "body",
        align: "right",
      },
      ctx
    );
    drawText(
      page,
      copy.paidLine,
      { x: LEFT, y: totalY, size: 8.2, color: COLORS.muted, role: "body", align: "left" },
      ctx
    );
  }

  // --- Appointment confirmation notice ------------------------------------
  const noticeTitleY = 374;
  const noticeBodySize = rtl ? 9.0 : 8.8;
  const noticeLineHeight = rtl ? 14 : 13;
  const noticeTextX = rtl ? RIGHT - 14 : LEFT + 14;
  const noticeMaxWidth = CONTENT_WIDTH - 28;
  const noticeTitleSize = rtl ? 8.4 : 7.6;
  const noticeBodyPrepared = prepareText(copy.noticeBody, "body", ctx);
  const noticeLines = wrapText(
    noticeBodyPrepared.text,
    noticeBodyPrepared.font,
    noticeBodySize,
    noticeMaxWidth
  );

  drawText(
    page,
    copy.noticeTitle,
    {
      x: noticeTextX,
      y: noticeTitleY,
      size: noticeTitleSize,
      color: COLORS.navy,
      role: "strong",
      align,
    },
    ctx
  );

  let noticeBodyY = noticeTitleY - 17;
  for (let index = 0; index < noticeLines.length; index += 1) {
    drawPrepared(
      page,
      { font: noticeBodyPrepared.font, text: noticeLines[index] },
      {
        x: noticeTextX,
        y: noticeBodyY,
        size: noticeBodySize,
        color: COLORS.ink,
        align,
      }
    );
    if (index < noticeLines.length - 1) noticeBodyY -= noticeLineHeight;
  }

  const accentX = rtl ? RIGHT - 1.5 : LEFT;
  const accentTop = noticeTitleY + 8;
  const accentBottom = noticeBodyY - 4;
  page.drawRectangle({
    x: accentX,
    y: accentBottom,
    width: 1.5,
    height: accentTop - accentBottom,
    color: COLORS.gold,
  });

  // --- Footer -------------------------------------------------------------
  const footerRuleY = 192;
  drawLine(page, LEFT, footerRuleY, RIGHT, footerRuleY, COLORS.line, 0.8);

  const footerLabelY = 171;
  const footerLineYs = [155, 141, 127];
  const columnOffsets = [0, 168, 334];
  const footerMaxWidth = 150;

  if (rtl) {
    for (let index = 0; index < copy.branches.length; index += 1) {
      const branch = copy.branches[index];
      const rightEdge = RIGHT - columnOffsets[index];
      drawText(
        page,
        branch.label,
        { x: rightEdge, y: footerLabelY, size: 7.4, color: COLORS.navy, role: "strong", align: "right" },
        ctx
      );
      for (let lineIndex = 0; lineIndex < branch.lines.length; lineIndex += 1) {
        const footerLine = branch.lines[lineIndex];
        if (Array.isArray(footerLine)) {
          drawRtlSegments(
            page,
            footerLine,
            { rightX: rightEdge, y: footerLineYs[lineIndex], size: 7.7, color: COLORS.muted, gap: 2.0 },
            ctx
          );
        } else {
          drawFittedText(
            page,
            footerLine,
            {
              x: rightEdge,
              y: footerLineYs[lineIndex],
              size: 7.7,
              minSize: 6.6,
              maxWidth: footerMaxWidth,
              color: COLORS.muted,
              role: "body",
              align: "right",
            },
            ctx
          );
        }
      }
      if (branch.phone) {
        const phoneY = footerLineYs[branch.lines.length];
        const phoneLabel = branch.phoneLabel || copy.phoneLabel;
        drawRunsRtl(
          page,
          [
            { text: phoneLabel, role: "body", size: 7.7, color: COLORS.muted },
            { text: branch.phone, role: "body", size: 7.7, color: COLORS.muted },
          ],
          rightEdge,
          phoneY,
          ctx,
          4
        );
      }
    }
  } else {
    for (let index = 0; index < copy.branches.length; index += 1) {
      const branch = copy.branches[index];
      const colX = LEFT + columnOffsets[index];
      drawText(
        page,
        branch.label,
        { x: colX, y: footerLabelY, size: 7.0, color: COLORS.navy, role: "strong", align: "left" },
        ctx
      );
      for (let lineIndex = 0; lineIndex < branch.lines.length; lineIndex += 1) {
        drawFittedText(
          page,
          branch.lines[lineIndex],
          {
            x: colX,
            y: footerLineYs[lineIndex],
            size: 7.6,
            minSize: 6.6,
            maxWidth: footerMaxWidth,
            color: COLORS.muted,
            role: "body",
            align: "left",
          },
          ctx
        );
      }
    }
  }

  drawFittedText(
    page,
    copy.finePrint,
    {
      x: startX,
      y: 58,
      size: rtl ? 7.6 : 7.4,
      minSize: 6.6,
      maxWidth: CONTENT_WIDTH,
      color: COLORS.muted,
      role: "body",
      align,
    },
    ctx
  );
}

async function renderInvoicePdf(model) {
  const pdfDoc = await PDFDocument.create();
  const isArabic = model.language === "ar";
  const brand = isArabic ? BRAND_NAME_AR : BRAND_NAME;
  const title = isArabic ? INVOICE_TITLE_AR : INVOICE_TITLE;

  pdfDoc.setTitle(`${title} ${model.invoiceNumber}`);
  pdfDoc.setAuthor(brand);
  pdfDoc.setSubject(
    isArabic
      ? `${COPY.ar.kickerSubtitle} — إيصال دفع`
      : "Advance booking deposit payment receipt"
  );
  pdfDoc.setKeywords([
    brand,
    isArabic ? "عربون حجز" : "Advance Booking Deposit",
    isArabic ? "فاتورة" : "Invoice",
    isArabic ? "إيصال دفع" : "Payment Receipt",
    model.bookingReference,
  ]);
  pdfDoc.setCreator(brand);
  pdfDoc.setProducer(brand);

  await drawInvoicePage(pdfDoc, model);
  return pdfDoc.save();
}

/**
 * Generates the branded PDF invoice for a paid booking.
 *
 * Returns { bytes, base64, filename, invoiceNumber, model }. Any failure is
 * surfaced as a safe InvoiceError code so callers can record a failed channel
 * and retry later instead of sending an email without the promised attachment.
 */
async function buildInvoicePdf(booking) {
  const model = buildInvoiceModel(booking);
  let bytes;
  try {
    bytes = await renderInvoicePdf(model);
  } catch (error) {
    if (error instanceof InvoiceError) throw error;
    throw new InvoiceError("invoice_generation_failed");
  }
  return {
    bytes,
    base64: Buffer.from(bytes).toString("base64"),
    filename: model.filename,
    invoiceNumber: model.invoiceNumber,
    model,
  };
}

export {
  FOOTER_NOTE,
  BRAND_EMAIL,
  BRAND_NAME,
  BRAND_WEBSITE,
  BRAND_WHATSAPP,
  COMMERCIAL_REGISTRATION_NUMBER,
  INVOICE_TITLE,
  OMR_SYMBOL_PATH,
  VAT_REGISTRATION_NUMBER,
  InvoiceError,
  buildInvoiceModel,
  buildInvoicePdf,
  formatMuscatDate,
};
