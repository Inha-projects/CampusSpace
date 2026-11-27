import { load, invalidate } from "../store.js";
import { $, $$, esc, fmtLongDate, fmtDateTime, isPast, empty } from "../ui.js";
import { cancelDialog, participantsDialog } from "./actions.js";

let tab = "upcoming";

export async function renderBookings(view, ctx) {
  const [mine, rooms, reasons] = await Promise.all([load("myReservations"), load("rooms"), load("reasons")]);
  const roomById = new Map(rooms.map((r) => [r.room_id, r]));
  const reasonById = new Map(reasons.map((r) => [r.reason_id, r.label]));

  const byTime = (a, b) => (a.reservation_date + a.start_time).localeCompare(b.reservation_date + b.start_time);
  const over = (r) => isPast(r.reservation_date, r.end_time);
  const lists = {
    upcoming: mine.filter((r) => !r.cancelled_at && !over(r)).sort(byTime),
    past: mine.filter((r) => !r.cancelled_at && over(r)).sort(byTime).reverse(),
    cancelled: mine.filter((r) => r.cancelled_at).sort(byTime).reverse(),
  };

  view.innerHTML = `
    <div class="page-head">
      <h1>My bookings</h1>
      <a class="btn btn-primary" href="#/find">Book a room</a>
    </div>
    <div class="tabs" role="tablist">
      ${["upcoming", "past", "cancelled"].map((key) => `
        <button class="tab" role="tab" data-tab="${key}" aria-selected="${tab === key}">
          ${key[0].toUpperCase() + key.slice(1)}<span class="count">${lists[key].length}</span>
        </button>`).join("")}
    </div>
    <div id="list"></div>`;

  $$("[data-tab]", view).forEach((btn) => {
    btn.onclick = () => {
      tab = btn.dataset.tab;
      $$("[data-tab]", view).forEach((b) => b.setAttribute("aria-selected", b === btn));
      draw();
    };
  });

  function row(r) {
    const room = roomById.get(r.room_id);
    const where = room ? `${room.building}${room.floor != null ? `, floor ${room.floor}` : ""}` : "";
    const cancelled = r.cancelled_at
      ? `Cancelled ${fmtDateTime(r.cancelled_at)}${r.cancelled_by !== r.user_id ? ` by ${r.cancelled_by}` : ""} (${reasonById.get(r.reason_id)})`
      : "";
    return `
      <div class="row ${r.cancelled_at ? "is-cancelled" : ""}">
        <span class="row-time">${esc(r.start_time)}–${esc(r.end_time)}</span>
        <div class="row-main">
          <strong>${esc(r.room_name)}</strong>
          <p>${esc(cancelled || where)}</p>
        </div>
        <span class="links">
          <button class="link-btn" data-people="${r.reservation_id}">Participants</button>
          ${tab === "upcoming" ? `<button class="link-btn danger" data-cancel="${r.reservation_id}">Cancel</button>` : ""}
        </span>
      </div>`;
  }

  function draw() {
    const list = lists[tab];
    const box = $("#list");
    if (!list.length) {
      box.innerHTML = empty(tab === "upcoming"
        ? `Nothing booked yet. <a href="#/find">Find a free room</a>.`
        : `No ${tab} booking.`);
      return;
    }
    const days = new Map();
    for (const r of list) days.set(r.reservation_date, [...(days.get(r.reservation_date) || []), r]);
    box.innerHTML = [...days].map(([day, items]) => `
      <section class="day-group">
        <h2 class="day-label">${fmtLongDate(day)}</h2>
        <div class="rows">${items.map(row).join("")}</div>
      </section>`).join("");
  }

  $("#list").onclick = async (e) => {
    const btn = e.target.closest("[data-people], [data-cancel]");
    if (!btn) return;
    const id = Number(btn.dataset.people ?? btn.dataset.cancel);
    const reservation = mine.find((r) => r.reservation_id === id);

    if (btn.dataset.people) {
      await participantsDialog(reservation, { canEdit: tab === "upcoming" });
    } else if (await cancelDialog(reservation)) {
      invalidate("myReservations");
      ctx.refreshQuota();
      renderBookings(view, ctx);
    }
  };

  draw();
}
