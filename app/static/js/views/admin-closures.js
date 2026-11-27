import { api } from "../api.js";
import { load, invalidate } from "../store.js";
import { $, esc, today, fmtLongDate, confirmDialog, toast, busy, empty, toastError } from "../ui.js";
import { closeRoomDialog } from "./admin-rooms.js";

export async function renderAdminClosures(view, ctx) {
  const [closures, rooms] = await Promise.all([load("closures"), load("rooms")]);
  const t = today();
  const upcoming = closures.filter((c) => c.closure_date >= t).sort((a, b) => a.closure_date.localeCompare(b.closure_date));
  const past = closures.filter((c) => c.closure_date < t);

  view.innerHTML = `
    <div class="toolbar">
      <span class="muted">A closed room cannot be booked that day.</span>
      <span class="spacer"></span>
      <button class="btn btn-primary" id="new-closure">Close a room</button>
    </div>
    <section class="panel">
      <h2 class="panel-title">Upcoming</h2>
      ${table(upcoming, true)}
    </section>
    ${past.length ? `<section class="panel"><h2 class="panel-title">Past</h2>${table(past, false)}</section>` : ""}`;

  $("#new-closure").onclick = async () => {
    if (await closeRoomDialog(null, rooms.filter((r) => r.is_active))) {
      invalidate("closures", "myReservations");
      ctx.refreshQuota();
      renderAdminClosures(view, ctx);
    }
  };

  view.onclick = async (e) => {
    const btn = e.target.closest("[data-reopen]");
    if (!btn) return;
    const closure = closures.find((c) => c.closure_id === Number(btn.dataset.reopen));
    const ok = await confirmDialog({
      title: "Reopen room",
      message: `${esc(closure.room_name)} will be bookable again on ${fmtLongDate(closure.closure_date)}.
                Bookings cancelled by the closure stay cancelled, restore them from Reservations if needed.`,
      confirm: "Reopen",
    });
    if (!ok) return;
    try {
      await busy(btn, () => api.del(`/closures/${closure.closure_id}`));
      toast(`${closure.room_name} reopened.`);
      invalidate("closures");
      renderAdminClosures(view, ctx);
    } catch (err) {
      toastError(err);
    }
  };
}

function table(list, canReopen) {
  if (!list.length) return empty("None.");
  return `
    <div class="table-scroll">
      <table class="table">
        <thead><tr><th>Date</th><th>Room</th><th>Reason</th><th></th></tr></thead>
        <tbody>
          ${list.map((c) => `
            <tr>
              <td>${fmtLongDate(c.closure_date)}</td>
              <td><strong>${esc(c.room_name)}</strong><span class="sub">${esc(c.building_name)}</span></td>
              <td>${esc(c.reason || "–")}</td>
              <td class="actions">${canReopen ? `<button class="link-btn" data-reopen="${c.closure_id}">Reopen</button>` : ""}</td>
            </tr>`).join("")}
        </tbody>
      </table>
    </div>`;
}
