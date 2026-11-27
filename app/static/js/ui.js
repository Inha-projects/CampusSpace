export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export function isoDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export const today = () => isoDate(new Date());

export function addDays(iso, n) {
  const [y, m, d] = iso.split("-").map(Number);
  return isoDate(new Date(y, m - 1, d + n));
}

function parseDay(iso) {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d);
}

export const fmtDate = (iso) =>
  parseDay(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

export const fmtLongDate = (iso) =>
  parseDay(iso).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });

export const fmtDateTime = (iso) =>
  new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export const fmtSlot = (s) => `${s.start_time}–${s.end_time}`;

// True once `time` (HH:MM) has passed on that date.
export function isPast(dateIso, time) {
  const t = today();
  if (dateIso !== t) return dateIso < t;
  const [h, m] = time.split(":").map(Number);
  const now = new Date();
  return now.getHours() * 60 + now.getMinutes() >= h * 60 + m;
}

export function plural(n, word) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

export function toast(message, kind = "ok") {
  const el = document.createElement("div");
  el.className = `toast toast-${kind}`;
  el.setAttribute("role", kind === "error" ? "alert" : "status");
  el.textContent = message;
  $("#toasts").append(el);
  setTimeout(() => el.classList.add("toast-out"), 3500);
  setTimeout(() => el.remove(), 3900);
}

export const toastError = (err) => toast(err.message, "error");

export function showError(box, message) {
  box.textContent = message || "";
  box.hidden = !message;
}

// render(body, close) fills the dialog; close(value) resolves the promise.
export function openModal(title, render) {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";
    backdrop.innerHTML = `
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div class="modal-head">
          <h2 id="modal-title">${esc(title)}</h2>
          <button class="icon-btn" data-x aria-label="Close">${icon("x")}</button>
        </div>
        <div class="modal-body"></div>
      </div>`;
    const opener = document.activeElement;
    let closed = false;
    const close = (value) => {
      if (closed) return;
      closed = true;
      document.removeEventListener("keydown", onKey);
      backdrop.remove();
      opener?.focus?.();
      resolve(value);
    };
    const onKey = (e) => e.key === "Escape" && close();
    document.addEventListener("keydown", onKey);
    backdrop.addEventListener("mousedown", (e) => e.target === backdrop && close());
    $("[data-x]", backdrop).onclick = () => close();
    $("#modal-root").append(backdrop);
    render($(".modal-body", backdrop), close);
    ($("[autofocus]", backdrop) || $("input, select", backdrop))?.focus();
  });
}

export function confirmDialog({ title, message, confirm = "Confirm", danger = false }) {
  return openModal(title, (body, close) => {
    body.innerHTML = `
      <p>${message}</p>
      <div class="modal-actions">
        <button class="btn" data-no>Back</button>
        <button class="btn ${danger ? "btn-danger" : "btn-primary"}" data-yes autofocus>${esc(confirm)}</button>
      </div>`;
    $("[data-no]", body).onclick = () => close(false);
    $("[data-yes]", body).onclick = () => close(true);
  });
}

export async function busy(button, action) {
  if (button) { button.disabled = true; button.classList.add("is-busy"); }
  try {
    return await action();
  } finally {
    if (button) { button.disabled = false; button.classList.remove("is-busy"); }
  }
}

// Empty inputs become null so the API can tell "not set" from "".
export function formData(form) {
  const out = {};
  for (const [key, value] of new FormData(form)) {
    out[key] = typeof value === "string" && !value.trim() ? null : value;
  }
  return out;
}

const ICONS = {
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  left: '<path d="m15 18-6-6 6-6"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
};

export function icon(name, size = 16) {
  return `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
}

export const empty = (text) => `<p class="empty">${text}</p>`;
export const loading = () => `<p class="loading">Loading…</p>`;
