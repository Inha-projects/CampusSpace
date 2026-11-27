import { api } from "../api.js";
import { load, invalidate } from "../store.js";
import { $, $$, esc, today, addDays, openModal, toast, busy, formData, empty, toastError, showError } from "../ui.js";

export async function renderAdminRooms(view, ctx) {
  const [rooms, buildings, types] = await Promise.all([load("rooms"), load("buildings"), load("roomTypes")]);
  const equipment = await Promise.all(rooms.map((r) => api.get(`/rooms/${r.room_id}/facilities`).catch(() => [])));
  const equipmentOf = new Map(rooms.map((r, i) => [r.room_id, equipment[i]]));
  const activeCount = rooms.filter((r) => r.is_active).length;

  view.innerHTML = `
    <div class="toolbar">
      <span class="muted">${activeCount} of ${rooms.length} rooms open for booking</span>
      <span class="spacer"></span>
      <button class="btn btn-primary" id="new-room">New room</button>
    </div>
    <section class="panel">
      ${rooms.length ? `
        <div class="table-scroll">
          <table class="table">
            <thead><tr><th>Room</th><th>Type</th><th class="num">Floor</th><th class="num">Seats</th><th>Equipment</th><th>Status</th><th></th></tr></thead>
            <tbody>
              ${rooms.map((r) => `
                <tr class="${r.is_active ? "" : "row-off"}">
                  <td><strong>${esc(r.name)}</strong><span class="sub">${esc(r.building)}</span></td>
                  <td>${esc(r.room_type)}</td>
                  <td class="num">${r.floor ?? "–"}</td>
                  <td class="num">${r.capacity}</td>
                  <td class="small">${equipmentOf.get(r.room_id).map((f) => esc(f.label) + (f.quantity > 1 ? ` (${f.quantity})` : "")).join(", ") || "–"}</td>
                  <td>${r.is_active ? `<span class="status ok">Active</span>` : `<span class="status off">Inactive</span>`}</td>
                  <td class="actions"><span class="links">
                    <button class="link-btn" data-edit="${r.room_id}">Edit</button>
                    <button class="link-btn" data-equipment="${r.room_id}">Equipment</button>
                    <button class="link-btn" data-close="${r.room_id}">Close a day</button>
                    <button class="link-btn ${r.is_active ? "danger" : ""}" data-toggle="${r.room_id}">${r.is_active ? "Deactivate" : "Activate"}</button>
                  </span></td>
                </tr>`).join("")}
            </tbody>
          </table>
        </div>` : empty("No room yet.")}
    </section>`;

  const reload = () => {
    invalidate("rooms");
    renderAdminRooms(view, ctx);
  };
  const room = (id) => rooms.find((r) => r.room_id === Number(id));

  $("#new-room").onclick = async () => {
    if (await roomForm(null, buildings, types)) reload();
  };

  view.onclick = async (e) => {
    const btn = e.target.closest("[data-edit], [data-equipment], [data-close], [data-toggle]");
    if (!btn) return;
    const { edit, equipment: equip, close, toggle } = btn.dataset;

    if (edit) {
      if (await roomForm(room(edit), buildings, types)) reload();
    } else if (equip) {
      if (await equipmentForm(room(equip), equipmentOf.get(Number(equip)))) reload();
    } else if (close) {
      if (await closeRoomDialog(room(close))) {
        invalidate("closures", "myReservations");
        ctx.refreshQuota();
      }
    } else if (toggle) {
      const r = room(toggle);
      try {
        await busy(btn, () => api.put(`/rooms/${r.room_id}`, { is_active: !r.is_active }));
        toast(`${r.name} ${r.is_active ? "deactivated" : "activated"}.`);
        reload();
      } catch (err) {
        toastError(err);
      }
    }
  };
}

