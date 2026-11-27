import { api } from "../api.js";
import { load } from "../store.js";
import { $, $$, esc, today, empty } from "../ui.js";

let period = "all";

export async function renderUsage(view) {
  const [all, rooms, users, slots, reasons, roles] = await Promise.all([
    api.get("/reservations"), load("rooms"), api.get("/users"), load("slots"), load("reasons"), load("roles"),
  ]);
  const userById = new Map(users.map((u) => [u.user_id, u]));
  const reasonById = new Map(reasons.map((r) => [r.reason_id, r.label]));
  const limitByRole = new Map(roles.map((r) => [r.label, r.max_active_reservations]));

  view.innerHTML = `
    <div class="toolbar">
      <div class="segmented" role="group" aria-label="Period">
        <button data-period="all">All dates</button>
        <button data-period="upcoming">From today</button>
        <button data-period="past">Before today</button>
      </div>
    </div>
    <div class="stack" id="usage"></div>`;

  $$("[data-period]", view).forEach((btn) => {
    btn.setAttribute("aria-pressed", btn.dataset.period === period);
    btn.onclick = () => {
      period = btn.dataset.period;
      $$("[data-period]", view).forEach((b) => b.setAttribute("aria-pressed", b === btn));
      draw();
    };
  });

  function draw() {
    const t = today();
    const inPeriod = all.filter((r) => period === "all"
      || (period === "upcoming" ? r.reservation_date >= t : r.reservation_date < t));
    const active = inPeriod.filter((r) => !r.cancelled_at);
    const cancelled = inPeriod.filter((r) => r.cancelled_at);
    const box = $("#usage");

    if (!inPeriod.length) {
      box.innerHTML = empty("No reservation in this period.");
      return;
    }

    const countBy = (list, key) => {
      const counts = new Map();
      for (const r of list) counts.set(key(r), (counts.get(key(r)) || 0) + 1);
      return counts;
    };
    const perRoom = countBy(active, (r) => r.room_id);
    const perUser = countBy(active, (r) => r.user_id);
    const perSlot = countBy(active, (r) => r.slot_id);
    const perReason = countBy(cancelled, (r) => reasonById.get(r.reason_id));

    const roomRows = rooms
      .filter((r) => r.is_active || perRoom.has(r.room_id))
      .map((r) => ({ label: r.name, note: r.building, value: perRoom.get(r.room_id) || 0 }))
      .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
    const unused = roomRows.filter((r) => !r.value).length;
    const share = Math.round((cancelled.length / inPeriod.length) * 100);

    box.innerHTML = `
      <dl class="summary">
        <div><dt>Active bookings</dt><dd>${active.length}</dd></div>
        <div><dt>Cancelled</dt><dd>${cancelled.length}<small>${share}% of all</small></dd></div>
        <div><dt>Busiest room</dt><dd>${roomRows[0]?.value ? `${esc(roomRows[0].label)}<small>${roomRows[0].value} bookings</small>` : "–"}</dd></div>
        <div><dt>Never booked</dt><dd>${unused}<small>of ${roomRows.length} rooms</small></dd></div>
      </dl>

      <div class="two-col">
        <section class="panel panel-pad">
          <h2 class="panel-title">Bookings per room</h2>
          ${bars(roomRows)}
        </section>

        <section class="panel">
          <h2 class="panel-title">Bookings per user</h2>
          ${userTable([...perUser].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])))}
        </section>

        <section class="panel panel-pad">
          <h2 class="panel-title">Bookings per hour</h2>
          ${hours(slots.map((s) => ({ label: s.start_time.slice(0, 2), value: perSlot.get(s.slot_id) || 0 })))}
        </section>

        <section class="panel panel-pad">
          <h2 class="panel-title">Cancellation reasons</h2>
          ${cancelled.length
            ? bars([...perReason].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value), "alt")
            : empty("No cancellation.")}
        </section>
      </div>`;
  }

  function userTable(rows) {
    if (!rows.length) return empty("No active booking.");
    return `
      <table class="table">
        <thead><tr><th>User</th><th>Role</th><th class="num">Active</th><th class="num">Limit</th></tr></thead>
        <tbody>
          ${rows.map(([id, count]) => {
            const user = userById.get(id);
            const limit = limitByRole.get(user?.role);
            return `
              <tr>
                <td>${esc(user?.full_name ?? id)} <span class="id">${esc(id)}</span></td>
                <td class="role">${esc(user?.role)}</td>
                <td class="num ${limit != null && count >= limit ? "over" : ""}">${count}</td>
                <td class="num muted">${limit ?? "none"}</td>
              </tr>`;
          }).join("")}
        </tbody>
      </table>`;
  }

  draw();
}

function bars(rows, style = "") {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return `<ul class="bars">${rows.map((r) => `
    <li>
      <span class="label">${esc(r.label)}${r.note ? `<small>${esc(r.note)}</small>` : ""}</span>
      <span class="bar-track"><span class="bar ${style}" style="width:${(r.value / max) * 100}%"></span></span>
      <span class="value">${r.value}</span>
    </li>`).join("")}</ul>`;
}

function hours(rows) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return `<div class="hours">${rows.map((r) => `
    <div class="hour" title="${r.label}:00 – ${r.value} bookings">
      <span>${r.value || ""}</span>
      <span style="height:${(r.value / max) * 100}%"></span>
      <span>${r.label}h</span>
    </div>`).join("")}</div>`;
}
