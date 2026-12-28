"use strict";

const SUPPORTED_LANGUAGES = new Set(["ar", "en"]);
const NAME_MAX_LENGTH = 100;
const EMAIL_MAX_LENGTH = 254;
const PHONE_MAX_LENGTH = 32;
const DEPOSIT_AMOUNT_BAISA = 10000;

const NAME_CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function normalizeLanguage(value, fallback = "en") {
  return typeof value === "string" && SUPPORTED_LANGUAGES.has(value) ? value : fallback;
}

/**
 * Normalises Omani local numbers, Omani numbers with a country code, and
 * international numbers in E.164 form. Accepts common formatting characters
 * and the `00` international prefix. Returns null when the number is invalid.
 */
function normalizePhone(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > PHONE_MAX_LENGTH) return null;
  if (!/^[+0-9()\-.\s]+$/.test(trimmed)) return null;

  let compact = trimmed.replace(/[\s().\-]/g, "");
  if (compact.startsWith("00")) {
    compact = `+${compact.slice(2)}`;
  } else if (!compact.startsWith("+")) {
    if (/^\d{8}$/.test(compact) && compact[0] !== "0") {
      compact = `+968${compact}`;
    } else if (/^968\d{8}$/.test(compact)) {
      compact = `+${compact}`;
    } else {
      return null;
    }
  }

  if (!/^\+[1-9]\d{7,14}$/.test(compact)) return null;

  // Omani numbers must have exactly 8 subscriber digits after +968.
  if (compact.startsWith("+968") && compact.length !== 12) return null;

  return compact;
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

module.exports = {
  DEPOSIT_AMOUNT_BAISA,
  EMAIL_MAX_LENGTH,
  NAME_MAX_LENGTH,
  SUPPORTED_LANGUAGES,
  normalizeEmail,
  normalizeLanguage,
  normalizeName,
  normalizePhone,
  validateDepositForm,
};
