"use strict";

/**
 * Branded PDF invoice for a verified OMR 10 advance booking deposit.
 *
 * Pure JavaScript (pdf-lib + @pdf-lib/fontkit); no browser, no native code.
 * The salon logo and the optional Arabic-capable fallback font are bundled as
 * project assets and embedded into the generated PDF, never hotlinked.
 *
 * The document is always issued in English. Customer-provided strings that
 * fall outside the standard WinAnsi character set (for example an Arabic
 * customer name) are rendered with the embedded Tajawal font, which supports
 * Arabic shaping and right-to-left text without adding native dependencies.
 */

import { readFileSync } from "node:fs";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { DEPOSIT_AMOUNT_BAISA } from "./validation.js";

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;

const LOGO_URL = new URL("../../assets/images/logo.png", import.meta.url);
const UNICODE_REGULAR_URL = new URL("../../assets/fonts/Tajawal-Regular.ttf", import.meta.url);
const UNICODE_BOLD_URL = new URL("../../assets/fonts/Tajawal-Bold.ttf", import.meta.url);

const BRAND_NAME = "Crystal Beauty Center";
const BRAND_WEBSITE = "crystalbeautycenter.com";
const BRAND_EMAIL = "info@crystalbeautycenter.com";
const BRAND_WHATSAPP = "+968 9667 8580";
const BRANCHES = [
  {
    name: "AL KHUWAIR",
    lines: [
      "Building 317, Al Maha Street",
      "Al Khuwair 33, Muscat, Oman",
      "Tel +968 2448 3637",
    ],
  },
  {
    name: "AL MOUJ",
    lines: ["The Walk, 1st Floor", "Al Mouj, Muscat, Oman", "Tel +968 2454 3343"],
  },
  {
    name: "CONTACT",
    lines: [BRAND_WEBSITE, BRAND_EMAIL, `WhatsApp ${BRAND_WHATSAPP}`],
  },
];

const FOOTER_NOTE =
  "This document is an advance booking deposit invoice and payment receipt. It is not a tax invoice.";

