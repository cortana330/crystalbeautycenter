"use strict";

const DEFAULT_BODY_LIMIT = 16 * 1024;

class BodyError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function sendJson(res, statusCode, payload, headers = {}) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  for (const [name, value] of Object.entries(headers)) {
    res.setHeader(name, value);
  }
  res.end(JSON.stringify(payload));
}

async function readRawBody(req, limit = DEFAULT_BODY_LIMIT) {
  const chunks = [];
  let size = 0;

  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > limit) throw new BodyError("too_large");
    chunks.push(buffer);
  }

  return Buffer.concat(chunks).toString("utf8");
}

async function readJsonBody(req, limit = DEFAULT_BODY_LIMIT) {
  const raw = await readRawBody(req, limit);
  if (!raw.trim()) return { ok: false, code: "empty" };
  try {
    return { ok: true, value: JSON.parse(raw), raw };
  } catch {
    return { ok: false, code: "invalid_json" };
  }
}

module.exports = {
  BodyError,
  DEFAULT_BODY_LIMIT,
  readJsonBody,
  readRawBody,
  sendJson,
};