function roomForm(room, buildings, types) {
  return openModal(room ? `Edit ${room.name}` : "New room", (body, close) => {
    const buildingId = buildings.find((b) => b.name === room?.building)?.building_id;
    const typeId = types.find((t) => t.label === room?.room_type)?.room_type_id;

    body.innerHTML = `
      <form class="stack" id="room-form">
        <div class="form-row">
          <label class="field"><span>Name</span><input name="name" required value="${esc(room?.name)}" autofocus></label>
          <label class="field"><span>Building</span>
            <select name="building_id">
              ${buildings.map((b) => `<option value="${b.building_id}" ${b.building_id === buildingId ? "selected" : ""}>${esc(b.name)}</option>`).join("")}
            </select>
          </label>
        </div>
        <div class="form-row">
          <label class="field"><span>Type</span>
            <select name="room_type_id">
              ${types.map((t) => `<option value="${t.room_type_id}" ${t.room_type_id === typeId ? "selected" : ""}>${esc(t.label)}</option>`).join("")}
            </select>
          </label>
          <label class="field"><span>Floor</span><input name="floor" type="number" value="${room?.floor ?? ""}"></label>
          <label class="field"><span>Seats</span><input name="capacity" type="number" min="1" required value="${room?.capacity ?? 4}"></label>
        </div>
        <div class="alert alert-error" id="room-error" hidden></div>
        <div class="modal-actions">
          <button type="button" class="btn" data-cancel>Cancel</button>
          <button type="submit" class="btn btn-primary">${room ? "Save" : "Create"}</button>
        </div>
      </form>`;

    $("[data-cancel]", body).onclick = () => close(false);
    $("#room-form", body).onsubmit = async (e) => {
      e.preventDefault();
      const d = formData(e.target);
      const payload = {
        name: d.name,
        building_id: Number(d.building_id),
        room_type_id: Number(d.room_type_id),
        floor: d.floor === null ? null : Number(d.floor),
        capacity: Number(d.capacity),
      };
      try {
        await busy(e.submitter, () => (room ? api.put(`/rooms/${room.room_id}`, payload) : api.post("/rooms", payload)));
        toast(room ? "Room saved." : "Room created.");
        close(true);
      } catch (err) {
        showError($("#room-error", body), err.message);
      }
    };
  });
}

function equipmentForm(room, current) {
  return openModal(`Equipment in ${room.name}`, async (body, close) => {
    const facilities = await load("facilities");
    const quantity = new Map(current.map((f) => [f.facility_id, f.quantity]));

    body.innerHTML = `
      <form class="stack" id="equipment-form">
        <ul class="check-list">
          ${facilities.map((f) => `
            <li>
              <label class="check"><input type="checkbox" name="facility" value="${f.facility_id}" ${quantity.has(f.facility_id) ? "checked" : ""}>${esc(f.label)}</label>
              <input class="qty" type="number" min="1" data-qty="${f.facility_id}" value="${quantity.get(f.facility_id) ?? 1}"
                aria-label="How many" ${quantity.has(f.facility_id) ? "" : "disabled"}>
            </li>`).join("")}
        </ul>
        <div class="alert alert-error" id="equipment-error" hidden></div>
        <div class="modal-actions">
          <button type="button" class="btn" data-cancel>Cancel</button>
          <button type="submit" class="btn btn-primary">Save</button>
        </div>
      </form>`;

    const form = $("#equipment-form", body);
    const qtyInput = (id) => $(`[data-qty="${id}"]`, form);
    form.onchange = (e) => {
      if (e.target.name === "facility") qtyInput(e.target.value).disabled = !e.target.checked;
    };
    $("[data-cancel]", body).onclick = () => close(false);
    form.onsubmit = async (e) => {
      e.preventDefault();
      const chosen = $$("[name=facility]:checked", form).map((box) => ({
        facility_id: Number(box.value),
        quantity: Number(qtyInput(box.value).value) || 1,
      }));
      try {
        await busy(e.submitter, () => api.put(`/rooms/${room.room_id}/facilities`, { facilities: chosen }));
        toast("Equipment saved.");
        close(true);
      } catch (err) {
        showError($("#equipment-error", body), err.message);
      }
    };
  });
}

// Without a room, the dialog lets the admin pick one from `rooms`.
export function closeRoomDialog(room, rooms = []) {
  return openModal(room ? `Close ${room.name}` : "Close a room", (body, close) => {
    body.innerHTML = `
      <p class="muted small">Active bookings of this room on that day will be cancelled (reason: room closed).</p>
      <form class="stack" id="close-form">
        ${room ? "" : `
          <label class="field"><span>Room</span>
            <select name="room_id">
              ${rooms.map((r) => `<option value="${r.room_id}">${esc(r.name)}, ${esc(r.building)}</option>`).join("")}
            </select>
          </label>`}
        <div class="form-row">
          <label class="field"><span>Date</span><input type="date" name="closure_date" required min="${today()}" value="${addDays(today(), 1)}"></label>
          <label class="field"><span>Reason</span><input name="reason" placeholder="Maintenance, exams…"></label>
        </div>
        <div class="alert alert-error" id="close-error" hidden></div>
        <div class="modal-actions">
          <button type="button" class="btn" data-cancel>Cancel</button>
          <button type="submit" class="btn btn-danger">Close room</button>
        </div>
      </form>`;

    $("[data-cancel]", body).onclick = () => close(false);
    $("#close-form", body).onsubmit = async (e) => {
      e.preventDefault();
      const d = formData(e.target);
      const roomId = room ? room.room_id : Number(d.room_id);
      try {
        await busy(e.submitter, () => api.post(`/rooms/${roomId}/closures`, { closure_date: d.closure_date, reason: d.reason }));
        toast("Room closed for that day.");
        close(true);
      } catch (err) {
        showError($("#close-error", body), err.status === 409 ? "The room is already closed that day." : err.message);
      }
    };
  });
}
