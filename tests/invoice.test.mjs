import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { PDFDocument, PDFDict, PDFName, PDFRawStream } from "pdf-lib";
import {
  FOOTER_NOTE,
  INVOICE_TITLE,
  buildInvoiceModel,
  buildInvoicePdf,
  formatMuscatDate,
} from "../api/_lib/invoice.js";

const REFERENCE = "mahva-deposit-1767000000000-abcdef123456";

function makePaidBooking(overrides = {}) {
  return {
    reference: REFERENCE,
    status: "paid",
    sessionId: "sess_secret_should_never_appear",
    language: "en",
    consent: true,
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

/** Extracts literal text drawn by pdf-lib with standard fonts (hex Tj operators). */
function extractStandardPdfText(pdfBytes) {
  const text = [];
  const decoder = new TextDecoder("windows-1252");
  for (const stream of inflateStreams(pdfBytes)) {
    for (const match of stream.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)) {
      text.push(decoder.decode(Buffer.from(match[1], "hex")));
    }
  }
  return text.join(" ").replace(/\s+/g, " ").trim();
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

test("generates a valid one-page A4 invoice with the branded content and embedded logo", async () => {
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

  // Document structure: one A4 page, embedded logo, metadata.
  const { pdf, page, images, baseFonts } = await inspectPdf(bytes);
  assert.equal(pdf.getPageCount(), 1);
  const { width, height } = page.getSize();
  assert.ok(Math.abs(width - 595.28) < 0.5, `width ${width}`);
  assert.ok(Math.abs(height - 841.89) < 0.5, `height ${height}`);
  assert.ok(
    images.some((image) => image.width === 480 && image.height === 104),
    "the existing 480x104 logo PNG must be embedded"
  );
  assert.ok(baseFonts.every((font) => !font.includes("Tajawal")), "English invoice uses standard fonts");
  assert.equal(pdf.getTitle(), "Advance Booking Deposit Invoice INV-2026-000123");
  assert.equal(pdf.getAuthor(), "Crystal Beauty Center");

  // Content model and rendered text.
  assert.equal(invoice.model.issueDate, "31 December 2026, 12:12 (GMT+4)");
  assert.equal(invoice.model.paymentStatus, "PAID");
  assert.equal(invoice.model.paymentMethod, "Thawani Pay");
  assert.equal(invoice.model.totalLabel, "OMR 10.000");

  const text = extractStandardPdfText(bytes);
  for (const expected of [
    INVOICE_TITLE,
    "PAYMENT RECEIPT",
    "PAYMENT STATUS",
    "PAID",
    "INVOICE NO.",
    "INV-2026-000123",
    "ISSUE DATE (ASIA/MUSCAT)",
    "31 December 2026, 12:12 (GMT+4)",
    "PAYMENT METHOD",
    "Thawani Pay",
    "BOOKING REFERENCE",
    REFERENCE,
    "BILL TO",
    "Aisha Sample",
    "aisha.sample@example.com",
    "+96871500888",
    "DESCRIPTION",
    "Advance booking deposit",
    "Mahva appointment · Crystal Beauty Center",
    "QTY",
    "AMOUNT",
    "OMR 10.000",
    "Total paid",
    "IMPORTANT — APPOINTMENT NOT CONFIRMED",
    "does not confirm your appointment",
    "Crystal Beauty Center will confirm the appointment separately",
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
    FOOTER_NOTE,
  ]) {
    assert.ok(text.includes(expected), `PDF text should include: ${expected}`);
  }
  assert.ok(!text.includes(booking.sessionId), "internal session tokens must not appear");
  assert.ok(!text.includes("sess_"), "internal session identifiers must not appear");
  assert.ok(!/VAT|CR No|Commercial Registration/i.test(text), "must not invent tax/CR details");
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
    const text = extractStandardPdfText(invoice.bytes);
    assert.ok(text.includes(REFERENCE));
    assert.ok(!text.includes("INV-2026-000123"));
  }
});

test("formats the payment date in the Asia/Muscat timezone", async () => {
  assert.equal(
    formatMuscatDate(new Date("2026-12-31T20:30:00.000Z")),
    "1 January 2027, 00:30 (GMT+4)"
  );
  const model = buildInvoiceModel(
    makePaidBooking({ paidAt: "2026-12-31T20:30:00.000Z" })
  );
  assert.equal(model.issueDate, "1 January 2027, 00:30 (GMT+4)");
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

test("renders an Arabic customer name with the embedded Unicode fallback instead of corrupting it", async () => {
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
  assert.equal(invoice.model.customer.name, "عائشة بنت سعيد البلوشي");
});
