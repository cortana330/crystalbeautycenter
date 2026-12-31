/* Crystal Beauty Center — interactions for the /deposit pages */
(() => {
  "use strict";

  const form = document.querySelector("[data-deposit-form]");
  const payButton = document.querySelector("[data-deposit-pay]");
  const status = document.querySelector("[data-deposit-status]");
  const notice = document.querySelector("[data-deposit-notice]");
  const successSection = document.querySelector("[data-deposit-success]");
  const flowSection = document.querySelector("[data-deposit-flow]");

  document.querySelectorAll("[data-year]").forEach((node) => {
    node.textContent = String(new Date().getFullYear());
  });

  if (!form || !payButton) return;

  const isArabic = (document.documentElement.lang || "").toLowerCase().startsWith("ar");
  const REFERENCE_STORAGE_KEY = "crystalDepositReference";
  const REFERENCE_PATTERN = /^mahva-deposit-\d{10,20}-[0-9a-f]{12}$/;
  const STATUS_POLL_INTERVAL_MS = 2000;
  const STATUS_POLL_TIMEOUT_MS = 40000;
  const MANUAL_WHATSAPP_NUMBER = "96896678580";

  const strings = isArabic
    ? {
        genericError: "تعذّر بدء عملية الدفع. يرجى المحاولة مرة أخرى.",
        starting: "جارٍ بدء الدفع الآمن…",
        networkError: "تعذّر الوصول إلى خدمة الدفع. يرجى التحقق من اتصالك والمحاولة مرة أخرى.",
        validationSummary: "يرجى مراجعة الحقول المحددة أدناه.",
        nameRequired: "يرجى إدخال الاسم الكامل.",
        nameInvalid: "يجب أن يتكوّن الاسم الكامل من حرفين إلى 100 حرف.",
        phoneRequired: "يرجى إدخال رقم الهاتف.",
        phoneInvalid: "يرجى إدخال رقم هاتف صحيح.",
        emailRequired: "يرجى إدخال البريد الإلكتروني.",
        emailInvalid: "يرجى إدخال بريد إلكتروني صحيح.",
        consentRequired: "يرجى الموافقة على استلام تحديثات الدفع والحجز عبر البريد الإلكتروني فقط.",
        cancelledNotice:
          "تم إلغاء الدفع ولم يتم خصم أي مبلغ عبر هذه الصفحة. يمكنك المحاولة مرة أخرى متى شئتِ.",
        verifyingTitle: "جارٍ تأكيد الدفع…",
        verifyingText:
          "يرجى الانتظار بينما نتحقق من دفعتك لدى ثواني باي. عادةً لا يستغرق ذلك سوى ثوانٍ.",
        retryTitle: "ما زلنا نتحقق من دفعتك",
        retryText:
          "إذا أكملتِ الدفع، قد يستغرق تأكيده لدى ثواني باي وقتاً أطول قليلاً. يمكنك التحقق مرة أخرى أو مراسلتنا عبر واتساب.",
        fallbackTitle: "تعذّر علينا تأكيد هذا الدفع",
        fallbackText:
          "إذا أكملتِ الدفع، يرجى مراسلة كريستال بيوتي سنتر عبر واتساب على +968 9667 8580 وسنتحقق منه لكِ.",
        shareTitle: "تأكيد دفع عربون كريستال بيوتي سنتر",
        sharePreparing: "جارٍ تجهيز الفاتورة…",
        shareDownloaded: "تم تنزيل الفاتورة. أرفقيها في واتساب لإرسالها.",
        shareError: "تعذّر تجهيز الفاتورة. استخدمي زر تحميل فاتورة PDF وأرفقيها في واتساب.",
        shareMessage: (reference) =>
          `مرحباً كريستال بيوتي سنتر، دفعت عربون الحجز البالغ 10 ريال عماني (رقم مرجع الحجز: ${reference}). يرجى الاطلاع على تأكيد الدفع.`,
        whatsappHelpMessage:
          "مرحباً كريستال بيوتي سنتر، أحتاج إلى مساعدة لتأكيد دفعة العربون.",
      }
    : {
        genericError: "We couldn't start the payment. Please try again.",
        starting: "Starting secure payment…",
        networkError: "We couldn't reach the payment service. Please check your connection and try again.",
        validationSummary: "Please review the highlighted fields below.",
        nameRequired: "Please enter your full name.",
        nameInvalid: "Full name must be between 2 and 100 characters.",
        phoneRequired: "Please enter your phone number.",
        phoneInvalid: "Please enter a valid phone number.",
        emailRequired: "Please enter your email address.",
        emailInvalid: "Please enter a valid email address.",
        consentRequired: "Please agree to receive payment and booking updates by email only.",
        cancelledNotice:
          "Payment was cancelled and no payment was taken through this page. You can try again whenever you're ready.",
        verifyingTitle: "Confirming your payment…",
        verifyingText:
          "Please wait while we verify your payment with Thawani Pay. This usually takes a few seconds.",
        retryTitle: "We're still confirming your payment",
        retryText:
          "If you completed the payment, it can take a little longer for Thawani Pay to confirm it. You can check again or message us on WhatsApp.",
        fallbackTitle: "We couldn't confirm this payment",
        fallbackText:
          "If you completed the payment, please message Crystal Beauty Center on WhatsApp at +968 9667 8580 and we will check it for you.",
        shareTitle: "Crystal Beauty Center deposit payment confirmation",
        sharePreparing: "Preparing your invoice…",
        shareDownloaded: "Invoice downloaded. Attach it in WhatsApp to send it.",
        shareError: "Couldn't prepare the invoice. Use Download PDF invoice and attach it in WhatsApp.",
        shareMessage: (reference) =>
          `Hello Crystal Beauty Center, I paid the OMR 10 booking deposit (booking reference: ${reference}). Please see my payment confirmation.`,
        whatsappHelpMessage:
          "Hello Crystal Beauty Center, I need help confirming my deposit payment.",
      };

  const whatsappUrl = (message) =>
    `https://wa.me/${MANUAL_WHATSAPP_NUMBER}?text=${encodeURIComponent(message)}`;

  const defaultLabelNodes = [...payButton.childNodes].map((node) => node.cloneNode(true));

  const setNotice = (message, tone) => {
    if (!notice) return;
    notice.hidden = false;
    notice.dataset.tone = tone;
    notice.textContent = message;
  };

  const setStatus = (message, tone) => {
    if (!status) return;
    status.hidden = !message;
    status.textContent = message || "";
    if (tone) {
      status.dataset.tone = tone;
      status.setAttribute("role", tone === "error" ? "alert" : "status");
    } else {
      delete status.dataset.tone;
      status.setAttribute("role", "status");
    }
  };

  const resetButton = () => {
    payButton.disabled = false;
    payButton.removeAttribute("aria-busy");
    payButton.replaceChildren(...defaultLabelNodes.map((node) => node.cloneNode(true)));
  };

  const normalizePhone = (raw) => {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 32) return null;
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
  };

  const fields = {
    fullName: form.querySelector('[name="fullName"]'),
    phone: form.querySelector('[name="phone"]'),
    email: form.querySelector('[name="email"]'),
    consent: form.querySelector('[name="consent"]'),
  };

  const setFieldError = (name, message) => {
    const input = fields[name];
    const errorNode = form.querySelector(`[data-error-for="${name}"]`);
    if (errorNode) {
      errorNode.hidden = !message;
      if (typeof message === "string") {
        errorNode.textContent = message;
      } else {
        errorNode.replaceChildren();
        if (message) errorNode.append(message);
      }
    }
    if (input) {
      if (message) {
        input.setAttribute("aria-invalid", "true");
      } else {
        input.removeAttribute("aria-invalid");
      }
    }
  };

  const validateField = (name) => {
    const input = fields[name];
    const value = input ? input.value : "";
    switch (name) {
      case "fullName": {
        const rawValue = String(value);
        const trimmed = rawValue.trim().replace(/\s+/g, " ");
        if (!trimmed) return { error: strings.nameRequired };
        if (trimmed.length < 2 || trimmed.length > 100 || /[\u0000-\u001f\u007f]/.test(rawValue)) {
          return { error: strings.nameInvalid };
        }
        return { value: trimmed };
      }
      case "phone": {
        const trimmed = String(value).trim();
        if (!trimmed) return { error: strings.phoneRequired };
        const normalized = normalizePhone(trimmed);
        if (!normalized) return { error: strings.phoneInvalid };
        return { value: normalized };
      }
      case "email": {
        const trimmed = String(value).trim();
        if (!trimmed) return { error: strings.emailRequired };
        if (trimmed.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed)) {
          return { error: strings.emailInvalid };
        }
        return { value: trimmed };
      }
      case "consent": {
        if (!input || !input.checked) return { error: strings.consentRequired };
        return { value: true };
      }
      default:
        return {};
    }
  };

  const validateForm = () => {
    const order = ["fullName", "phone", "email", "consent"];
    const values = {};
    let firstInvalid = null;

    for (const name of order) {
      const result = validateField(name);
      if (result.error) {
        setFieldError(name, result.error);
        if (!firstInvalid) firstInvalid = name;
      } else {
        setFieldError(name, "");
        values[name] = result.value;
      }
    }

    return { values, firstInvalid };
  };

  ["fullName", "phone", "email", "consent"].forEach((name) => {
    const input = fields[name];
    if (!input) return;
    const eventName = input.type === "checkbox" ? "change" : "input";
    input.addEventListener(eventName, () => {
      setFieldError(name, "");
      if (status && status.dataset.tone === "error") setStatus("", "");
    });
  });

  /* ---------- Return from Thawani: server-verified success screen ---------- */

  const bodyStates = [
    "deposit-state-verifying",
    "deposit-state-retry",
    "deposit-state-fallback",
    "deposit-state-success",
  ];
  const setBodyState = (state) => {
    document.body.classList.remove(...bodyStates);
    if (state) document.body.classList.add(`deposit-state-${state}`);
  };

  const storeReference = (reference) => {
    if (!REFERENCE_PATTERN.test(reference)) return;
    try {
      window.sessionStorage.setItem(REFERENCE_STORAGE_KEY, reference);
    } catch {
      // Storage can be unavailable in private browsing; URL ref remains primary.
    }
    try {
      window.localStorage.setItem(REFERENCE_STORAGE_KEY, reference);
    } catch {
      // Ignore unavailable storage.
    }
  };

  const readStoredReference = () => {
    try {
      const value = window.sessionStorage.getItem(REFERENCE_STORAGE_KEY);
      if (value && REFERENCE_PATTERN.test(value)) return value;
    } catch {
      // Ignore unavailable storage.
    }
    try {
      const value = window.localStorage.getItem(REFERENCE_STORAGE_KEY);
      if (value && REFERENCE_PATTERN.test(value)) return value;
    } catch {
      // Ignore unavailable storage.
    }
    return null;
  };

  const clearStoredReference = () => {
    try {
      window.sessionStorage.removeItem(REFERENCE_STORAGE_KEY);
    } catch {
      // Ignore unavailable storage.
    }
    try {
      window.localStorage.removeItem(REFERENCE_STORAGE_KEY);
    } catch {
      // Ignore unavailable storage.
    }
  };

  const formatPaymentDate = (iso) => {
    if (typeof iso !== "string" || !iso) return "—";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "—";
    try {
      const parts = new Intl.DateTimeFormat(isArabic ? "ar-OM" : "en-GB", {
        timeZone: "Asia/Muscat",
        day: "numeric",
        month: "long",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).formatToParts(date);
      const values = {};
      for (const part of parts) {
        if (part.type !== "literal") values[part.type] = part.value;
      }
      return `${values.day} ${values.month} ${values.year}, ${values.hour}:${values.minute}`;
    } catch {
      return iso;
    }
  };

  const successName = successSection?.querySelector("[data-success-name]");
  const successDate = successSection?.querySelector("[data-success-date]");
  const successThawaniRow = successSection?.querySelector("[data-success-thawani-row]");
  const successThawani = successSection?.querySelector("[data-success-thawani]");
  const successReference = successSection?.querySelector("[data-success-reference]");
  const successShareButton = successSection?.querySelector("[data-success-share]");
  const successWhatsapp = successSection?.querySelector("[data-success-whatsapp]");
  const successInvoice = successSection?.querySelector("[data-success-invoice]");
  const successShareStatus = successSection?.querySelector("[data-success-share-status]");

  const flowSpinner = flowSection?.querySelector("[data-flow-spinner]");
  const flowTitle = flowSection?.querySelector("[data-flow-title]");
  const flowText = flowSection?.querySelector("[data-flow-text]");
  const flowActions = flowSection?.querySelector("[data-flow-actions]");
  const flowRetry = flowSection?.querySelector("[data-flow-retry]");
  const flowWhatsapp = flowSection?.querySelector("[data-flow-whatsapp]");
  const flowRestart = flowSection?.querySelector("[data-flow-restart]");

  const invoiceUrlFor = (reference) =>
    `/api/deposit-invoice?ref=${encodeURIComponent(reference)}`;

  let currentReference = null;
  let currentSuccess = null;
  let invoiceBlobPromise = null;
  let activeStatusRun = 0;

  const supportsFileShare = (() => {
    try {
      if (
        typeof navigator === "undefined" ||
        typeof navigator.share !== "function" ||
        typeof navigator.canShare !== "function" ||
        typeof File !== "function"
      ) {
        return false;
      }
      const probe = new File([new Blob(["pdf"], { type: "application/pdf" })], "invoice.pdf", {
        type: "application/pdf",
      });
      return navigator.canShare({ files: [probe] });
    } catch {
      return false;
    }
  })();

  const loadInvoiceBlob = (reference) => {
    if (!invoiceBlobPromise) {
      invoiceBlobPromise = fetch(invoiceUrlFor(reference), {
        credentials: "same-origin",
        cache: "no-store",
        headers: { Accept: "application/pdf" },
      })
        .then((response) => {
          if (!response.ok) throw new Error("invoice_unavailable");
          return response.blob();
        })
        .catch((error) => {
          invoiceBlobPromise = null;
          throw error;
        });
    }
    return invoiceBlobPromise;
  };

  const showFlow = (mode) => {
    if (!flowSection || !successSection) return;
    const copy =
      mode === "retry"
        ? { title: strings.retryTitle, text: strings.retryText }
        : mode === "fallback"
          ? { title: strings.fallbackTitle, text: strings.fallbackText }
          : { title: strings.verifyingTitle, text: strings.verifyingText };
    if (flowTitle) flowTitle.textContent = copy.title;
    if (flowText) flowText.textContent = copy.text;
    if (flowSpinner) flowSpinner.hidden = mode !== "verifying";
    if (flowActions) flowActions.hidden = mode === "verifying";
    if (flowRetry) flowRetry.hidden = mode !== "retry";
    if (flowRestart) flowRestart.hidden = mode !== "fallback";
    if (flowWhatsapp) flowWhatsapp.href = whatsappUrl(strings.whatsappHelpMessage);
    successSection.hidden = true;
    flowSection.hidden = false;
    setBodyState(mode);
  };

  const showSuccess = (data) => {
    if (!successSection || !flowSection) return;
    currentSuccess = data;
    currentReference = data.reference;
    invoiceBlobPromise = null;

    if (successName) {
      const name = typeof data.customerName === "string" ? data.customerName.trim() : "";
      successName.textContent = name || "—";
    }
    if (successDate) successDate.textContent = formatPaymentDate(data.paidAt);

    const thawani =
      typeof data.thawaniInvoice === "string" && data.thawaniInvoice.trim()
        ? data.thawaniInvoice.trim()
        : typeof data.thawaniReference === "string" && data.thawaniReference.trim()
          ? data.thawaniReference.trim()
          : "";
    if (successThawani && successThawaniRow) {
      if (thawani) {
        successThawani.textContent = thawani;
        successThawaniRow.hidden = false;
      } else {
        successThawani.textContent = "—";
        successThawaniRow.hidden = true;
      }
    }
    if (successReference) successReference.textContent = data.reference;

    const shareMessage = strings.shareMessage(data.reference);
    if (successWhatsapp) successWhatsapp.href = whatsappUrl(shareMessage);
    if (successInvoice) {
      successInvoice.href = invoiceUrlFor(data.reference);
      successInvoice.setAttribute(
        "download",
        `Crystal-Beauty-Center-Deposit-Invoice-${data.reference}.pdf`
      );
    }
    if (successShareStatus) successShareStatus.textContent = "";

    flowSection.hidden = true;
    successSection.hidden = false;
    setBodyState("success");

    // Warm the PDF in the background so a tap on Share can use it immediately.
    loadInvoiceBlob(data.reference).catch(() => {});
  };

  const runStatusCheck = async (reference) => {
    const runId = ++activeStatusRun;
    currentReference = reference;
    showFlow("verifying");
    const startedAt = Date.now();

    while (runId === activeStatusRun) {
      let data = null;
      let httpStatus = 0;
      try {
        const response = await fetch(`/api/deposit-status?ref=${encodeURIComponent(reference)}`, {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
          headers: { Accept: "application/json" },
        });
        httpStatus = response.status;
        try {
          data = await response.json();
        } catch {
          data = null;
        }
      } catch {
        data = null;
      }
      if (runId !== activeStatusRun) return;

      const state = data && typeof data.status === "string" ? data.status : "error";
      if (
        state === "paid" &&
        data.reference === reference &&
        typeof data.customerName === "string"
      ) {
        clearStoredReference();
        showSuccess(data);
        return;
      }
      if (
        state === "invalid" ||
        state === "not_found" ||
        httpStatus === 400 ||
        httpStatus === 404
      ) {
        clearStoredReference();
        showFlow("fallback");
        return;
      }
      if (Date.now() - startedAt >= STATUS_POLL_TIMEOUT_MS) {
        showFlow("retry");
        return;
      }
      await new Promise((resolve) => window.setTimeout(resolve, STATUS_POLL_INTERVAL_MS));
    }
  };

  if (flowRetry) {
    flowRetry.addEventListener("click", () => {
      if (currentReference) runStatusCheck(currentReference);
    });
  }

  if (successShareButton) {
    successShareButton.addEventListener("click", async () => {
      if (!currentSuccess || !successInvoice || !successWhatsapp) return;
      const reference = currentSuccess.reference;
      const shareMessage = strings.shareMessage(reference);

      if (!supportsFileShare) {
        successInvoice.click();
        window.open(whatsappUrl(shareMessage), "_blank", "noopener");
        if (successShareStatus) successShareStatus.textContent = strings.shareDownloaded;
        return;
      }

      successShareButton.disabled = true;
      if (successShareStatus) successShareStatus.textContent = strings.sharePreparing;
      try {
        const blob = await loadInvoiceBlob(reference);
        const file = new File(
          [blob],
          `Crystal-Beauty-Center-Deposit-Invoice-${reference}.pdf`,
          { type: "application/pdf" }
        );
        if (!navigator.canShare || !navigator.canShare({ files: [file] })) {
          successInvoice.click();
          window.open(whatsappUrl(shareMessage), "_blank", "noopener");
          if (successShareStatus) successShareStatus.textContent = strings.shareDownloaded;
          return;
        }
        await navigator.share({
          files: [file],
          title: strings.shareTitle,
          text: shareMessage,
        });
        if (successShareStatus) successShareStatus.textContent = "";
      } catch (error) {
        if (error && error.name === "AbortError") {
          if (successShareStatus) successShareStatus.textContent = "";
          return;
        }
        if (successShareStatus) successShareStatus.textContent = strings.shareError;
      } finally {
        successShareButton.disabled = false;
      }
    });
  }

  const urlParams = new URLSearchParams(window.location.search);
  const paymentState = urlParams.get("payment");
  const queryReference = (urlParams.get("ref") || "").trim();

  if (paymentState === "success") {
    const reference =
      REFERENCE_PATTERN.test(queryReference) ? queryReference : readStoredReference();
    if (reference) {
      runStatusCheck(reference);
    } else {
      showFlow("fallback");
    }
  } else if (paymentState === "cancelled") {
    clearStoredReference();
    setNotice(strings.cancelledNotice, "cancelled");
  }

  let pending = false;

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (pending) return;

    const { values, firstInvalid } = validateForm();
    if (firstInvalid) {
      setStatus(strings.validationSummary, "error");
      const input = fields[firstInvalid];
      if (input) input.focus();
      return;
    }

    pending = true;
    payButton.disabled = true;
    payButton.setAttribute("aria-busy", "true");
    payButton.textContent = strings.starting;
    setStatus("", "");

    let response;
    try {
      response = await fetch(isArabic ? "/api/create-deposit?lang=ar" : "/api/create-deposit", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          fullName: values.fullName,
          phone: values.phone,
          email: values.email,
          consent: values.consent === true,
          language: isArabic ? "ar" : "en",
        }),
        credentials: "same-origin",
        cache: "no-store",
      });
    } catch (error) {
      pending = false;
      resetButton();
      setStatus(strings.networkError, "error");
      return;
    }

    let data = null;
    try {
      data = await response.json();
    } catch (error) {
      data = null;
    }

    if (!response.ok || !data || typeof data.checkoutUrl !== "string") {
      pending = false;
      resetButton();
      setStatus(strings.genericError, "error");
      return;
    }

    let checkoutUrl;
    try {
      checkoutUrl = new URL(data.checkoutUrl, window.location.origin);
    } catch (error) {
      checkoutUrl = null;
    }

    if (
      !checkoutUrl ||
      (checkoutUrl.protocol !== "https:" && checkoutUrl.protocol !== "http:")
    ) {
      pending = false;
      resetButton();
      setStatus(strings.genericError, "error");
      return;
    }

    if (typeof data.reference === "string") {
      storeReference(data.reference);
    }

    window.location.assign(checkoutUrl.href);
  });
})();
