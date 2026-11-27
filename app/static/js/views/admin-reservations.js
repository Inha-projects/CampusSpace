import { api } from "../api.js";
import { load, invalidate } from "../store.js";
import { $, esc, today, fmtDate, fmtDateTime, plural, empty, toastError } from "../ui.js";
import { cancelDialog, participantsDialog, restoreReservation } from "./actions.js";

const filters = { q: "", status: "active", period: "upcoming" };
const PAGE_SIZE = 50;

export async function renderAdminReservations(view, ctx) {
  const [all, reasons, rooms] = await Promise.all([api.get("/reservations"), load("reasons"), load("rooms")]);
  const reasonById = new Map(reasons.map((r) => [r.reason_id, r.label]));
  const buildingOf = new Map(rooms.map((r) => [r.room_id, r.building]));
  let shown = PAGE_SIZE;

  view.innerHTML = `
    <div class="toolbar">
      <input class="search" id="q" type="search" placeholder="Search room or user" value="${esc(filters.q)}">
      <select id="period" aria-label="Period">
        <option value="upcoming">From today</option>
        <option value="past">Before today</option>
        <option value="all">All dates</option>
      </select>
      <select id="status" aria-label="Status">
        <option value="active">Active</option>
        <option value="cancelled">Cancelled</option>
        <option value="all">Active and cancelled</option>
      </select>
    </div>
    <section class="panel" id="table"></section>`;

  $("#period").value = filters.period;
  $("#status").value = filters.status;
  const update = (key) => (e) => { filters[key] = e.target.value; shown = PAGE_SIZE; draw(); };
  $("#q").oninput = update("q");
  $("#period").onchange = update("period");
  $("#status").onchange = update("status");

  function matches(r) {
    const t = today();
    if (filters.period === "upcoming" && r.reservation_date < t) return false;
    if (filters.period === "past" && r.reservation_date >= t) return false;
    if (filters.status === "active" && r.cancelled_at) return false;
    if (filters.status === "cancelled" && !r.cancelled_at) return false;
    const q = filters.q.trim().toLowerCase();
    return !q || [r.room_name, r.user_id, r.full_name, buildingOf.get(r.room_id)]
      .some((v) => v?.toLowerCase().includes(q));
  }

  function status(r) {
    if (!r.cancelled_at) return `<span class="status ok">Active</span>`;
    const by = r.cancelled_by && r.cancelled_by !== r.user_id ? ` by ${esc(r.cancelled_by)}` : "";
    return `<span class="status off">Cancelled</span>
            <span class="sub">${esc(reasonById.get(r.reason_id))}, ${fmtDateTime(r.cancelled_at)}${by}</span>`;
  }

  function actions(r) {
    const people = `<button class="link-btn" data-people="${r.reservation_id}">Participants</button>`;
    if (!r.cancelled_at) return people + `<button class="link-btn danger" data-cancel="${r.reservation_id}">Cancel</button>`;
    if (r.reservation_date >= today()) return people + `<button class="link-btn" data-restore="${r.reservation_id}">Restore</button>`;
    return people;
  }

  function draw() {
    const list = all.filter(matches);
    if (filters.period === "upcoming") {
      list.sort((a, b) => (a.reservation_date + a.start_time).localeCompare(b.reservation_date + b.start_time));
    }
    const box = $("#table");
    if (!list.length) {
      box.innerHTML = empty("No reservation matches.");
      return;
    }
    box.innerHTML = `
      <div class="table-scroll">
        <table class="table">
          <thead><tr><th>Date</th><th>Time</th><th>Room</th><th>Booked by</th><th>Status</th><th></th></tr></thead>
          <tbody>
            ${list.slice(0, shown).map((r) => `
              <tr class="${r.cancelled_at ? "row-off" : ""}">
                <td class="tnum">${fmtDate(r.reservation_date)}</td>
                <td class="tnum">${esc(r.start_time)}–${esc(r.end_time)}</td>
                <td><strong>${esc(r.room_name)}</strong><span class="sub">${esc(buildingOf.get(r.room_id))}</span></td>
                <td>${esc(r.full_name)}<span class="sub">${esc(r.user_id)}</span></td>
                <td>${status(r)}</td>
                <td class="actions"><span class="links">${actions(r)}</span></td>
              </tr>`).join("")}
          </tbody>
        </table>
      </div>
      <div class="table-foot">
        ${list.length > shown
          ? `Showing ${shown} of ${list.length}. <button class="link-btn" id="more">Show more</button>`
          : plural(list.length, "reservation")}
      </div>`;
    $("#more")?.addEventListener("click", () => { shown += PAGE_SIZE; draw(); });
  }

  $("#table").onclick = async (e) => {
    const btn = e.target.closest("[data-people], [data-cancel], [data-restore]");
    if (!btn) return;
    const { people, cancel, restore } = btn.dataset;
    const reservation = all.find((r) => r.reservation_id === Number(people ?? cancel ?? restore));

    let changed = false;
    if (people) {
      await participantsDialog(reservation, { canEdit: true });
    } else if (cancel) {
      changed = await cancelDialog(reservation);
    } else {
      try {
        await restoreReservation(reservation, btn);
        changed = true;
      } catch (err) {
        toastError(err);
      }
    }
    if (changed) {
      invalidate("myReservations");
      ctx.refreshQuota();
      renderAdminReservations(view, ctx);
    }
  };

  draw();
}
