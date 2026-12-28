/* Crystal Beauty Center — interactions */
(() => {
  "use strict";

  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const isArabic = (document.documentElement.lang || "").toLowerCase().startsWith("ar");
  const strings = isArabic
    ? {
        menu: "القائمة",
        closeMenu: "إغلاق القائمة",
        tabStatus: (name) => `تم عرض خدمات ${name}.`,
      }
    : {
        menu: "Menu",
        closeMenu: "Close menu",
        tabStatus: (name) => `${name} services shown.`,
      };

  /* ------------------------------------------------------------------ *
   * Header state
   * ------------------------------------------------------------------ */
  const header = document.querySelector("[data-header]");
  const updateHeader = () => {
    if (header) header.classList.toggle("is-scrolled", window.scrollY > 8);
  };
  updateHeader();
  window.addEventListener("scroll", updateHeader, { passive: true });

  /* ------------------------------------------------------------------ *
   * Mobile menu
   * ------------------------------------------------------------------ */
  const menuToggle = document.querySelector("[data-menu-toggle]");
  const mobileMenu = document.querySelector("[data-mobile-menu]");

  if (menuToggle && mobileMenu) {
    const menuLabel = menuToggle.querySelector(".menu-toggle__label");
    const isOpen = () => menuToggle.getAttribute("aria-expanded") === "true";
    const isVisible = (node) => Boolean(node.offsetWidth || node.offsetHeight || node.getClientRects().length);

    /* Everything outside the menu (and its toggle) is inert while it is open. */
    const backgroundNodes = [
      document.querySelector("main"),
      document.querySelector("footer"),
      document.querySelector(".skip-link"),
      document.querySelector(".site-header .brand"),
      document.querySelector(".primary-nav"),
      document.querySelector(".header-actions .lang-switch"),
      document.querySelector(".header-actions .btn"),
    ].filter(Boolean);

    const setBackgroundInert = (isInert) => {
      backgroundNodes.forEach((node) => {
        if (isInert) {
          node.setAttribute("inert", "");
          node.setAttribute("aria-hidden", "true");
        } else {
          node.removeAttribute("inert");
          node.removeAttribute("aria-hidden");
        }
      });
    };

    const menuFocusables = () => {
      const inside = Array.from(
        mobileMenu.querySelectorAll(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      );
      return [menuToggle, ...inside].filter(isVisible);
    };

    const setLabel = (open) => {
      if (menuLabel) menuLabel.textContent = open ? strings.closeMenu : strings.menu;
    };

    const openMenu = () => {
      mobileMenu.hidden = false;
      menuToggle.setAttribute("aria-expanded", "true");
      document.body.classList.add("nav-open");
      setBackgroundInert(true);
      setLabel(true);
      const firstLink = mobileMenu.querySelector("a");
      if (firstLink) firstLink.focus({ preventScroll: true });
    };

    const closeMenu = ({ restoreFocus = false } = {}) => {
      if (mobileMenu.hidden) return;
      mobileMenu.hidden = true;
      menuToggle.setAttribute("aria-expanded", "false");
      document.body.classList.remove("nav-open");
      setBackgroundInert(false);
      setLabel(false);
      if (restoreFocus) menuToggle.focus({ preventScroll: true });
    };

    menuToggle.addEventListener("click", () => {
      if (isOpen()) {
        closeMenu({ restoreFocus: true });
      } else {
        openMenu();
      }
    });

    mobileMenu.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", () => closeMenu({ restoreFocus: true }));
    });

    document.addEventListener("keydown", (event) => {
      if (!isOpen()) return;

      if (event.key === "Escape") {
        event.preventDefault();
        closeMenu({ restoreFocus: true });
        return;
      }

      if (event.key !== "Tab") return;

      const items = menuFocusables();
      if (!items.length) return;

      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;

      if (!items.includes(active)) {
        event.preventDefault();
        first.focus();
        return;
      }

      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    });

    window.addEventListener("resize", () => {
      if (window.innerWidth > 1000 && isOpen()) {
        closeMenu({ restoreFocus: true });
      }
    });
  }

  /* ------------------------------------------------------------------ *
   * Service tabs
   * ------------------------------------------------------------------ */
  const tabsRoot = document.querySelector("[data-tabs]");
  const labelForTab = (tab) => tab.textContent.trim().toLowerCase();

  if (tabsRoot) {
    const tabs = Array.from(tabsRoot.querySelectorAll('[role="tab"]'));
    const panels = Array.from(tabsRoot.querySelectorAll('[role="tabpanel"]'));
    const status = tabsRoot.querySelector("[data-tab-status]");

    /* `#bridal` is the bridal promotion section, so the bridal tab uses a distinct slug. */
    const TAB_SLUGS = { "tab-bridal": "bridal-services" };
    const tabSlug = (tab) => TAB_SLUGS[tab.id] || tab.id.replace(/^tab-/, "");
    const servicesSection = document.getElementById("services");

    const scrollToServices = ({ smooth = false } = {}) => {
      if (!servicesSection) return;
      servicesSection.scrollIntoView({
        behavior: smooth && !reduceMotion ? "smooth" : "instant",
        block: "start",
      });
    };

    const writeHash = (tab) => {
      const slug = tabSlug(tab);
      if (!slug) return;
      const url = new URL(window.location.href);
      if (url.hash === `#${slug}`) return;
      url.hash = slug;
      try {
        window.history.replaceState(null, "", url);
      } catch (error) {
        /* Some embedded/webview contexts disallow history writes. */
      }
    };

    const activateTab = (tab, { focusTab = false, announce = false, updateHash = false, scrollTab = false } = {}) => {
      tabs.forEach((item) => {
        const selected = item === tab;
        item.setAttribute("aria-selected", String(selected));
        item.tabIndex = selected ? 0 : -1;
      });

      panels.forEach((panel) => {
        panel.hidden = panel.id !== tab.getAttribute("aria-controls");
      });

      if (updateHash) writeHash(tab);
      if (focusTab) tab.focus({ preventScroll: true });
      if (scrollTab) {
        tab.scrollIntoView({
          block: "nearest",
          inline: "center",
          behavior: reduceMotion ? "auto" : "smooth",
        });
      }
      if (announce && status) {
        status.textContent = strings.tabStatus(tab.textContent.trim());
      }
    };

    const tabFromHash = () => {
      const rawHash = window.location.hash.replace(/^#/, "");
      if (!rawHash) return null;
      let hash = rawHash;
      try {
        hash = decodeURIComponent(rawHash);
      } catch (error) {
        /* Keep the raw hash if it is not valid percent-encoding. */
      }
      return tabs.find((tab) => tabSlug(tab) === hash) || null;
    };

    const arrowStep = isArabic ? -1 : 1;

    tabs.forEach((tab) => {
      tab.addEventListener("click", () => activateTab(tab, { announce: true, updateHash: true }));
      tab.addEventListener("keydown", (event) => {
        const index = tabs.indexOf(tab);
        let next = null;
        if (event.key === "ArrowRight") next = tabs[(index + arrowStep + tabs.length) % tabs.length];
        if (event.key === "ArrowLeft") next = tabs[(index - arrowStep + tabs.length) % tabs.length];
        if (event.key === "Home") next = tabs[0];
        if (event.key === "End") next = tabs[tabs.length - 1];

        if (next) {
          event.preventDefault();
          activateTab(next, { focusTab: true, scrollTab: true, announce: true, updateHash: true });
        }
      });
    });

    document.querySelectorAll("[data-open-tab]").forEach((trigger) => {
      trigger.addEventListener("click", () => {
        const target = document.getElementById(`tab-${trigger.dataset.openTab}`);
        if (!target) return;
        activateTab(target, { announce: true, updateHash: true, scrollTab: true });

        scrollToServices({ smooth: true });
        window.setTimeout(() => target.focus({ preventScroll: true }), reduceMotion ? 0 : 420);
      });
    });

    window.addEventListener("hashchange", () => {
      const tab = tabFromHash();
      if (!tab) return;
      if (tab.getAttribute("aria-selected") !== "true") {
        activateTab(tab, { announce: true, scrollTab: true });
      }
      scrollToServices();
    });

    const initialTab = tabFromHash();
    if (initialTab) {
      activateTab(initialTab);
      scrollToServices();
    }
  }

  /* ------------------------------------------------------------------ *
   * Gallery lightbox
   * ------------------------------------------------------------------ */
  const galleryItems = Array.from(document.querySelectorAll("[data-gallery-item]"));
  const lightbox = document.querySelector("[data-lightbox]");

  if (galleryItems.length && lightbox) {
    const image = lightbox.querySelector("[data-lightbox-image]");
    const caption = lightbox.querySelector("[data-lightbox-caption]");
    const closeButton = lightbox.querySelector("[data-lightbox-close]");
    const prevButton = lightbox.querySelector("[data-lightbox-prev]");
    const nextButton = lightbox.querySelector("[data-lightbox-next]");
    let currentIndex = 0;
    let lastTrigger = null;

    const lightboxFocusables = () =>
      Array.from(
        lightbox.querySelectorAll(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((node) => node.offsetWidth || node.offsetHeight || node.getClientRects().length);

    const restoreTriggerFocus = () => {
      if (lastTrigger && document.contains(lastTrigger)) {
        lastTrigger.focus({ preventScroll: true });
      }
    };

    const showSlide = (index) => {
      currentIndex = (index + galleryItems.length) % galleryItems.length;
      const trigger = galleryItems[currentIndex];
      const source = trigger.querySelector("img");
      if (!source || !image) return;

      image.src = source.currentSrc || source.src;
      image.alt = source.alt;
      if (caption) caption.textContent = trigger.dataset.caption || "";
    };

    const openLightbox = (index, trigger) => {
      lastTrigger = trigger;
      showSlide(index);
      if (typeof lightbox.showModal === "function") {
        lightbox.showModal();
      } else {
        lightbox.setAttribute("open", "");
      }
      document.body.classList.add("lightbox-open");
      if (closeButton) closeButton.focus({ preventScroll: true });
    };

    const closeLightbox = () => {
      if (typeof lightbox.close === "function" && lightbox.open) {
        lightbox.close();
      } else {
        lightbox.removeAttribute("open");
      }
      document.body.classList.remove("lightbox-open");
      restoreTriggerFocus();
    };

    galleryItems.forEach((item, index) => {
      item.addEventListener("click", () => openLightbox(index, item));
    });

    closeButton?.addEventListener("click", closeLightbox);
    prevButton?.addEventListener("click", () => showSlide(currentIndex - 1));
    nextButton?.addEventListener("click", () => showSlide(currentIndex + 1));

    lightbox.addEventListener("click", (event) => {
      if (event.target === lightbox) closeLightbox();
    });

    lightbox.addEventListener("cancel", (event) => {
      event.preventDefault();
      closeLightbox();
    });

    const lightboxStep = isArabic ? -1 : 1;

    lightbox.addEventListener("keydown", (event) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        showSlide(currentIndex - lightboxStep);
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        showSlide(currentIndex + lightboxStep);
      }
    });

    document.addEventListener("keydown", (event) => {
      if (event.key !== "Tab" || !lightbox.hasAttribute("open")) return;

      const items = lightboxFocusables();
      if (!items.length) {
        event.preventDefault();
        return;
      }

      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;

      if (!items.includes(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }

      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    });

    lightbox.addEventListener("close", () => {
      document.body.classList.remove("lightbox-open");
      restoreTriggerFocus();
    });
  }

  /* ------------------------------------------------------------------ *
   * Year + branch data
   * ------------------------------------------------------------------ */
  document.querySelectorAll("[data-year]").forEach((node) => {
    node.textContent = String(new Date().getFullYear());
  });

})();
