import { t } from "./i18n.js";

const DOUYIN_HANDLE = "itdasheng";

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand when clipboard API is restricted.
  }

  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "true");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function initAuthorModal(): void {
  const triggerBtn = document.getElementById("author-modal-btn") as HTMLButtonElement | null;
  const modalBackdrop = document.getElementById("author-modal") as HTMLDivElement | null;
  const modalCard = document.getElementById("author-modal-card") as HTMLDivElement | null;
  const closeBtn = document.getElementById("author-modal-close") as HTMLButtonElement | null;
  const qrTriggerBtn = document.getElementById("author-qr-trigger") as HTMLButtonElement | null;
  const lightboxBackdrop = document.getElementById("author-qr-lightbox") as HTMLDivElement | null;
  const lightboxCard = document.getElementById("author-qr-lightbox-card") as HTMLDivElement | null;
  const lightboxCloseBtn = document.getElementById(
    "author-qr-lightbox-close",
  ) as HTMLButtonElement | null;
  const copyBtn = document.getElementById("author-copy-douyin-btn") as HTMLButtonElement | null;
  const copyLabel = document.getElementById("author-copy-douyin-label") as HTMLSpanElement | null;

  if (!triggerBtn || !modalBackdrop || !modalCard) {
    return;
  }

  let modalOpen = false;
  let qrZoomed = false;
  let copiedResetTimer: number | null = null;
  let lastFocusedEl: HTMLElement | null = null;

  const setCopiedVisual = (copied: boolean): void => {
    if (!copyBtn) {
      return;
    }
    copyBtn.classList.toggle("is-copied", copied);
    if (copyLabel) {
      copyLabel.textContent = copied
        ? t("author.copied")
        : t("author.copyDouyin");
    }
  };

  const closeLightbox = (): void => {
    if (!qrZoomed || !lightboxBackdrop) {
      return;
    }
    qrZoomed = false;
    lightboxBackdrop.hidden = true;
    qrTriggerBtn?.focus();
  };

  const openLightbox = (): void => {
    if (!modalOpen || !lightboxBackdrop) {
      return;
    }
    qrZoomed = true;
    lightboxBackdrop.hidden = false;
    lightboxCloseBtn?.focus();
  };

  const closeModal = (): void => {
    if (!modalOpen) {
      return;
    }
    qrZoomed = false;
    if (lightboxBackdrop) {
      lightboxBackdrop.hidden = true;
    }
    modalOpen = false;
    modalBackdrop.hidden = true;
    triggerBtn.setAttribute("aria-expanded", "false");
    if (lastFocusedEl && typeof lastFocusedEl.focus === "function") {
      lastFocusedEl.focus();
    } else {
      triggerBtn.focus();
    }
    lastFocusedEl = null;
  };

  const openModal = (): void => {
    if (modalOpen) {
      return;
    }
    lastFocusedEl =
      document.activeElement instanceof HTMLElement ? document.activeElement : triggerBtn;
    modalOpen = true;
    modalBackdrop.hidden = false;
    triggerBtn.setAttribute("aria-expanded", "true");
    closeBtn?.focus();
  };

  triggerBtn.addEventListener("click", () => {
    if (modalOpen) {
      closeModal();
    } else {
      openModal();
    }
  });

  closeBtn?.addEventListener("click", () => {
    closeModal();
  });

  modalBackdrop.addEventListener("click", (event) => {
    if (event.target === modalBackdrop) {
      closeModal();
    }
  });

  modalCard.addEventListener("pointerdown", (event) => {
    event.stopPropagation();
  });

  modalCard.addEventListener("click", (event) => {
    event.stopPropagation();
  });

  qrTriggerBtn?.addEventListener("click", () => {
    openLightbox();
  });

  lightboxCloseBtn?.addEventListener("click", () => {
    closeLightbox();
  });

  lightboxBackdrop?.addEventListener("click", (event) => {
    if (event.target === lightboxBackdrop) {
      closeLightbox();
    }
  });

  lightboxCard?.addEventListener("pointerdown", (event) => {
    event.stopPropagation();
  });

  lightboxCard?.addEventListener("click", (event) => {
    event.stopPropagation();
  });

  copyBtn?.addEventListener("click", () => {
    void copyText(DOUYIN_HANDLE).then((ok) => {
      if (!ok) {
        return;
      }
      setCopiedVisual(true);
      if (copiedResetTimer !== null) {
        window.clearTimeout(copiedResetTimer);
      }
      copiedResetTimer = window.setTimeout(() => {
        copiedResetTimer = null;
        setCopiedVisual(false);
      }, 2000);
    });
  });

  window.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") {
      return;
    }
    if (qrZoomed) {
      event.preventDefault();
      closeLightbox();
    } else if (modalOpen) {
      event.preventDefault();
      closeModal();
    }
  });
}
