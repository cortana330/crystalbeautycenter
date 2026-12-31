// Shared local test harness for the /deposit page and api/create-deposit.
// No package dependencies: uses Node's built-in http/fetch only.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import createDepositHandler from "../api/create-deposit.js";
import webhookHandler from "../api/thawani/webhook.js";

export const repoRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

export const TEST_SECRET = "sk_test_secret_do_not_leak";
export const TEST_PUBLIC = "pk_test_public";
export const TEST_WEBHOOK_SECRET = "whsec_test_webhook_secret";
export const TEST_UPSTASH_TOKEN = "test_upstash_token_do_not_leak";
export const TEST_RESEND_KEY = "re_test_resend_key_do_not_leak";
export const TEST_WHATSAPP_TOKEN = "test_whatsapp_token_do_not_leak";
export const TEST_WHATSAPP_PHONE_ID = "123456789012345";

export function withEnv(overrides, fn) {
  const previous = new Map();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve(server.address().port);
    });
  });
}

function closeServer(server) {
  if (typeof server.closeAllConnections === "function") server.closeAllConnections();
  return new Promise((resolve) => server.close(() => resolve()));
}

export async function startMockThawani() {
  let responder = async () => ({
    status: 200,
    body: {
      success: true,
      code: 2004,
      description: "Checkout session created",
      data: { session_id: "sess_test_123" },
    },
  });

  const requests = [];
  const checkoutRequests = [];
  const sessionRequests = [];
  let sessionResponder = async (record) => ({
    status: 200,
    body: {
      success: true,
      code: 2005,
      description: "Checkout session retrieved",
      data: {
        session_id: record.sessionId,
        client_reference_id: "mahva-deposit-test",
        payment_status: "paid",
        currency: "OMR",
        total_amount: 10000,
      },
    },
  });

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString("utf8");
    const url = new URL(req.url, "http://127.0.0.1");

    if (req.method === "POST" && url.pathname === "/checkout/session") {
      let body = null;
      try {
        body = rawBody ? JSON.parse(rawBody) : null;
      } catch {
        body = null;
      }
      const record = { method: req.method, url: req.url, headers: req.headers, body, rawBody };
      requests.push(record);

      const result = await responder(record);
      if (result.delayMs) await new Promise((resolve) => setTimeout(resolve, result.delayMs));
      res.statusCode = result.status ?? 200;
      res.setHeader("Content-Type", "application/json");
      if (typeof result.raw === "string") res.end(result.raw);
      else res.end(JSON.stringify(result.body));
      return;
    }

    if (req.method === "GET" && url.pathname.startsWith("/checkout/session/")) {
      const sessionId = decodeURIComponent(url.pathname.slice("/checkout/session/".length));
      const record = { method: req.method, url: req.url, headers: req.headers, sessionId };
      sessionRequests.push(record);
      const result = await sessionResponder(record);
      if (result.delayMs) await new Promise((resolve) => setTimeout(resolve, result.delayMs));
      res.statusCode = result.status ?? 200;
      res.setHeader("Content-Type", "application/json");
      if (typeof result.raw === "string") res.end(result.raw);
      else res.end(JSON.stringify(result.body));
      return;
    }

    if (req.method === "GET" && url.pathname === "/favicon.ico") {
      res.statusCode = 204;
      res.end();
      return;
    }

    if (req.method === "GET" && url.pathname.startsWith("/checkout/pay/")) {
      checkoutRequests.push({ url: req.url, headers: req.headers });
      res.statusCode = 200;
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end("<!DOCTYPE html><title>Thawani mock checkout</title><h1>Thawani mock checkout</h1>");
      return;
    }

    res.statusCode = 404;
    res.end("not found");
  });

  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    checkoutRequests,
    sessionRequests,
    setResponder(fn) {
      responder = fn;
    },
    setSessionResponder(fn) {
      sessionResponder = fn;
    },
    reset() {
      requests.length = 0;
      checkoutRequests.length = 0;
      sessionRequests.length = 0;
    },
    close: () => closeServer(server),
  };
}

