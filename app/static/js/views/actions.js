// Dialogs used both in "My bookings" and in the admin reservation list.
import { api } from "../api.js";
import { load, isAdmin, currentUser } from "../store.js";
import { $, esc, fmtLongDate, openModal, toast, busy, empty, loading, showError } from "../ui.js";

const describe = (r) => `<strong>${esc(r.room_name)}</strong>, ${fmtLongDate(r.reservation_date)}, ${esc(r.start_time)}–${esc(r.end_time)}`;

export function cancelDialog(reservation) {
  return openModal("Cancel booking", async (body, close) => {
    const admin = isAdmin();
    const own = reservation.user_id === currentUser().user_id;
    const reasons = admin ? (await load("reasons")).filter((r) => r.label !== "room closed") : [];

    body.innerHTML = `
      <p>${describe(reservation)}</p>
      <p class="muted small">The booking stays in the history and the slot becomes free again.</p>
      ${admin ? `
        <label class="field">
          <span>Reason</span>
          <select id="reason">
            ${reasons.map((r) => `<option ${r.label === (own ? "cancelled by user" : "cancelled by admin") ? "selected" : ""}>${esc(r.label)}</option>`).join("")}
          </select>
        </label>` : ""}
      <div class="alert alert-error" id="cancel-error" hidden></div>
      <div class="modal-actions">
        <button class="btn" data-no>Keep it</button>
        <button class="btn btn-danger" data-yes>Cancel booking</button>
      </div>`;

    $("[data-no]", body).onclick = () => close(false);
    $("[data-yes]", body).onclick = async (e) => {
      try {
        await busy(e.currentTarget, () => api.post(
          `/reservations/${reservation.reservation_id}/cancel`,
          admin ? { reason: $("#reason", body).value } : {},
        ));
        toast("Booking cancelled.");
        close(true);
      } catch (err) {
        showError($("#cancel-error", body), err.message);
      }
    };
  });
}

export async function restoreReservation(reservation, button) {
  await busy(button, () => api.post(`/reservations/${reservation.reservation_id}/restore`));
  toast("Booking restored.");
}

// Resolves true when the list changed.
export function participantsDialog(reservation, { canEdit }) {
  return openModal("Participants", (body, close) => {
    const me = currentUser().user_id;
    const editable = canEdit && !reservation.cancelled_at;
    let changed = false;

    body.innerHTML = `
      <p>${describe(reservation)}</p>
      <div id="people">${loading()}</div>
      ${editable ? `
        <form class="inline-form" id="add-person">
          <input name="user_id" placeholder="User ID" autocomplete="off">
          <button class="btn" type="submit">Add</button>
        </form>` : ""}
      <div class="alert alert-error" id="people-error" hidden></div>
      <div class="modal-actions"><button class="btn" data-done>Close</button></div>`;

    const error = $("#people-error", body);
    $("[data-done]", body).onclick = () => close(changed);

    async function draw() {
      const box = $("#people", body);
      try {
        const people = await api.get(`/reservations/${reservation.reservation_id}/participants`);
        box.innerHTML = people.length
          ? `<ul class="people">${people.map((p) => `
              <li>
                <span>${esc(p.full_name)}<small>${esc(p.user_id)}</small></span>
                ${editable || p.user_id === me
                  ? `<button class="link-btn danger" data-remove="${esc(p.user_id)}">${p.user_id === me ? "Leave" : "Remove"}</button>`
                  : ""}
              </li>`).join("")}</ul>`
          : empty("Nobody invited.");
      } catch (err) {
        box.innerHTML = `<div class="alert alert-error">${esc(err.message)}</div>`;
      }
    }

    body.addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-remove]");
      if (!btn) return;
      const userId = btn.dataset.remove;
      showError(error, "");
      try {
        await busy(btn, () => api.del(`/reservations/${reservation.reservation_id}/participants/${encodeURIComponent(userId)}`));
        changed = true;
        if (userId === me && reservation.user_id !== me) {
          toast("You left this booking.");
          close(true);
        } else {
          draw();
        }
      } catch (err) {
        showError(error, err.message);
      }
    });

    $("#add-person", body)?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const field = e.target.user_id;
      const user_id = field.value.trim();
      if (!user_id) return;
      showError(error, "");
      try {
        await busy(e.submitter, () => api.post(`/reservations/${reservation.reservation_id}/participants`, { user_id }));
        field.value = "";
        changed = true;
        draw();
      } catch (err) {
        showError(error, err.message);
      }
    });

    draw();
  });
}