const COLORS = {
  navyDeep: rgb(10 / 255, 35 / 255, 56 / 255),
  navy: rgb(16 / 255, 48 / 255, 79 / 255),
  ink: rgb(21 / 255, 32 / 255, 43 / 255),
  muted: rgb(93 / 255, 104 / 255, 115 / 255),
  ivory: rgb(250 / 255, 248 / 255, 244 / 255),
  cream: rgb(243 / 255, 237 / 255, 229 / 255),
  sand: rgb(236 / 255, 228 / 255, 217 / 255),
  line: rgb(231 / 255, 225 / 255, 216 / 255),
  gold: rgb(176 / 255, 141 / 255, 87 / 255),
  goldLight: rgb(216 / 255, 183 / 255, 124 / 255),
  white: rgb(1, 1, 1),
  footerMuted: rgb(170 / 255, 183 / 255, 196 / 255),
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
 * customer-facing booking dates.
 */
function formatMuscatDate(date) {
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

function formatOmrFromBaisa(amountBaisa) {
  return `OMR ${(amountBaisa / 1000).toFixed(3)}`;
}

function sanitizeFilenamePart(value) {
  return String(value)
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 96);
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

  const paidDate =
    parseDate(booking.paidAt) || parseDate(booking.updatedAt) || new Date();
  const amountLabel = formatOmrFromBaisa(DEPOSIT_AMOUNT_BAISA);

  return {
    invoiceNumber,
    bookingReference: reference,
    issueDate: formatMuscatDate(paidDate),
    customer: {
      name: customerName,
      email: customerEmail,
      phone: customerPhone,
    },
    lineItem: {
      description: "Advance booking deposit",
      detail: "Mahva appointment · Crystal Beauty Center",
      quantity: 1,
      amountLabel,
    },
    totalLabel: amountLabel,
    currency: "OMR",
    paymentStatus: "PAID",
    paymentMethod: "Thawani Pay",
    note:
      "This payment is an advance booking deposit. It does not confirm your appointment. " +
      "Crystal Beauty Center will confirm the appointment separately with you after payment verification.",
    filename: `Crystal-Beauty-Center-Deposit-Invoice-${filenameReference}.pdf`,
  };
}

function widthOf(text, font, size) {
  return font.widthOfTextAtSize(text, size);
}

function fitSingleLine(text, font, size, maxWidth) {
  if (widthOf(text, font, size) <= maxWidth) return text;
  const ellipsis = "...";
  const chars = Array.from(text);
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = `${chars.slice(0, mid).join("").trimEnd()}${ellipsis}`;
    if (widthOf(candidate, font, size) <= maxWidth) low = mid;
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
    if (widthOf(candidate, font, size) <= maxWidth) {
      current = candidate;
      continue;
    }
    if (current) {
      lines.push(current);
      current = "";
    }
    if (widthOf(word, font, size) <= maxWidth) {
      current = word;
      continue;
    }
    // Break a single oversized token (for example a very long email) safely.
    let chunk = "";
    for (const char of Array.from(word)) {
      const next = chunk + char;
      if (chunk && widthOf(next, font, size) > maxWidth) {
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
    kept[maxLines - 1] = fitSingleLine(`${last} ...`, font, size, maxWidth);
    return kept;
  }
  return lines;
}

function createTextRenderer(pdfDoc, fonts) {
  const latinCharset = new Set(fonts.regular.getCharacterSet());
  const unicodeSets = new Map();
  const fixedFont = (bold) => (bold ? fonts.bold : fonts.regular);

  function unicodeSetFor(font) {
    if (!unicodeSets.has(font)) {
      unicodeSets.set(font, new Set(font.getCharacterSet()));
    }
    return unicodeSets.get(font);
  }

  function filterForCharset(text, charset) {
    let output = "";
    for (const char of Array.from(text)) {
      output += charset.has(char.codePointAt(0)) ? char : "?";
    }
    return output;
  }

  /**
   * Chooses the standard Helvetica face when every character is WinAnsi
   * encodable, otherwise the embedded Unicode fallback (Tajawal). This keeps
   * the common English invoice on tiny standard fonts while refusing to emit
   * broken Arabic or other non-Latin customer names.
   */
  function resolve(text, bold = false, allowUnicode = true) {
    const latin = fixedFont(bold);
    let needsUnicode = false;
    for (const char of Array.from(text)) {
      if (!latinCharset.has(char.codePointAt(0))) {
        needsUnicode = true;
        break;
      }
    }
    if (!needsUnicode) return { font: latin, text };

    const unicode = bold ? fonts.unicodeBold : fonts.unicodeRegular;
    if (allowUnicode && unicode) {
      return {
        font: unicode,
        text: filterForCharset(text, unicodeSetFor(unicode)),
      };
    }
    return { font: latin, text: filterForCharset(text, latinCharset) };
  }

  function draw(page, text, options) {
    const {
      x,
      y,
      size,
      color = COLORS.ink,
      bold = false,
      align = "left",
    } = options;
    const resolved = resolve(String(text), bold);
    const width = widthOf(resolved.text, resolved.font, size);
    let drawX = x;
    if (align === "right") drawX = x - width;
    else if (align === "center") drawX = x - width / 2;
    page.drawText(resolved.text, {
      x: drawX,
      y,
      size,
      font: resolved.font,
      color,
    });
    return width;
  }

  function drawFixed(page, text, options) {
    const resolved = resolve(String(text), Boolean(options.bold), false);
    const size = options.size;
    const width = widthOf(resolved.text, resolved.font, size);
    let drawX = options.x;
    if (options.align === "right") drawX = options.x - width;
    else if (options.align === "center") drawX = options.x - width / 2;
    page.drawText(resolved.text, {
      x: drawX,
      y: options.y,
      size,
      font: resolved.font,
      color: options.color || COLORS.ink,
    });
    return width;
  }

  return {
    resolve,
    draw,
    drawFixed,
    measure(text, bold = false, allowUnicode = true) {
      return resolve(String(text), bold, allowUnicode);
    },
  };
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

function drawBadge(page, text, { x, y, width, height, font, color, fill }) {
  page.drawRectangle({ x, y, width, height, color: fill });
  const textWidth = font.widthOfTextAtSize(text, 8.5);
  const textHeight = font.heightAtSize(8.5, { descender: false });
  page.drawText(text, {
    x: x + (width - textWidth) / 2,
    y: y + (height - textHeight) / 2,
    size: 8.5,
    font,
    color,
  });
}

// Kept intentionally short so the invoice title is never asserted from a
// truncated alternate string.
const INVOICE_TITLE = "Advance Booking Deposit Invoice";

async function drawInvoicePage(pdfDoc, model) {
  const regular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const dynamicFields = [
    model.customer.name,
    model.customer.email,
    model.customer.phone,
    model.invoiceNumber,
    model.bookingReference,
  ];
  const latinCharset = new Set(regular.getCharacterSet());
  const needsUnicode = dynamicFields.some((value) =>
    Array.from(value).some((char) => !latinCharset.has(char.codePointAt(0)))
  );

  let unicodeRegular = null;
  let unicodeBold = null;
  const fonts = { regular, bold, unicodeRegular, unicodeBold };
  if (needsUnicode) {
    pdfDoc.registerFontkit(fontkit);
    unicodeRegular = await pdfDoc.embedFont(readAsset(UNICODE_REGULAR_URL), {
      subset: true,
    });
    unicodeBold = await pdfDoc.embedFont(readAsset(UNICODE_BOLD_URL), {
      subset: true,
    });
    fonts.unicodeRegular = unicodeRegular;
    fonts.unicodeBold = unicodeBold;
  }

  const text = createTextRenderer(pdfDoc, fonts);
  const logoImage = await pdfDoc.embedPng(readAsset(LOGO_URL));

  const page = pdfDoc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  const card = { x: 28, y: 30, width: 539.28, height: 781.89 };
  const left = 54;
  const right = 541.28;
  const contentWidth = right - left;

  // Page background and paper card.
  page.drawRectangle({
    x: 0,
    y: 0,
    width: PAGE_WIDTH,
    height: PAGE_HEIGHT,
    color: COLORS.ivory,
  });
  page.drawRectangle({ ...card, color: COLORS.white });

  // Top navy band with a thin champagne-gold rule.
  const cardTop = card.y + card.height;
  page.drawRectangle({
    x: card.x,
    y: cardTop - 10,
    width: card.width,
    height: 10,
    color: COLORS.navyDeep,
  });
  page.drawRectangle({
    x: card.x,
    y: cardTop - 11.5,
    width: card.width,
    height: 1.5,
    color: COLORS.gold,
  });

  // Header: embedded logo left, receipt summary right.
  const logoWidth = 154;
  const logoHeight = (logoWidth * logoImage.height) / logoImage.width;
  page.drawImage(logoImage, {
    x: left,
    y: 748,
    width: logoWidth,
    height: logoHeight,
  });

  text.drawFixed(page, "PAYMENT RECEIPT", {
    x: right,
    y: 775,
    size: 8.5,
    bold: true,
    color: COLORS.gold,
    align: "right",
  });
  text.draw(page, model.totalLabel, {
    x: right,
    y: 751,
    size: 21,
    bold: true,
    color: COLORS.navyDeep,
    align: "right",
  });
  text.drawFixed(page, "Advance booking deposit", {
    x: right,
    y: 737,
    size: 8.5,
    color: COLORS.muted,
    align: "right",
  });

  drawLine(page, left, 722, right, 722, COLORS.gold, 0.9);

  // Invoice title and PAID status badge.
  text.drawFixed(page, INVOICE_TITLE, {
    x: left,
    y: 699,
    size: 17,
    bold: true,
    color: COLORS.navyDeep,
  });
  text.drawFixed(page, "PAYMENT STATUS", {
    x: right - 64,
    y: 697,
    size: 7,
    bold: true,
    color: COLORS.muted,
    align: "right",
  });
  drawBadge(page, model.paymentStatus, {
    x: right - 54,
    y: 690,
    width: 54,
    height: 18,
    font: bold,
    color: COLORS.white,
    fill: COLORS.navyDeep,
  });
  text.drawFixed(
    page,
    "Issued by Crystal Beauty Center · Muscat, Sultanate of Oman",
    {
      x: left,
      y: 685,
      size: 8.5,
      color: COLORS.muted,
    }
  );

  // Detail panels.
  const panelTop = 660;
  const panelBottom = 534;
  const leftPanel = { x: left, y: panelBottom, width: 236, height: panelTop - panelBottom };
  const rightPanel = {
    x: 302,
    y: panelBottom,
    width: right - 302,
    height: panelTop - panelBottom,
  };
  for (const panel of [leftPanel, rightPanel]) {
    page.drawRectangle({ ...panel, color: COLORS.ivory });
    page.drawRectangle({
      x: panel.x,
      y: panel.y + panel.height - 1.5,
      width: panel.width,
      height: 1.5,
      color: COLORS.gold,
    });
  }

  // Bill To.
  const billX = leftPanel.x + 16;
  const billMaxWidth = leftPanel.width - 32;
  text.drawFixed(page, "BILL TO", {
    x: billX,
    y: 643,
    size: 7.2,
    bold: true,
    color: COLORS.muted,
  });

  const nameResolved = text.measure(model.customer.name, true);
  const nameLines = wrapText(
    nameResolved.text,
    nameResolved.font,
    11.5,
    billMaxWidth,
    2
  );
  let billY = 625;
  for (const line of nameLines) {
    text.draw(page, line, {
      x: billX,
      y: billY,
      size: 11.5,
      bold: true,
      color: COLORS.navyDeep,
    });
    billY -= 14.5;
  }
  // Keep email/phone aligned whether the name consumed one or two lines.
  const detailStartY = nameLines.length > 1 ? 592 : 603;

  const emailResolved = text.measure(model.customer.email, false);
  const emailLine = fitSingleLine(
    emailResolved.text,
    emailResolved.font,
    8.8,
    billMaxWidth - 48
  );
  text.drawFixed(page, "Email", {
    x: billX,
    y: detailStartY,
    size: 8.2,
    color: COLORS.muted,
  });
  text.draw(page, emailLine, {
    x: billX + 48,
    y: detailStartY,
    size: 8.8,
    color: COLORS.ink,
  });

  const phoneResolved = text.measure(model.customer.phone, false);
  const phoneLine = fitSingleLine(
    phoneResolved.text,
    phoneResolved.font,
    8.8,
    billMaxWidth - 58
  );
  text.drawFixed(page, "WhatsApp", {
    x: billX,
    y: detailStartY - 17,
    size: 8.2,
    color: COLORS.muted,
  });
  text.draw(page, phoneLine, {
    x: billX + 58,
    y: detailStartY - 17,
    size: 8.8,
    color: COLORS.ink,
  });

  // Payment / invoice metadata.
  const metaX = rightPanel.x + 16;
  const metaMaxWidth = rightPanel.width - 32;
  const metaRows = [
    { label: "INVOICE NO.", value: model.invoiceNumber, bold: true, size: 9 },
    {
      label: "ISSUE DATE (ASIA/MUSCAT)",
      value: model.issueDate,
      bold: false,
      size: 8.9,
    },
    { label: "PAYMENT METHOD", value: model.paymentMethod, bold: false, size: 9 },
    {
      label: "BOOKING REFERENCE",
      value: model.bookingReference,
      bold: true,
      size: 8.8,
    },
  ];
  let metaLabelY = 643;
  for (const row of metaRows) {
    text.drawFixed(page, row.label, {
      x: metaX,
      y: metaLabelY,
      size: 7,
      bold: true,
      color: COLORS.muted,
    });
    const resolved = text.measure(row.value, row.bold);
    const value = fitSingleLine(
      resolved.text,
      resolved.font,
      row.size,
      metaMaxWidth
    );
    text.draw(page, value, {
      x: metaX,
      y: metaLabelY - 12,
      size: row.size,
      bold: row.bold,
      color: row.bold ? COLORS.navyDeep : COLORS.ink,
    });
    metaLabelY -= 25;
  }

  // Line-item table.
  const tableX = left;
  const tableWidth = contentWidth;
  const tableHeaderTop = 514;
  const tableHeaderHeight = 22;
  const tableRowHeight = 46;
  const tableHeaderY = tableHeaderTop - tableHeaderHeight;
  const tableRowY = tableHeaderY - tableRowHeight;

  page.drawRectangle({
    x: tableX,
    y: tableHeaderY,
    width: tableWidth,
    height: tableHeaderHeight,
    color: COLORS.navyDeep,
  });

  const headerBaseline = tableHeaderY + 7.5;
  text.drawFixed(page, "DESCRIPTION", {
    x: tableX + 14,
    y: headerBaseline,
    size: 7.2,
    bold: true,
    color: COLORS.white,
  });
  text.drawFixed(page, "QTY", {
    x: 432,
    y: headerBaseline,
    size: 7.2,
    bold: true,
    color: COLORS.white,
    align: "center",
  });
  text.drawFixed(page, "AMOUNT", {
    x: right - 14,
    y: headerBaseline,
    size: 7.2,
    bold: true,
    color: COLORS.white,
    align: "right",
  });

  page.drawRectangle({
    x: tableX,
    y: tableRowY,
    width: tableWidth,
    height: tableRowHeight,
    color: COLORS.white,
  });
  drawLine(page, tableX, tableRowY, tableX + tableWidth, tableRowY, COLORS.line, 0.8);

  text.drawFixed(page, model.lineItem.description, {
    x: tableX + 14,
    y: tableRowY + 27,
    size: 10.5,
    bold: true,
    color: COLORS.navyDeep,
  });
  text.drawFixed(page, model.lineItem.detail, {
    x: tableX + 14,
    y: tableRowY + 11,
    size: 8,
    color: COLORS.muted,
  });
  text.drawFixed(page, String(model.lineItem.quantity), {
    x: 432,
    y: tableRowY + 27,
    size: 10,
    color: COLORS.ink,
    align: "center",
  });
  text.drawFixed(page, model.lineItem.amountLabel, {
    x: right - 14,
    y: tableRowY + 27,
    size: 10.5,
    bold: true,
    color: COLORS.navyDeep,
    align: "right",
  });

  // Totals row.
  const totalsY = tableRowY - 24;
  text.drawFixed(page, "Payment received in full via Thawani Pay.", {
    x: tableX + 14,
    y: totalsY,
    size: 8.4,
    color: COLORS.muted,
  });
  const totalAmountWidth = bold.widthOfTextAtSize(model.totalLabel, 12);
  text.drawFixed(page, "Total paid", {
    x: right - 14 - totalAmountWidth - 14,
    y: totalsY + 1,
    size: 8.5,
    bold: true,
    color: COLORS.muted,
    align: "right",
  });
  text.drawFixed(page, model.totalLabel, {
    x: right - 14,
    y: totalsY - 1,
    size: 12,
    bold: true,
    color: COLORS.navyDeep,
    align: "right",
  });

  // Important appointment notice.
  const noteTop = 360;
  const noteHeight = 90;
  const noteY = noteTop - noteHeight;
  page.drawRectangle({
    x: tableX,
    y: noteY,
    width: tableWidth,
    height: noteHeight,
    color: COLORS.cream,
  });
  page.drawRectangle({
    x: tableX,
    y: noteY,
    width: 3,
    height: noteHeight,
    color: COLORS.gold,
  });
  text.drawFixed(page, "IMPORTANT — APPOINTMENT NOT CONFIRMED", {
    x: tableX + 16,
    y: noteTop - 23,
    size: 8.4,
    bold: true,
    color: COLORS.navyDeep,
  });

  const noteResolved = text.measure(model.note, false);
  const noteLines = wrapText(
    noteResolved.text,
    noteResolved.font,
    8.7,
    tableWidth - 32,
    3
  );
  let noteLineY = noteTop - 42;
  for (const line of noteLines) {
    text.draw(page, line, {
      x: tableX + 16,
      y: noteLineY,
      size: 8.7,
      color: COLORS.ink,
    });
    noteLineY -= 13;
  }

  // Footer band content.
  const footerTop = 210;
  page.drawRectangle({
    x: card.x,
    y: card.y,
    width: card.width,
    height: footerTop - card.y,
    color: COLORS.navyDeep,
  });
  page.drawRectangle({
    x: card.x,
    y: footerTop,
    width: card.width,
    height: 1.5,
    color: COLORS.gold,
  });
  const columns = [
    { x: left, ...BRANCHES[0] },
    { x: 224, ...BRANCHES[1] },
    { x: 392, ...BRANCHES[2] },
  ];
  for (const column of columns) {
    text.drawFixed(page, column.name, {
      x: column.x,
      y: 183,
      size: 7.3,
      bold: true,
      color: COLORS.goldLight,
    });
    let lineY = 167;
    for (const line of column.lines) {
      text.drawFixed(page, line, {
        x: column.x,
        y: lineY,
        size: 7,
        color: COLORS.ivory,
      });
      lineY -= 13;
    }
  }
  drawLine(page, left, 114, right, 114, COLORS.ivory, 0.6, 0.16);
  text.drawFixed(page, FOOTER_NOTE, {
    x: left,
    y: 68,
    size: 6.7,
    color: COLORS.footerMuted,
  });
  text.drawFixed(page, "Thank you for choosing Crystal Beauty Center.", {
    x: right,
    y: 68,
    size: 6.7,
    color: COLORS.footerMuted,
    align: "right",
  });

  // Crisp card border drawn last.
  page.drawRectangle({
    x: card.x,
    y: card.y,
    width: card.width,
    height: card.height,
    borderColor: COLORS.sand,
    borderWidth: 0.8,
  });
}

async function renderInvoicePdf(model) {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(`Advance Booking Deposit Invoice ${model.invoiceNumber}`);
  pdfDoc.setAuthor(BRAND_NAME);
  pdfDoc.setSubject("OMR 10.000 advance booking deposit payment receipt");
  pdfDoc.setKeywords([
    BRAND_NAME,
    "Advance Booking Deposit",
    "Invoice",
    "Payment Receipt",
    model.bookingReference,
  ]);
  pdfDoc.setCreator(BRAND_NAME);
  pdfDoc.setProducer(BRAND_NAME);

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
  INVOICE_TITLE,
  InvoiceError,
  buildInvoiceModel,
  buildInvoicePdf,
  formatMuscatDate,
};
