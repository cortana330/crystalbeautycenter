"use strict";

const SUPPORTED_LANGUAGES = new Set(["ar", "en"]);
const NAME_MAX_LENGTH = 100;
const EMAIL_MAX_LENGTH = 254;
const PHONE_MAX_LENGTH = 32;
const DEPOSIT_AMOUNT_BAISA = 10000;

const NAME_CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const DEPOSIT_REFERENCE_PATTERN = /^mahva-deposit-\d{10,20}-[0-9a-f]{12}$/;

function isValidDepositReference(value) {
  return typeof value === "string" && DEPOSIT_REFERENCE_PATTERN.test(value);
}

function normalizeLanguage(value, fallback = "en") {
  return typeof value === "string" && SUPPORTED_LANGUAGES.has(value) ? value : fallback;
}

/**
 * Normalises Omani WhatsApp numbers to E.164 (+968XXXXXXXX).
 *
 * Accepts local 8-digit numbers, +968XXXXXXXX, 968XXXXXXXX and
 * 00968XXXXXXXX, with common formatting characters. International numbers
 * outside Oman are rejected. Returns null when the number is invalid.
 */
function normalizePhone(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > PHONE_MAX_LENGTH) return null;
  if (!/^[+0-9()\-.\s]+$/.test(trimmed)) return null;

  const compact = trimmed.replace(/[\s().\-]/g, "");
  let normalized = null;
  if (/^\d{8}$/.test(compact) && compact[0] !== "0") {
    normalized = `+968${compact}`;
  } else if (compact.startsWith("+968")) {
    normalized = compact;
  } else if (compact.startsWith("00968")) {
    normalized = `+${compact.slice(2)}`;
  } else if (compact.startsWith("968")) {
    normalized = `+${compact}`;
  }

  return normalized && /^\+968\d{8}$/.test(normalized) ? normalized : null;
}

function normalizeName(raw) {
  if (typeof raw !== "string") return null;
  if (NAME_CONTROL_CHARS.test(raw)) return null;
  const trimmed = raw.trim().replace(/\s+/g, " ");
  if (trimmed.length < 2 || trimmed.length > NAME_MAX_LENGTH) return null;
  return trimmed;
}

function normalizeEmail(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > EMAIL_MAX_LENGTH) return null;
  if (!EMAIL_PATTERN.test(trimmed)) return null;
  return trimmed;
}

function validateDepositForm(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, errors: { form: "invalid_body" } };
  }

  const fullName = normalizeName(input.fullName);
  const phone = normalizePhone(input.phone);
  const email = normalizeEmail(input.email);
  const consent = input.consent === true;
  const language = SUPPORTED_LANGUAGES.has(input.language) ? input.language : null;

  const errors = {};
  if (!fullName) errors.fullName = "fullName";
  if (!phone) errors.phone = "phone";
  if (!email) errors.email = "email";
  if (!consent) errors.consent = "consent";

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  // Only these normalised fields are retained. Any price, service, branch,
  // date or time fields in the request are ignored by design.
  return {
    ok: true,
    value: {
      fullName,
      phone,
      email: email.toLowerCase(),
      consent: true,
      language,
    },
  };
}

export {
  DEPOSIT_AMOUNT_BAISA,
  EMAIL_MAX_LENGTH,
  NAME_MAX_LENGTH,
  SUPPORTED_LANGUAGES,
  isValidDepositReference,
  normalizeEmail,
  normalizeLanguage,
  normalizeName,
  normalizePhone,
  validateDepositForm,
};
