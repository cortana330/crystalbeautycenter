/* Crystal Beauty Center — interactions for the /deposit page */
(() => {
  "use strict";

  const payButton = document.querySelector("[data-deposit-pay]");
  const status = document.querySelector("[data-deposit-status]");
  const notice = document.querySelector("[data-deposit-notice]");

  document.querySelectorAll("[data-year]").forEach((node) => {
    node.textContent = String(new Date().getFullYear());
  });

  if (!payButton) return;

  const isArabic = (document.documentElement.lang || "").toLowerCase().startsWith("ar");
  const strings = isArabic
    ? {
        genericError: "تعذّر بدء عملية الدفع. يرجى المحاولة مرة أخرى.",
        starting: "جارٍ بدء الدفع الآمن…",
        networkError: "تعذّر الوصول إلى خدمة الدفع. يرجى التحقق من اتصالك والمحاولة مرة أخرى.",
        successNotice:
          "شكراً لكِ. إذا أكملتِ الدفع، أرسلي الإيصال إلى كريستال بيوتي سنتر عبر واتساب. لا يتم تأكيد موعدك إلا بعد أن تتحقق كريستال بيوتي سنتر من الدفع.",
        cancelledNotice:
          "تم إلغاء الدفع ولم يتم خصم أي مبلغ عبر هذه الصفحة. يمكنك المحاولة مرة أخرى متى شئتِ.",
      }
    : {
        genericError: "We couldn't start the payment. Please try again.",
        starting: "Starting secure payment…",
        networkError: "We couldn't reach the payment service. Please check your connection and try again.",
        successNotice:
          "Thank you. If you completed the payment, send your receipt to Crystal Beauty Center on WhatsApp. Your appointment is confirmed only after Crystal Beauty Center verifies the payment.",
        cancelledNotice:
          "Payment was cancelled and no payment was taken through this page. You can try again whenever you're ready.",
      };

  const defaultLabel = payButton.textContent.trim();

  const setStatus = (message, tone) => {
    if (!status) return;
    status.hidden = !message;
    status.textContent = message || "";
    if (tone) {
      status.dataset.tone = tone;
    } else {
      delete status.dataset.tone;
    }
  };

  const resetButton = () => {
    payButton.disabled = false;
    payButton.removeAttribute("aria-busy");
    payButton.textContent = defaultLabel;
  };

  /* Return from Thawani: never treat the query string as payment proof. */
  const paymentState = new URLSearchParams(window.location.search).get("payment");
  if (notice && (paymentState === "success" || paymentState === "cancelled")) {
    notice.hidden = false;
    notice.dataset.tone = paymentState;
    notice.textContent =
      paymentState === "success" ? strings.successNotice : strings.cancelledNotice;
  }

  let pending = false;

  payButton.addEventListener("click", async () => {
    if (pending) return;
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
        body: "{}",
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
      const serverError = !isArabic && data && typeof data.error === "string" && data.error ? data.error : "";
      setStatus(serverError || strings.genericError, "error");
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
