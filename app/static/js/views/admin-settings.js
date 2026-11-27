import { api } from "../api.js";
import { load, invalidate } from "../store.js";
import { $, esc, openModal, toast, busy, formData, showError } from "../ui.js";

// One block per lookup table. `canAdd` / `canEdit` follow what the API allows.
const TABLES = [
  {
    title: "Buildings", store: "buildings", id: "building_id", path: "/buildings", canAdd: true, canEdit: true,
    fields: [["name", "Name", { required: true }], ["address", "Address"]],
    text: (b) => [b.name, b.address],
  },
  {
    title: "Room types", store: "roomTypes", id: "room_type_id", path: "/room-types", canAdd: true, canEdit: true,
    fields: [["label", "Label", { required: true }]],
    text: (t) => [t.label],
  },
  {
    title: "Equipment", store: "facilities", id: "facility_id", path: "/facilities", canAdd: true, canEdit: true,
    fields: [["label", "Label", { required: true }]],
    text: (f) => [f.label],
  },
  {
    title: "Departments", store: "departments", id: "department_id", path: "/departments", canAdd: true, canEdit: true,
    fields: [["name", "Name", { required: true }]],
    text: (d) => [d.name],
  },
  {
    title: "Time slots", store: "slots", id: "slot_id", path: "/slots", canAdd: true, canEdit: true,
    fields: [["start_time", "Start", { type: "time", required: true }], ["end_time", "End", { type: "time", required: true }]],
    text: (s) => [`${s.start_time} – ${s.end_time}`],
  },
  {
    title: "Booking limits", store: "roles", id: "role_id", path: "/roles", canEdit: true,
    fields: [["max_active_reservations", "Active bookings allowed (empty for no limit)", { type: "number", min: 1 }]],
    text: (r) => [r.label, r.max_active_reservations ?? "no limit"],
    payload: (d) => ({ max_active_reservations: d.max_active_reservations === null ? null : Number(d.max_active_reservations) }),
  },
  {
    title: "Cancellation reasons", store: "reasons", id: "reason_id", path: "/cancellation-reasons", canAdd: true,
    fields: [["label", "Label", { required: true }]],
    text: (r) => [r.label],
  },
];

export async function renderAdminSettings(view, ctx) {
  const data = await Promise.all(TABLES.map((t) => load(t.store)));

  view.innerHTML = `
    <div class="ref-grid">
      ${TABLES.map((table, i) => `
        <section class="panel">
          <div class="ref-head">
            <h2>${table.title}</h2>
            ${table.canAdd ? `<button class="link-btn" data-add="${i}">Add</button>` : ""}
          </div>
          <ul class="ref-list">
            ${data[i].map((item) => {
              const [main, sub] = table.text(item);
              return `
                <li>
                  <span class="ref-main">${esc(main)}</span>
                  ${sub != null ? `<span class="ref-sub">${esc(sub)}</span>` : ""}
                  ${table.canEdit ? `<button class="link-btn" data-edit="${i}:${item[table.id]}">Edit</button>` : ""}
                </li>`;
            }).join("")}
          </ul>
        </section>`).join("")}
    </div>`;

  view.onclick = async (e) => {
    const btn = e.target.closest("[data-add], [data-edit]");
    if (!btn) return;
    const [index, id] = (btn.dataset.add ?? btn.dataset.edit).split(":");
    const table = TABLES[index];
    const item = id ? data[index].find((x) => String(x[table.id]) === id) : null;

    if (await editDialog(table, item)) {
      // Names are joined into rooms, closures and reservations, so refresh those too.
      invalidate(table.store, "rooms", "closures", "myReservations");
      if (table.store === "roles") ctx.refreshQuota();
      renderAdminSettings(view, ctx);
    }
  };
}

function editDialog(table, item) {
  return openModal(item ? `Edit ${table.text(item)[0]}` : `New entry: ${table.title.toLowerCase()}`, (body, close) => {
    body.innerHTML = `
      <form class="stack" id="ref-form">
        ${table.fields.map(([name, label, opts = {}], i) => `
          <label class="field"><span>${label}</span>
            <input name="${name}" type="${opts.type || "text"}" ${opts.required ? "required" : ""} ${opts.min ? `min="${opts.min}"` : ""}
              value="${esc(item?.[name])}" ${i === 0 ? "autofocus" : ""}>
          </label>`).join("")}
        <div class="alert alert-error" id="ref-error" hidden></div>
        <div class="modal-actions">
          <button type="button" class="btn" data-cancel>Cancel</button>
          <button type="submit" class="btn btn-primary">${item ? "Save" : "Add"}</button>
        </div>
      </form>`;

    $("[data-cancel]", body).onclick = () => close(false);
    $("#ref-form", body).onsubmit = async (e) => {
      e.preventDefault();
      const d = formData(e.target);
      const payload = table.payload ? table.payload(d) : d;
      try {
        await busy(e.submitter, () => (item
          ? api.put(`${table.path}/${item[table.id]}`, payload)
          : api.post(table.path, payload)));
        toast("Saved.");
        close(true);
      } catch (err) {
        showError($("#ref-error", body), err.message);
      }
    };
  });
}
