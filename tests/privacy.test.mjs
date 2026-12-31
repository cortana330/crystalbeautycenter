import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { repoRoot, startAppServer } from "./helpers.mjs";

const read = (relativePath) => fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
const exists = (relativePath) => fs.existsSync(path.join(repoRoot, relativePath));

test("privacy pages: bilingual policy, deletion anchor, footer links and clean CSP markup", () => {
  const en = read("privacy.html");
  const ar = read("ar/privacy.html");
  const sitemap = read("sitemap.xml");

  for (const [label, html] of [
    ["EN", en],
    ["AR", ar],
  ]) {
    assert.ok(html.includes('id="data-deletion"'), `${label} must include the data deletion section`);
    assert.ok(html.includes('id="data-deletion-title"'), `${label} must label the data deletion section`);
    assert.ok(html.includes("info@crystalbeautycenter.com"), `${label} must include the contact email`);
    assert.ok(html.includes("wa.me/96896678580"), `${label} must include the WhatsApp contact`);
    assert.ok(html.includes("Thawani") || html.includes("ثواني باي"), `${label} must mention the payment processor`);
    assert.ok(html.includes("Upstash"), `${label} must mention booking state storage`);
    assert.ok(html.includes("Resend"), `${label} must mention email delivery`);
    assert.ok(html.includes("Cloudflare"), `${label} must mention DNS/network infrastructure`);
    // Automated WhatsApp/Meta messaging has been removed; manual WhatsApp contact remains.
    for (const removed of [
      "Meta / WhatsApp Cloud API",
      "Meta / واتساب كلاود إيه بي آي",
      "WhatsApp Cloud API",
      "via WhatsApp and email",
      "WhatsApp and email updates",
      "عبر واتساب والبريد الإلكتروني",
      "تحديثات واتساب والبريد الإلكتروني",
    ]) {
      assert.ok(!html.includes(removed), `${label} privacy policy must not mention automated WhatsApp/Meta: ${removed}`);
    }
    // CSP allows only self-hosted scripts and the existing JSON-LD hashes, so the policy pages add no inline code.
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/.test(html), `${label} must not use inline scripts`);
    assert.ok(!/\sstyle="/i.test(html), `${label} must not use inline style attributes`);
    assert.ok(html.includes('href="/assets/css/styles.css"'), `${label} should load the shared stylesheet`);
    assert.ok(!/<script\b/.test(html), `${label} should not need JavaScript`);
  }

  assert.match(en, /<html lang="en">/);
  assert.match(en, /<title>Privacy Policy \| Crystal Beauty Center<\/title>/);
  assert.match(en, /<link rel="canonical" href="https:\/\/crystalbeautycenter\.com\/privacy">/);
  assert.ok(en.includes('id="data-deletion"'));
  assert.ok(en.includes(">Data deletion</h2>"));
  assert.ok(en.includes("does not see or store your card details"));
  assert.ok(en.includes("do not sell"));
  assert.ok(en.includes("30 days"));
  assert.ok(en.includes("send payment and booking updates, including your PDF invoice, to you by email"));
  assert.ok(en.includes('class="lang-switch" href="/ar/privacy" hreflang="ar" lang="ar"'));
  assert.ok(en.includes('href="/"'));
  assert.ok(en.includes('href="/privacy" aria-current="page"'));

  assert.match(ar, /<html lang="ar" dir="rtl">/);
  assert.match(ar, /<title>سياسة الخصوصية \| كريستال بيوتي سنتر<\/title>/);
  assert.match(ar, /<link rel="canonical" href="https:\/\/crystalbeautycenter\.com\/ar\/privacy">/);
  assert.ok(ar.includes(">حذف البيانات</h2>"));
  assert.ok(ar.includes("ثواني باي"));
  assert.ok(ar.includes("30 يوماً"));
  assert.ok(ar.includes("إرسال تحديثات الدفع والحجز، بما فيها فاتورة PDF، إليك عبر البريد الإلكتروني"));
  assert.ok(ar.includes('class="lang-switch" href="/privacy" hreflang="en" lang="en"'));
  assert.ok(ar.includes('href="/ar/privacy" aria-current="page"'));
  assert.ok(ar.includes('href="/assets/css/rtl.css"'));

  // No consent checkbox is collected, so the policies must not claim consent data is collected.
  for (const removed of [
    "your consent to receive",
    "consent flag",
    "consent record",
    "withdraw your consent",
    "withdraw consent",
    "موافقتك على استلام",
    "إشارة الموافقة",
    "وسجل الموافقة",
    "سحب موافقتك",
    "سحبتِ موافقتك",
  ]) {
    assert.ok(!en.includes(removed) && !ar.includes(removed), `privacy policies must not claim consent collection: ${removed}`);
  }

  // Footer links on the English and Arabic home and deposit pages.
  for (const [file, href] of [
    ["index.html", "/privacy"],
    ["deposit.html", "/privacy"],
    ["ar.html", "/ar/privacy"],
    ["ar/deposit.html", "/ar/privacy"],
  ]) {
    const html = read(file);
    assert.ok(html.includes(`href="${href}"`), `${file} should link the privacy policy`);
  }

  // Both language versions and their alternates are in the sitemap.
  assert.ok(sitemap.includes("<loc>https://crystalbeautycenter.com/privacy</loc>"));
  assert.ok(sitemap.includes("<loc>https://crystalbeautycenter.com/ar/privacy</loc>"));
  assert.ok(sitemap.includes('hreflang="x-default" href="https://crystalbeautycenter.com/privacy"'));

  // Local assets referenced by the policy pages exist.
  for (const asset of ["assets/css/styles.css", "assets/css/rtl.css", "assets/images/logo.png", "assets/images/favicon-32.png"]) {
    assert.ok(exists(asset), `${asset} should exist`);
  }
});

test("privacy routes: public 200 responses with security headers and policy content", async () => {
  const app = await startAppServer();
  try {
    for (const [route, expected] of [
      ["/privacy", ["Privacy Policy", 'id="data-deletion"', "Data deletion", "Thawani Pay", "info@crystalbeautycenter.com"]],
      ["/ar/privacy", ['dir="rtl"', "سياسة الخصوصية", 'id="data-deletion"', "ثواني باي", "info@crystalbeautycenter.com"]],
    ]) {
      const response = await fetch(`${app.url}${route}`);
      assert.equal(response.status, 200, `${route} should return HTTP 200`);
      assert.match(response.headers.get("content-type") || "", /text\/html/);
      const csp = response.headers.get("content-security-policy") || "";
      assert.ok(csp.includes("default-src 'self'"), `${route} should send the site CSP`);
      const body = await response.text();
      for (const needle of expected) {
        assert.ok(body.includes(needle), `${route} should include ${needle}`);
      }
    }

    for (const link of ["/privacy", "/ar/privacy"]) {
      const response = await fetch(`${app.url}${link}`);
      assert.equal(response.status, 200);
    }
  } finally {
    await app.close();
  }
});
