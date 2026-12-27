// Shared local test harness for the /deposit page and api/create-deposit.
// No package dependencies: uses Node's built-in http/fetch only.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);

export const repoRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

export const TEST_SECRET = "sk_test_secret_do_not_leak";
export const TEST_PUBLIC = "pk_test_public";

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
    setResponder(fn) {
      responder = fn;
    },
    reset() {
      requests.length = 0;
      checkoutRequests.length = 0;
    },
    close: () => closeServer(server),
  };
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
export async function startAppServer() {
  const handler = require("../api/create-deposit.js");
  const securityHeaders = loadSecurityHeaders();
  const staticFiles = new Map([
    ["/", "index.html"],
    ["/deposit", "deposit.html"],
    ["/ar", "ar.html"],
    ["/ar/deposit", "ar/deposit.html"],
    ["/404", "404.html"],
  ]);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const pathname = decodeURIComponent(url.pathname);

    for (const [name, value] of Object.entries(securityHeaders)) {
      res.setHeader(name, value);
    }

    if (pathname === "/api/create-deposit") {
      try {
        await handler(req, res);
      } catch {
        res.statusCode = 500;
        res.end("Internal Server Error");
      }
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

/** Invoke the serverless handler through a real local HTTP request. */
export async function invokeHandler(handler, { method = "POST", headers = {}, body, path = "/api/create-deposit" } = {}) {
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch(() => {
      res.statusCode = 500;
      res.end("Internal Server Error");
    });
  });
  const port = await listen(server);
  try {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers,
      body,
    });
    const text = await response.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: response.status, headers: response.headers, text, json };
  } finally {
    await closeServer(server);
  }
}