/** Small in-memory Upstash Redis REST mock (JSON command arrays at POST /). */
export async function startMockRedis() {
  const store = new Map();
  const requests = [];
  let failing = false;
  let failNext = 0;

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString("utf8");

    if (req.method !== "POST") {
      res.statusCode = 405;
      res.end(JSON.stringify({ error: "method not allowed" }));
      return;
    }

    let args = null;
    try {
      args = JSON.parse(rawBody);
    } catch {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: "bad json" }));
      return;
    }

    requests.push({ headers: req.headers, args });
    if (failing || failNext > 0) {
      if (failNext > 0) failNext -= 1;
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: "mock redis failure" }));
      return;
    }

    const [command, key, value, ...rest] = Array.isArray(args) ? args : [];
    let result = null;

    if (command === "GET") {
      result = store.has(key) ? store.get(key) : null;
    } else if (command === "SET") {
      const nx = rest.includes("NX");
      if (nx && store.has(key)) {
        result = null;
      } else {
        store.set(key, value);
        result = "OK";
      }
    } else if (command === "DEL") {
      result = store.delete(key) ? 1 : 0;
    } else {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: "unsupported command" }));
      return;
    }

    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ result }));
  });

  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}`,
    store,
    requests,
    setFailing(value) {
      failing = Boolean(value);
    },
    failNextCommands(count) {
      failNext = count;
    },
    getJson(key) {
      const raw = store.get(key);
      return raw === undefined ? null : JSON.parse(raw);
    },
    reset() {
      store.clear();
      requests.length = 0;
      failing = false;
      failNext = 0;
    },
    close: () => closeServer(server),
  };
}

/** Resend API mock (POST /emails). */
export async function startMockResend() {
  const requests = [];
  let responder = async () => ({
    status: 200,
    body: { id: "email_test_123" },
  });

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString("utf8");
    const url = new URL(req.url, "http://127.0.0.1");

    if (req.method === "POST" && url.pathname === "/emails") {
      let body = null;
      try {
        body = JSON.parse(rawBody);
      } catch {
        body = null;
      }
      const record = { method: req.method, url: req.url, headers: req.headers, body, rawBody };
      requests.push(record);
      const result = await responder(record);
      if (result.delayMs) await new Promise((resolve) => setTimeout(resolve, result.delayMs));
      res.statusCode = result.status ?? 200;
      res.setHeader("Content-Type", "application/json");
      if (typeof result.raw === "string") res.end(result.raw);
      else res.end(JSON.stringify(result.body));
      return;
    }

    res.statusCode = 404;
    res.end("not found");
  });

  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    setResponder(fn) {
      responder = fn;
    },
    reset() {
      requests.length = 0;
    },
    close: () => closeServer(server),
  };
}

/** WhatsApp Cloud API mock (POST /<version>/<phone-number-id>/messages). */
export async function startMockWhatsApp() {
  const requests = [];
  let responder = async () => ({
    status: 200,
    body: { messages: [{ id: "wamid.test.123" }] },
  });

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString("utf8");
    const url = new URL(req.url, "http://127.0.0.1");

    if (req.method === "POST" && /^\/v\d+\.\d+\/[^/]+\/messages$/.test(url.pathname)) {
      let body = null;
      try {
        body = JSON.parse(rawBody);
      } catch {
        body = null;
      }
      const record = { method: req.method, url: req.url, headers: req.headers, body, rawBody };
      requests.push(record);
      const result = await responder(record);
      if (result.delayMs) await new Promise((resolve) => setTimeout(resolve, result.delayMs));
      res.statusCode = result.status ?? 200;
      res.setHeader("Content-Type", "application/json");
      if (typeof result.raw === "string") res.end(result.raw);
      else res.end(JSON.stringify(result.body));
      return;
    }

    res.statusCode = 404;
    res.end("not found");
  });

  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    setResponder(fn) {
      responder = fn;
    },
    reset() {
      requests.length = 0;
    },
    close: () => closeServer(server),
  };
}

/** Starts Thawani + Upstash mocks and returns env overrides for the deposit API. */
export async function startDepositServices() {
  const thawani = await startMockThawani();
  const redis = await startMockRedis();
  return {
    thawani,
    redis,
    env(overrides = {}) {
      return {
        THAWANI_SECRET_KEY: TEST_SECRET,
        THAWANI_PUBLIC_KEY: TEST_PUBLIC,
        THAWANI_API_BASE: thawani.url,
        THAWANI_CHECKOUT_BASE: undefined,
        SITE_URL: undefined,
        UPSTASH_REDIS_REST_URL: redis.url,
        UPSTASH_REDIS_REST_TOKEN: TEST_UPSTASH_TOKEN,
        ...overrides,
      };
    },
    async close() {
      await Promise.all([thawani.close(), redis.close()]);
    },
  };
}

/** Signs a raw webhook body using the official Thawani HMAC-SHA256 scheme. */
export function signThawaniWebhook(rawBody, timestamp, secret = TEST_WEBHOOK_SECRET) {
  return crypto
    .createHmac("sha256", secret)
    .update(`${rawBody}-${timestamp}`, "utf8")
    .digest("hex");
}

function loadSecurityHeaders() {
  const config = JSON.parse(fs.readFileSync(path.join(repoRoot, "vercel.json"), "utf8"));
  const wildcard = config.headers.find((entry) => entry.source === "/(.*)");
  const headers = {};
  for (const { key, value } of wildcard.headers) headers[key] = value;
  return headers;
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
};

/**
 * Minimal stand-in for the static site + Vercel cleanUrls + the API
 * function, using the real CSP/security headers from vercel.json.
 */
async function nodeRequestToWebRequest(req, origin = "http://127.0.0.1") {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : String(value));
  }

  let body;
  if (req.method !== "GET" && req.method !== "HEAD") {
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    body = Buffer.concat(chunks);
  }

  return new Request(new URL(req.url, origin), {
    method: req.method,
    headers,
    body,
  });
}

async function forwardToWebHandler(handler, req, res) {
  try {
    const request = await nodeRequestToWebRequest(req);
    const response = await handler.fetch(request);
    res.statusCode = response.status;
    for (const [name, value] of response.headers) {
      res.setHeader(name, value);
    }
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    if (!res.headersSent) {
      res.statusCode = 500;
      res.end("Internal Server Error");
    } else {
      res.end();
    }
  }
}

export async function startAppServer() {
  const securityHeaders = loadSecurityHeaders();
  const staticFiles = new Map([
    ["/", "index.html"],
    ["/deposit", "deposit.html"],
    ["/ar", "ar.html"],
    ["/ar/deposit", "ar/deposit.html"],
    ["/privacy", "privacy.html"],
    ["/ar/privacy", "ar/privacy.html"],
    ["/404", "404.html"],
  ]);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const pathname = decodeURIComponent(url.pathname);

    for (const [name, value] of Object.entries(securityHeaders)) {
      res.setHeader(name, value);
    }

    if (pathname === "/api/create-deposit") {
      await forwardToWebHandler(createDepositHandler, req, res);
      return;
    }

    if (pathname === "/api/thawani/webhook") {
      await forwardToWebHandler(webhookHandler, req, res);
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.statusCode = 405;
      res.end("Method Not Allowed");
      return;
    }

    const relativePath = staticFiles.get(pathname) ?? pathname.replace(/^\/+/, "");
    const absolutePath = path.resolve(repoRoot, relativePath);
    const insideRoot = absolutePath === repoRoot || absolutePath.startsWith(repoRoot + path.sep);

    if (!relativePath || !insideRoot || !fs.existsSync(absolutePath) || !fs.statSync(absolutePath).isFile()) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end("Not found");
      return;
    }

    res.statusCode = 200;
    res.setHeader("Content-Type", MIME_TYPES[path.extname(absolutePath).toLowerCase()] ?? "application/octet-stream");
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    res.end(fs.readFileSync(absolutePath));
  });

  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}`, close: () => closeServer(server) };
}

/**
 * Invoke a Vercel web-standard handler (export default { fetch(request) })
 * with a real Request object, matching the production request/response shape.
 */
export async function invokeHandler(
  handler,
  {
    method = "POST",
    headers = {},
    body,
    path = "/api/create-deposit",
    origin = "http://127.0.0.1",
  } = {}
) {
  if (!handler || typeof handler.fetch !== "function") {
    throw new TypeError("Expected a web handler with a fetch(request) method");
  }

  const requestHeaders = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || value === null) continue;
    requestHeaders.set(name, String(value));
  }

  const upperMethod = String(method).toUpperCase();
  const init = { method: upperMethod, headers: requestHeaders };
  if (upperMethod !== "GET" && upperMethod !== "HEAD" && body !== undefined && body !== null) {
    init.body = body;
  }

  const request = new Request(`${origin}${path}`, init);
  const response = await handler.fetch(request);
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, headers: response.headers, text, json };
}
