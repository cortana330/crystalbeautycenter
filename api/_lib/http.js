/**
 * Shared web-standard Request/Response helpers for Vercel Functions.
 *
 * Vercel's Node.js runtime invokes standalone web handlers with a standard
 * Request and expects a Response (or a promise resolving to one). Reading the
 * body through request.text() avoids relying on the Node.js IncomingMessage
 * stream, which Vercel helper middleware may have already consumed and only
 * partially restored.
 */

const DEFAULT_BODY_LIMIT_BYTES = 16 * 1024;

export function jsonResponse(payload, statusCode = 200, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status: statusCode,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers,
    },
  });
}

export async function readRawText(request, limit = DEFAULT_BODY_LIMIT_BYTES) {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const declaredLength = Number(contentLength);
    if (Number.isFinite(declaredLength) && declaredLength > limit) {
      return { ok: false, code: "too_large" };
    }
  }

  let raw;
  try {
    raw = await request.text();
  } catch {
    return { ok: false, code: "unreadable" };
  }

  if (Buffer.byteLength(raw, "utf8") > limit) {
    return { ok: false, code: "too_large" };
  }

  return { ok: true, raw };
}

export async function readJsonRequest(request, limit = DEFAULT_BODY_LIMIT_BYTES) {
  const result = await readRawText(request, limit);
  if (!result.ok) return result;
  if (!result.raw.trim()) return { ok: false, code: "empty" };

  try {
    return { ok: true, value: JSON.parse(result.raw), raw: result.raw };
  } catch {
    return { ok: false, code: "invalid_json" };
  }
}

export { DEFAULT_BODY_LIMIT_BYTES };
