/* Crystal Beauty Center — interactions for the /deposit page */
(() => {
  "use strict";

  const form = document.querySelector("[data-deposit-form]");
  const payButton = document.querySelector("[data-deposit-pay]");
  const status = document.querySelector("[data-deposit-status]");
  const notice = document.querySelector("[data-deposit-notice]");

  document.querySelectorAll("[data-year]").forEach((node) => {
    node.textContent = String(new Date().getFullYear());
  });

  if (!form || !payButton) return;

  const isArabic = (document.documentElement.lang || "").toLowerCase().startsWith("ar");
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
        successNotice:
          "شكراً لكِ. إذا أكملتِ دفع العربون البالغ {omr}، ستتحقق كريستال بيوتي سنتر من الدفع وترسل فاتورة PDF وتحديثات الدفع والحجز إلى بريدك الإلكتروني. استلام العربون لا يؤكد الموعد — ستتواصل معك كريستال بيوتي سنتر لتأكيد موعدك النهائي.",
        cancelledNotice:
          "تم إلغاء الدفع ولم يتم خصم أي مبلغ عبر هذه الصفحة. يمكنك المحاولة مرة أخرى متى شئتِ.",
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
        successNotice:
          "Thank you. If you completed the {omr} deposit payment, Crystal Beauty Center will verify it and send your PDF invoice/receipt and all payment and booking updates to your email address. Receiving the deposit does not confirm an appointment — Crystal Beauty Center will contact you to confirm your final appointment.",
        cancelledNotice:
          "Payment was cancelled and no payment was taken through this page. You can try again whenever you're ready.",
      };

  const defaultLabelNodes = [...payButton.childNodes].map((node) => node.cloneNode(true));

  const createOmrAmount = (amount = "10") => {
    const wrapper = document.createElement("span");
    wrapper.className = "omr-amount";
    wrapper.setAttribute("role", "img");
    wrapper.setAttribute("aria-label", isArabic ? `${amount} ريال عماني` : `${amount} Omani Rials`);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "omr-symbol");
    svg.setAttribute("viewBox", "0 0 922.01 479.53");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", "#omr-symbol");
    svg.append(use);
    const number = document.createElement("span");
    number.className = "omr-amount__num";
    number.setAttribute("aria-hidden", "true");
    number.textContent = amount;
    wrapper.append(svg, number);
    return wrapper;
  };

  const setNotice = (message, tone) => {
    if (!notice) return;
    notice.hidden = false;
    notice.dataset.tone = tone;
    if (message.includes("{omr}")) {
      const [before, ...after] = message.split("{omr}");
      notice.replaceChildren(
        document.createTextNode(before),
        createOmrAmount("10"),
        document.createTextNode(after.join(""))
      );
    } else {
      notice.textContent = message;
    }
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

  /* Return from Thawani: never treat the query string as payment proof. */
  const paymentState = new URLSearchParams(window.location.search).get("payment");
  if (notice && (paymentState === "success" || paymentState === "cancelled")) {
    setNotice(
      paymentState === "success" ? strings.successNotice : strings.cancelledNotice,
      paymentState
    );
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

    window.location.assign(checkoutUrl.href);
  });
})();
