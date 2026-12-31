import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { PDFDocument, PDFDict, PDFName, PDFRawStream } from "pdf-lib";
import {
  COMMERCIAL_REGISTRATION_NUMBER,
  FOOTER_NOTE,
  INVOICE_TITLE,
  OMR_SYMBOL_PATH,
  VAT_REGISTRATION_NUMBER,
  buildInvoiceModel,
  buildInvoicePdf,
  formatMuscatDate,
} from "../api/_lib/invoice.js";

const REFERENCE = "mahva-deposit-1767000000000-abcdef123456";
const ARABIC_REFERENCE = "mahva-deposit-1767000000001-abcdef123457";
const ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

function makePaidBooking(overrides = {}) {
  return {
    reference: REFERENCE,
    status: "paid",
    sessionId: "sess_secret_should_never_appear",
    language: "en",
    customer: {
      fullName: "Aisha Sample",
      phone: "+96871500888",
      email: "aisha.sample@example.com",
    },
    amountBaisa: 10000,
    currency: "OMR",
    createdAt: "2026-12-31T08:00:00.000Z",
    updatedAt: "2026-12-31T08:12:34.000Z",
    paidAt: "2026-12-31T08:12:34.000Z",
    thawaniInvoice: "INV-2026-000123",
    ...overrides,
  };
}

function inflateStreams(pdfBytes) {
  const buffer = Buffer.from(pdfBytes);
  const raw = buffer.toString("latin1");
  const decoded = [];
  let index = 0;
  while (index < raw.length) {
    const marker = raw.indexOf("stream", index);
    if (marker === -1) break;
    let start = marker + "stream".length;
    if (raw[start] === "\r" && raw[start + 1] === "\n") start += 2;
    else if (raw[start] === "\n") start += 1;
    const end = raw.indexOf("endstream", start);
    if (end === -1) break;
    const chunk = buffer.subarray(start, end);
    try {
      decoded.push(zlib.inflateSync(chunk).toString("latin1"));
    } catch {
      // Image streams and uncompressed streams are not page text.
    }
    index = end + "endstream".length;
  }
  return decoded;
}

function parseToUnicodeCMap(text) {
  const map = new Map();
  const decodeUtf16Hex = (hex) => {
    const bytes = Buffer.from(hex, "hex");
    const units = [];
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      units.push(bytes.readUInt16BE(i));
    }
    return String.fromCharCode(...units);
  };

  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const match of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      map.set(parseInt(match[1], 16), decodeUtf16Hex(match[2]));
    }
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const match of block[1].matchAll(
      /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g
    )) {
      const start = parseInt(match[1], 16);
      const end = parseInt(match[2], 16);
      const destination = parseInt(match[3], 16);
      for (let code = start; code <= end; code += 1) {
        map.set(code, String.fromCodePoint(destination + (code - start)));
      }
    }
  }
  return map;
}

