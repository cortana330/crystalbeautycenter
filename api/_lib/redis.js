"use strict";

/**
 * Minimal Upstash Redis REST client (no npm dependencies).
 *
 * Commands are sent as a JSON array to the database REST URL with the token
 * in the Authorization header. All values stored by the deposit flow are JSON
 * strings; keys carry a TTL so abandoned bookings expire automatically.
 */

const REQUEST_TIMEOUT_MS = 10000;

const BOOKING_TTL_SECONDS = 60 * 60 * 24 * 30;
const SESSION_TTL_SECONDS = BOOKING_TTL_SECONDS;
const LOCK_TTL_SECONDS = 120;

function readRedisConfig() {
  const url = typeof process.env.UPSTASH_REDIS_REST_URL === "string"
    ? process.env.UPSTASH_REDIS_REST_URL.trim()
    : "";
  const token = typeof process.env.UPSTASH_REDIS_REST_TOKEN === "string"
    ? process.env.UPSTASH_REDIS_REST_TOKEN.trim()
    : "";

  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ""), token };
}

async function command(config, args) {
  let response;
  try {
    response = await fetch(config.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Error("redis_unreachable");
  }

  if (!response.ok) {
    throw new Error(`redis_http_${response.status}`);
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error("redis_invalid_response");
  }

  if (!payload || typeof payload !== "object" || payload.error) {
    throw new Error("redis_command_failed");
  }

  return payload.result;
}

function bookingKey(reference) {
  return `deposit:booking:${reference}`;
}

function sessionKey(sessionId) {
  return `deposit:session:${sessionId}`;
}

function lockKey(reference) {
  return `deposit:lock:${reference}`;
}

async function getJson(config, key) {
  const raw = await command(config, ["GET", key]);
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") throw new Error("redis_unexpected_value");
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("redis_invalid_json");
  }
}

async function setJson(config, key, value, ttlSeconds = BOOKING_TTL_SECONDS) {
  const serialized = JSON.stringify(value);
  const result = await command(config, [
    "SET",
    key,
    serialized,
    "EX",
    String(ttlSeconds),
  ]);
  return result === "OK";
}

async function deleteKey(config, key) {
  await command(config, ["DEL", key]);
}

async function getBooking(config, reference) {
  if (!reference || typeof reference !== "string") return null;
  return getJson(config, bookingKey(reference));
}

async function saveBooking(config, booking) {
  return setJson(config, bookingKey(booking.reference), booking, BOOKING_TTL_SECONDS);
}

async function deleteBooking(config, reference) {
  return deleteKey(config, bookingKey(reference));
}

async function linkSession(config, sessionId, reference) {
  const result = await command(config, [
    "SET",
    sessionKey(sessionId),
    reference,
    "EX",
    String(SESSION_TTL_SECONDS),
  ]);
  return result === "OK";
}

async function getBookingReferenceBySession(config, sessionId) {
  if (!sessionId || typeof sessionId !== "string") return null;
  const result = await command(config, ["GET", sessionKey(sessionId)]);
  return typeof result === "string" ? result : null;
}

async function acquireLock(config, reference, token) {
  const result = await command(config, [
    "SET",
    lockKey(reference),
    token,
    "NX",
    "EX",
    String(LOCK_TTL_SECONDS),
  ]);
  return result === "OK";
}

async function releaseLock(config, reference, token) {
  // Best-effort compare-and-delete. A release failure must not mask the result
  // of an otherwise processed webhook; the short TTL clears the lock anyway.
  try {
    const current = await command(config, ["GET", lockKey(reference)]);
    if (current === token) {
      await deleteKey(config, lockKey(reference));
    }
  } catch {
    // Ignore: lock expires via TTL.
  }
}

module.exports = {
  BOOKING_TTL_SECONDS,
  acquireLock,
  deleteBooking,
  deleteKey,
  getBooking,
  getBookingReferenceBySession,
  getJson,
  linkSession,
  readRedisConfig,
  releaseLock,
  saveBooking,
  setJson,
};
