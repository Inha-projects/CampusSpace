import { api } from "../api.js";
import { load, invalidate, quota, currentUser } from "../store.js";
import {
  $, $$, esc, icon, today, addDays, fmtLongDate, fmtSlot, isPast, plural,
  openModal, toast, busy, empty, showError,
} from "../ui.js";

// Kept between visits so coming back to the page shows the same day and filters.
const filters = { date: addDays(today(), 1), building: "", type: "", minCapacity: "", onlyFree: false };

export async function renderFind(view, ctx) {
  const [rooms, slots, buildings, types] = await Promise.all([
    load("rooms"), load("slots"), load("buildings"), load("roomTypes"),
  ]);
  if (filters.date < today()) filters.date = today();

  const options = (list, selected, all) => `<option value="">${all}</option>`
    + list.map((v) => `<option ${v === selected ? "selected" : ""}>${esc(v)}</option>`).join("");

  view.innerHTML = `
    <div class="page-head"><h1>Find a room</h1></div>

    <div class="toolbar">
      <div class="date-nav">
        <button class="icon-btn" data-step="-1" aria-label="Previous day">${icon("left")}</button>
        <input type="date" id="f-date" value="${filters.date}" min="${today()}" aria-label="Date">
        <button class="icon-btn" data-step="1" aria-label="Next day">${icon("right")}</button>
        <button class="btn btn-sm" id="f-today">Today</button>
      </div>
      <span class="spacer"></span>
      <select id="f-building" aria-label="Building">${options(buildings.map((b) => b.name), filters.building, "All buildings")}</select>
      <select id="f-type" aria-label="Room type">${options(types.map((t) => t.label), filters.type, "All types")}</select>
      <select id="f-capacity" aria-label="Minimum capacity">
        <option value="">Any size</option>
        ${[2, 4, 6, 8, 10, 12].map((n) => `<option value="${n}" ${String(n) === filters.minCapacity ? "selected" : ""}>${n}+ seats</option>`).join("")}
      </select>
      <label class="check"><input type="checkbox" id="f-free" ${filters.onlyFree ? "checked" : ""}> Free only</label>
    </div>

    <section class="panel">
      <div class="grid-head">
        <div>
          <h2 id="grid-date"></h2>
          <p id="grid-summary"></p>
        </div>
        <div class="legend">
          <span><i class="swatch free"></i>Free</span>
          <span><i class="swatch taken"></i>Booked</span>
          <span><i class="swatch mine"></i>Yours</span>
          <span><i class="swatch closed"></i>Closed</span>
        </div>
      </div>
      <div id="grid"></div>
    </section>`;

  const setDate = (iso) => {
    filters.date = iso < today() ? today() : iso;
    $("#f-date").value = filters.date;
    draw();
  };
  $$("[data-step]", view).forEach((b) => { b.onclick = () => setDate(addDays(filters.date, Number(b.dataset.step))); });
  $("#f-today").onclick = () => setDate(today());
  $("#f-date").onchange = (e) => e.target.value && setDate(e.target.value);
  $("#f-building").onchange = (e) => { filters.building = e.target.value; draw(); };
  $("#f-type").onchange = (e) => { filters.type = e.target.value; draw(); };
  $("#f-capacity").onchange = (e) => { filters.minCapacity = e.target.value; draw(); };
  $("#f-free").onchange = (e) => { filters.onlyFree = e.target.checked; draw(); };

  let lastDraw = 0;

  async function draw() {
    const drawId = ++lastDraw;
    const grid = $("#grid");
    const date = filters.date;
    $("#grid-date").textContent = fmtLongDate(date);
    $("[data-step='-1']", view).disabled = date <= today();
    grid.classList.add("is-loading");

    const visible = rooms.filter((r) => r.is_active
      && (!filters.building || r.building === filters.building)
      && (!filters.type || r.room_type === filters.type)
      && (!filters.minCapacity || r.capacity >= Number(filters.minCapacity)));

    let availability, mine, closures;
    try {
      [availability, mine, closures] = await Promise.all([
        Promise.all(visible.map((r) => api.get(`/room/${r.room_id}/availability?date=${date}`))),
        load("myReservations"),
        load("closures"),
      ]);
    } catch (err) {
      grid.innerHTML = `<div class="alert alert-error">${esc(err.message)}</div>`;
      return;
    }
    if (drawId !== lastDraw) return; // the user changed the date meanwhile
    grid.classList.remove("is-loading");

    const closedRooms = new Map(closures.filter((c) => c.closure_date === date).map((c) => [c.room_id, c.reason]));
    const myBookings = new Map(mine
      .filter((r) => !r.cancelled_at && r.reservation_date === date)
      .map((r) => [`${r.room_id}:${r.slot_id}`, r]));
    const mySlots = new Set([...myBookings.values()].map((r) => r.slot_id));
    const isOpen = (s) => s.available && !isPast(date, s.start_time);

    let rows = visible.map((room, i) => ({ room, slots: availability[i], closed: closedRooms.has(room.room_id) }));
    if (filters.onlyFree) rows = rows.filter((row) => !row.closed && row.slots.some(isOpen));

    const freeHours = rows.reduce((n, row) => n + (row.closed ? 0 : row.slots.filter(isOpen).length), 0);
    $("#grid-summary").textContent = `${plural(rows.length, "room")}, ${plural(freeHours, "free hour")}`;

    if (!rows.length) {
      grid.innerHTML = empty("No room matches these filters.");
      return;
    }

    const cell = (room, s) => {
      const what = `${room.name}, ${fmtSlot(s)}`;
      if (myBookings.has(`${room.room_id}:${s.slot_id}`)) return `<td><span class="cell mine" title="Your booking: ${esc(what)}">you</span></td>`;
      if (isPast(date, s.start_time)) return `<td><span class="cell past"></span></td>`;
      if (!s.available) return `<td><span class="cell taken" title="Booked: ${esc(what)}"></span></td>`;
      const busyThen = mySlots.has(s.slot_id);
      return `<td><button class="cell free ${busyThen ? "conflict" : ""}" data-book="${room.room_id}:${s.slot_id}"
        title="${busyThen ? "You already have a room at this hour" : `Book ${esc(what)}`}" aria-label="Book ${esc(what)}"></button></td>`;
    };

    grid.innerHTML = `
      <div class="avail-scroll">
        <table class="avail">
          <thead>
            <tr><th class="room-col">Room</th>${slots.map((s) => `<th>${esc(s.start_time)}</th>`).join("")}</tr>
          </thead>
          <tbody>
            ${rows.map(({ room, slots: roomSlots, closed }) => `
              <tr>
                <th class="room-col" scope="row">
                  <button class="room-name" data-room="${room.room_id}">${esc(room.name)}</button>
                  <small>${esc(room.building)} · ${room.capacity} seats</small>
                </th>
                ${closed
                  ? `<td colspan="${slots.length}" class="closed-row"><span>Closed${closedRooms.get(room.room_id) ? `: ${esc(closedRooms.get(room.room_id))}` : ""}</span></td>`
                  : roomSlots.map((s) => cell(room, s)).join("")}
              </tr>`).join("")}
          </tbody>
        </table>
      </div>`;

    grid.onclick = async (e) => {
      const roomBtn = e.target.closest("[data-room]");
      if (roomBtn) return roomDialog(rooms.find((r) => r.room_id === Number(roomBtn.dataset.room)));

      const btn = e.target.closest("[data-book]");
      if (!btn) return;
      const [roomId, slotId] = btn.dataset.book.split(":").map(Number);
      const booked = await bookDialog(
        rooms.find((r) => r.room_id === roomId),
        slots.find((s) => s.slot_id === slotId),
        date,
        mySlots.has(slotId),
      );
      if (booked) {
        invalidate("myReservations");
        ctx.refreshQuota();
        draw();
      }
    };
  }

  draw();
}