async function fontToUnicodeMaps(pdf) {
  const maps = new Map();
  for (const page of pdf.getPages()) {
    const resources = page.node.Resources();
    if (!resources) continue;
    const fonts = resources.lookup(PDFName.of("Font"), PDFDict);
    if (!fonts) continue;
    for (const [nameRef, ref] of fonts.entries()) {
      const font = pdf.context.lookup(ref);
      if (!font || typeof font.get !== "function") continue;
      const toUnicodeRef = font.get(PDFName.of("ToUnicode"));
      if (!toUnicodeRef) continue;
      const stream = pdf.context.lookup(toUnicodeRef);
      if (!stream || !(stream instanceof PDFRawStream)) continue;
      let cmapText;
      try {
        cmapText = zlib.inflateSync(Buffer.from(stream.contents)).toString("latin1");
      } catch {
        cmapText = Buffer.from(stream.contents).toString("latin1");
      }
      maps.set(nameRef.toString().replace(/^\//, ""), parseToUnicodeCMap(cmapText));
    }
  }
  return maps;
}

/**
 * Extracts visible page text from pdf-lib output, including embedded subset
 * fonts by consulting their ToUnicode CMaps. Pure Arabic runs are emitted by
 * fontkit in visual left-to-right glyph order, so they are reversed back to
 * logical order for assertions.
 */
async function extractPdfText(pdfBytes) {
  const pdf = await PDFDocument.load(pdfBytes);
  const maps = await fontToUnicodeMaps(pdf);
  const content = inflateStreams(pdfBytes)
    .filter((stream) => /\bBT\b/.test(stream) && /\bTj\b/.test(stream))
    .join("\n");
  const decoder = new TextDecoder("windows-1252");
  const runs = [];
  let currentFont = null;
  const tokenRe = /\/([^\s/]+)\s+[\d.]+\s+Tf|<([0-9A-Fa-f]+)>\s*Tj/g;

  for (const match of content.matchAll(tokenRe)) {
    if (match[1]) {
      currentFont = match[1];
      continue;
    }
    const hex = match[2];
    const fontMap = maps.get(currentFont);
    let text = "";
    if (fontMap) {
      for (let index = 0; index + 4 <= hex.length; index += 4) {
        const code = parseInt(hex.slice(index, index + 4), 16);
        text += fontMap.get(code) ?? "";
      }
    } else {
      text = decoder.decode(Buffer.from(hex, "hex"));
    }
    if (!text) continue;
    if (ARABIC_RE.test(text)) {
      text = Array.from(text).reverse().join("");
      // Fontkit/pymupdf-style ToUnicode extraction presents the lam-alef
      // ligature in visual order (for example "اإل" for "الإ"); normalise
      // those extraction artifacts so assertions compare logical Arabic.
      text = text
        .replace(/اإل/g, "الإ")
        .replace(/األ/g, "الأ")
        .replace(/اآل/g, "الآ");
    }
    runs.push(text);
  }
  return runs
    .join(" ")
    .replace(/\s+/g, " ")
    .replace(/\s+([،,])/g, "$1")
    .trim();
}

function pageContentStreams(pdfBytes) {
  return inflateStreams(pdfBytes)
    .filter((stream) => /\bBT\b/.test(stream) && /\bTj\b/.test(stream))
    .join("\n");
}

async function inspectPdf(pdfBytes) {
  const pdf = await PDFDocument.load(pdfBytes);
  const page = pdf.getPage(0);
  const images = [];
  const baseFonts = [];
  for (const [, object] of pdf.context.enumerateIndirectObjects()) {
    if (object instanceof PDFRawStream) {
      const subtype = object.dict.get(PDFName.of("Subtype"));
      if (subtype === PDFName.of("Image")) {
        images.push({
          width: Number(object.dict.get(PDFName.of("Width")).toString()),
          height: Number(object.dict.get(PDFName.of("Height")).toString()),
        });
      }
    }
  }
  const resources = page.node.Resources();
  const fonts = resources.lookup(PDFName.of("Font"), PDFDict);
  for (const [, ref] of fonts.entries()) {
    const font = pdf.context.lookup(ref);
    const baseFont = font.get(PDFName.of("BaseFont"));
    if (baseFont) baseFonts.push(baseFont.toString());
  }
  return { pdf, page, images, baseFonts };
}

function assertCurrencySymbolVector(pdfBytes) {
  // Each currency mark is a closed filled SVG vector path. The redesign has
  // no filled rectangles, so exactly two closed fills (line item + total)
  // must be present and no literal "OMR" text may be drawn.
  const content = pageContentStreams(pdfBytes);
  const closedVectorFills = content.match(/\nh\nf\n/g) || [];
  assert.ok(
    closedVectorFills.length >= 2,
    `expected official Rial vector symbols to be drawn, found ${closedVectorFills.length}`
  );
  assert.ok(content.includes(" c\n"), "symbol paths must be vector curves");
}

test("generates a valid one-page A4 English invoice with brand fonts, logo and vector Rial amounts", async () => {
  const booking = makePaidBooking();
  const invoice = await buildInvoicePdf(booking);
  const bytes = Buffer.from(invoice.bytes);

  // File contract and Resend attachment payload.
  assert.equal(bytes.subarray(0, 5).toString("latin1"), "%PDF-");
  assert.ok(bytes.toString("latin1").includes("%%EOF"));
  assert.ok(bytes.length > 10000 && bytes.length < 250000, `unexpected PDF size ${bytes.length}`);
  assert.equal(invoice.filename, `Crystal-Beauty-Center-Deposit-Invoice-${REFERENCE}.pdf`);
  assert.equal(invoice.invoiceNumber, "INV-2026-000123");
  assert.equal(Buffer.from(invoice.base64, "base64").compare(bytes), 0);

  // Document structure: one A4 page, embedded logo, embedded brand fonts,
  // English metadata.
  const { pdf, page, images, baseFonts } = await inspectPdf(bytes);
  assert.equal(pdf.getPageCount(), 1);
  const { width, height } = page.getSize();
  assert.ok(Math.abs(width - 595.28) < 0.5, `width ${width}`);
  assert.ok(Math.abs(height - 841.89) < 0.5, `height ${height}`);
  assert.ok(
    images.some((image) => image.width === 480 && image.height === 104),
    "the existing 480x104 logo PNG must be embedded"
  );
  assert.ok(
    baseFonts.some((font) => font.includes("Jost")),
    "English invoice must embed the Jost brand font"
  );
  assert.ok(
    baseFonts.every((font) => !font.includes("Tajawal")),
    "Latin-only English invoice should not embed Tajawal"
  );
  assert.equal(pdf.getTitle(), "Advance Booking Deposit Invoice INV-2026-000123");
  assert.equal(pdf.getAuthor(), "Crystal Beauty Center");
  assert.ok(!String(pdf.getSubject() || "").includes("OMR"));

  // Content model and rendered text.
  assert.equal(invoice.model.language, "en");
  assert.equal(invoice.model.issueDate, "31 December 2026, 12:12 (GMT+4)");
  assert.equal(invoice.model.paymentStatus, "PAID");
  assert.equal(invoice.model.paymentMethod, "Thawani Pay");
  assert.equal(invoice.model.totalLabel, "10.000");
  assert.equal(invoice.model.currency, "OMR");
  assert.equal(invoice.model.commercialRegistration, "1806343");
  assert.equal(invoice.model.vatRegistration, "OM1100044303");
  assert.equal(COMMERCIAL_REGISTRATION_NUMBER, "1806343");
  assert.equal(VAT_REGISTRATION_NUMBER, "OM1100044303");
  assert.ok(OMR_SYMBOL_PATH.startsWith("M922.01,236.09"), "official Omani Rial vector path");

  const text = await extractPdfText(bytes);
  for (const expected of [
    INVOICE_TITLE,
    "PAYMENT RECEIPT",
    "Advance booking deposit",
    "BILL TO",
    "PAYMENT DETAILS",
    "PAYMENT STATUS",
    "PAID",
    "INVOICE NUMBER",
    "INV-2026-000123",
    "ISSUE DATE (ASIA/MUSCAT)",
    "31 December 2026, 12:12 (GMT+4)",
    "PAYMENT METHOD",
    "Thawani Pay",
    "BOOKING REFERENCE",
    REFERENCE,
    "Aisha Sample",
    "aisha.sample@example.com",
    "+96871500888",
    "DESCRIPTION",
    "Advance booking deposit",
    "Mahva appointment · Crystal Beauty Center",
    "QTY",
    "AMOUNT",
    "10.000",
    "Total paid",
    "Paid in full via Thawani Pay",
    "APPOINTMENT NOT CONFIRMED",
    "does not confirm your appointment",
    "Crystal Beauty Center will confirm your appointment separately",
    "AL KHUWAIR",
    "Building 317, Al Maha Street",
    "Al Khuwair 33, Muscat, Oman",
    "Tel +968 2448 3637",
    "AL MOUJ",
    "The Walk, 1st Floor",
    "Al Mouj, Muscat, Oman",
    "Tel +968 2454 3343",
    "crystalbeautycenter.com",
    "info@crystalbeautycenter.com",
    "WhatsApp +968 9667 8580",
    "CR No. 1806343 · VAT No. OM1100044303",
    FOOTER_NOTE,
  ]) {
    assert.ok(text.includes(expected), `PDF text should include: ${expected}`);
  }
  assert.ok(!/OMR/i.test(text), 'visible "OMR" text must be replaced by the official symbol');
  assert.equal(
    text.split("CR No. 1806343 · VAT No. OM1100044303").length - 1,
    1,
    "CR/VAT line must appear exactly once (header, not footer)"
  );
  assert.ok(!text.includes(booking.sessionId), "internal session tokens must not appear");
  assert.ok(!text.includes("sess_"), "internal session identifiers must not appear");
  assert.ok(
    !/VAT\s+(?:amount|5%|15%)|Commercial Registration/i.test(text),
    "must not invent extra tax/CR details beyond the verified numbers"
  );
  assertCurrencySymbolVector(bytes);
});

test("generates a one-page right-to-left Arabic invoice with Arabic labels, Arabic name and the official Rial symbol", async () => {
  const booking = makePaidBooking({
    reference: ARABIC_REFERENCE,
    language: "ar",
    thawaniInvoice: "INV-2026-000123",
    customer: {
      fullName: "عائشة بنت سعيد البلوشي",
      phone: "+96871500888",
      email: "aisha.sample@example.com",
    },
  });
  const invoice = await buildInvoicePdf(booking);
  const bytes = Buffer.from(invoice.bytes);

  assert.equal(bytes.subarray(0, 5).toString("latin1"), "%PDF-");
  assert.ok(bytes.length > 10000 && bytes.length < 250000, `unexpected PDF size ${bytes.length}`);
  assert.equal(invoice.filename, `Crystal-Beauty-Center-Deposit-Invoice-${ARABIC_REFERENCE}.pdf`);
  assert.equal(invoice.model.language, "ar");
  assert.equal(invoice.model.issueDate, "31 ديسمبر 2026، 12:12");
  assert.equal(invoice.model.totalLabel, "10.000");
  assert.equal(invoice.model.commercialRegistration, "1806343");
  assert.equal(invoice.model.vatRegistration, "OM1100044303");

  const { pdf, page, images, baseFonts } = await inspectPdf(bytes);
  assert.equal(pdf.getPageCount(), 1);
  const { width, height } = page.getSize();
  assert.ok(Math.abs(width - 595.28) < 0.5, `width ${width}`);
  assert.ok(Math.abs(height - 841.89) < 0.5, `height ${height}`);
  assert.ok(images.some((image) => image.width === 480 && image.height === 104));
  assert.ok(
    baseFonts.some((font) => font.includes("Tajawal")),
    "Arabic invoice must embed Tajawal for connected Arabic shaping"
  );
  assert.ok(baseFonts.every((font) => !font.includes("Jost")), "Arabic invoice uses Tajawal only");
  assert.equal(pdf.getTitle(), "فاتورة عربون الحجز المقدم INV-2026-000123");
  assert.equal(pdf.getAuthor(), "كريستال بيوتي سنتر");
  assert.ok(!String(pdf.getSubject() || "").includes("OMR"));

  const text = await extractPdfText(bytes);
  for (const expected of [
    "فاتورة عربون الحجز المقدم",
    "إيصال دفع",
    "عربون حجز مقدم",
    "الفاتورة إلى",
    "تفاصيل الدفع",
    "عائشة بنت سعيد البلوشي",
    "رقم الفاتورة",
    "INV-2026-000123",
    "تاريخ الإصدار بتوقيت مسقط",
    "31 ديسمبر 2026، 12:12",
    "طريقة الدفع",
    "ثواني باي",
    "حالة الدفع",
    "مدفوع",
    "رقم مرجع الحجز",
    ARABIC_REFERENCE,
    "الوصف",
    "الكمية",
    "المبلغ",
    "موعد ماهفا · كريستال بيوتي سنتر",
    "10.000",
    "إجمالي المدفوع",
    "الموعد غير مؤكد",
    "الخوير",
    "الموج",
    "التواصل",
    "المبنى",
    "شارع المها",
    "مسقط، سلطنة عمان",
    "هاتف",
    "+968 2448 3637",
    "+968 2454 3343",
    "+96871500888",
    "aisha.sample@example.com",
    "crystalbeautycenter.com",
    "info@crystalbeautycenter.com",
    "+968 9667 8580",
    "السجل التجاري: 1806343",
    "الرقم الضريبي: OM1100044303",
    "السجل التجاري: 1806343 · الرقم الضريبي: OM1100044303",
  ]) {
    assert.ok(text.includes(expected), `Arabic PDF text should include: ${expected}`);
  }
  assert.ok(text.includes("هذا المبلغ عربون حجز مقدم"), "Arabic appointment notice must be present");
  assert.ok(text.includes("وليست فاتورة ضريبية"), "Arabic non-tax-invoice note must be present");
  assert.equal(
    text.split("السجل التجاري: 1806343 · الرقم الضريبي: OM1100044303").length - 1,
    1,
    "Arabic CR/VAT line must appear exactly once (header, not footer)"
  );
  assert.ok(!/OMR/i.test(text), 'visible "OMR" text must be replaced by the official symbol');
  assert.ok(!text.includes("PAYMENT RECEIPT"), "Arabic invoice must not show English invoice headings");
  assert.ok(!text.includes("BILL TO"), "Arabic invoice must not show English bill-to label");
  assert.ok(!text.includes("Aisha"), "Arabic invoice must not leak English customer placeholder");
  assert.ok(!text.includes("sess_"), "internal session identifiers must not appear");
  assertCurrencySymbolVector(bytes);
});

test("uses the Thawani invoice number when present and the deterministic booking reference otherwise", async () => {
  const withInvoice = buildInvoiceModel(makePaidBooking());
  assert.equal(withInvoice.invoiceNumber, "INV-2026-000123");
  assert.equal(withInvoice.bookingReference, REFERENCE);

  for (const thawaniInvoice of [null, undefined, "", "   "]) {
    const booking = makePaidBooking({ thawaniInvoice });
    const model = buildInvoiceModel(booking);
    assert.equal(model.invoiceNumber, REFERENCE);
    const invoice = await buildInvoicePdf(booking);
    assert.equal(invoice.invoiceNumber, REFERENCE);
    assert.equal(invoice.filename, `Crystal-Beauty-Center-Deposit-Invoice-${REFERENCE}.pdf`);
    const text = await extractPdfText(invoice.bytes);
    assert.ok(text.includes(REFERENCE));
    assert.ok(!text.includes("INV-2026-000123"));
  }
});

test("formats the payment date in the Asia/Muscat timezone for English and Arabic invoices", async () => {
  assert.equal(
    formatMuscatDate(new Date("2026-12-31T20:30:00.000Z")),
    "1 January 2027, 00:30 (GMT+4)"
  );
  assert.equal(
    formatMuscatDate(new Date("2026-12-31T20:30:00.000Z"), "ar"),
    "1 يناير 2027، 00:30"
  );

  const model = buildInvoiceModel(
    makePaidBooking({ paidAt: "2026-12-31T20:30:00.000Z" })
  );
  assert.equal(model.issueDate, "1 January 2027, 00:30 (GMT+4)");

  const arabicModel = buildInvoiceModel(
    makePaidBooking({ paidAt: "2026-12-31T20:30:00.000Z", language: "ar" })
  );
  assert.equal(arabicModel.issueDate, "1 يناير 2027، 00:30");
});

test("never generates an invoice for pending, unpaid or invalid bookings", async () => {
  for (const status of ["pending", "failed", "cancelled", undefined]) {
    await assert.rejects(
      () => buildInvoicePdf(makePaidBooking({ status })),
      (error) => error.name === "InvoiceError" && error.code === "invoice_not_paid"
    );
  }

  await assert.rejects(
    () =>
      buildInvoicePdf(
        makePaidBooking({
          customer: { fullName: " ", phone: "+96871500888", email: "a@example.com" },
        })
      ),
    (error) => error.name === "InvoiceError" && error.code === "invoice_invalid_booking"
  );
});

test("renders an Arabic customer name on an English invoice with the embedded Tajawal fallback", async () => {
  const invoice = await buildInvoicePdf(
    makePaidBooking({
      thawaniInvoice: null,
      customer: {
        fullName: "عائشة بنت سعيد البلوشي",
        phone: "+96871500888",
        email: "aisha.sample@example.com",
      },
    })
  );
  const bytes = Buffer.from(invoice.bytes);
  assert.equal(bytes.subarray(0, 5).toString("latin1"), "%PDF-");
  const { pdf, images, baseFonts } = await inspectPdf(bytes);
  assert.equal(pdf.getPageCount(), 1);
  assert.ok(images.some((image) => image.width === 480 && image.height === 104));
  assert.ok(
    baseFonts.some((font) => font.includes("Tajawal")),
    "Arabic name must use the embedded Tajawal font"
  );
  assert.ok(baseFonts.some((font) => font.includes("Jost")), "English labels keep Jost");
  assert.equal(invoice.model.customer.name, "عائشة بنت سعيد البلوشي");
  assert.ok(invoice.model.language === "en");

  const text = await extractPdfText(bytes);
  assert.ok(text.includes("عائشة بنت سعيد البلوشي"));
  assert.ok(text.includes(INVOICE_TITLE));
  assert.ok(text.includes("PAID"));
  assert.ok(!/OMR/i.test(text));
  assertCurrencySymbolVector(bytes);
});