async function equipment(roomId) {
  try {
    const list = await api.get(`/rooms/${roomId}/facilities`);
    if (!list.length) return "No equipment listed.";
    return list.map((f) => esc(f.label) + (f.quantity > 1 ? ` (${f.quantity})` : "")).join(", ");
  } catch {
    return "";
  }
}

function facts(room) {
  return `
    <dl class="facts">
      <div><dt>Building</dt><dd>${esc(room.building)}</dd></div>
      <div><dt>Floor</dt><dd>${room.floor ?? "–"}</dd></div>
      <div><dt>Type</dt><dd>${esc(room.room_type)}</dd></div>
      <div><dt>Seats</dt><dd>${room.capacity}</dd></div>
    </dl>
    <p class="equipment" id="equipment">&nbsp;</p>`;
}

function roomDialog(room) {
  return openModal(room.name, async (body) => {
    body.innerHTML = facts(room);
    $("#equipment", body).textContent = await equipment(room.room_id);
  });
}

function bookDialog(room, slot, date, busyThen) {
  return openModal("New booking", async (body, close) => {
    const participants = [];
    body.innerHTML = `
      <div class="booking-head">
        <strong>${esc(room.name)}</strong>
        <p>${fmtLongDate(date)}, ${fmtSlot(slot)}</p>
      </div>
      ${facts(room)}
      ${busyThen ? `<div class="alert alert-warn">You already have a room at this hour, so this booking will be refused.</div>` : ""}
      <div class="alert" id="quota-note" hidden></div>
      <form class="stack" id="book-form">
        <label class="field">
          <span>Participants <span class="muted">(optional)</span></span>
          <div class="chip-input" id="chips"><input id="p-input" placeholder="User ID, then Enter" autocomplete="off"></div>
          <span class="hint" id="p-hint"></span>
        </label>
        <div class="alert alert-error" id="book-error" hidden></div>
        <div class="modal-actions">
          <button type="button" class="btn" data-cancel>Cancel</button>
          <button type="submit" class="btn btn-primary" autofocus>Book</button>
        </div>
      </form>`;

    const input = $("#p-input", body);
    const chips = $("#chips", body);
    const hint = $("#p-hint", body);

    const drawChips = () => {
      $$(".chip", chips).forEach((c) => c.remove());
      for (const id of participants) {
        const chip = document.createElement("span");
        chip.className = "chip";
        chip.innerHTML = `${esc(id)}<button type="button" aria-label="Remove ${esc(id)}">${icon("x", 12)}</button>`;
        chip.querySelector("button").onclick = () => {
          participants.splice(participants.indexOf(id), 1);
          drawChips();
        };
        chips.insertBefore(chip, input);
      }
      const people = participants.length + 1;
      hint.textContent = people > room.capacity
        ? `${people} people for ${room.capacity} seats.`
        : `${room.capacity} seats, ${people} taken with you.`;
      hint.classList.toggle("warn", people > room.capacity);
    };

    const addTyped = () => {
      for (const id of input.value.split(/[\s,;]+/).filter(Boolean)) {
        if (id === currentUser().user_id) continue;
        if (!participants.includes(id)) participants.push(id);
      }
      input.value = "";
      drawChips();
    };

    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === ",") { e.preventDefault(); addTyped(); }
      if (e.key === "Backspace" && !input.value && participants.length) { participants.pop(); drawChips(); }
    });
    input.addEventListener("blur", addTyped);
    chips.onclick = () => input.focus();
    $("[data-cancel]", body).onclick = () => close(false);
    drawChips();

    $("#book-form", body).onsubmit = async (e) => {
      e.preventDefault();
      addTyped();
      const error = $("#book-error", body);
      showError(error, "");
      try {
        await busy(e.submitter, () => api.post("/reservations", {
          room_id: room.room_id, slot_id: slot.slot_id, reservation_date: date, participants,
        }));
        toast(`Booked ${room.name}, ${fmtSlot(slot)}.`);
        close(true);
      } catch (err) {
        // The API answers this when a participant ID does not exist.
        showError(error, err.message === "Invalid room, slot or participant"
          ? "One of the participant IDs does not exist." : err.message);
      }
    };

    $("#equipment", body).textContent = await equipment(room.room_id);
    const { active, limit } = await quota().catch(() => ({ limit: null }));
    if (limit !== null && active >= limit) {
      const note = $("#quota-note", body);
      note.className = "alert alert-warn";
      note.textContent = `You already have ${active} active bookings, the limit for your role. Cancel one first.`;
      note.hidden = false;
    }
  });
}
