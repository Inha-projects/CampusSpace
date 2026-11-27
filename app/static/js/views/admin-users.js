import { api } from "../api.js";
import { load, currentUser } from "../store.js";
import { $, esc, openModal, toast, busy, formData, empty, toastError, showError } from "../ui.js";

const filters = { q: "", role: "" };

export async function renderAdminUsers(view) {
  const [users, roles, departments, reservations] = await Promise.all([
    api.get("/users"), load("roles"), load("departments"), api.get("/reservations"),
  ]);
  const activeBookings = new Map();
  for (const r of reservations) {
    if (!r.cancelled_at) activeBookings.set(r.user_id, (activeBookings.get(r.user_id) || 0) + 1);
  }
  const limitByRole = new Map(roles.map((r) => [r.label, r.max_active_reservations]));

  view.innerHTML = `
    <div class="toolbar">
      <input class="search" id="q" type="search" placeholder="Search ID, name or email" value="${esc(filters.q)}">
      <select id="role" aria-label="Role">
        <option value="">All roles</option>
        ${roles.map((r) => `<option ${r.label === filters.role ? "selected" : ""}>${esc(r.label)}</option>`).join("")}
      </select>
      <span class="spacer"></span>
      <button class="btn btn-primary" id="new-user">New user</button>
    </div>
    <section class="panel" id="table"></section>`;

  $("#q").oninput = (e) => { filters.q = e.target.value; draw(); };
  $("#role").onchange = (e) => { filters.role = e.target.value; draw(); };
  $("#new-user").onclick = async () => {
    if (await userForm(null, roles, departments)) renderAdminUsers(view);
  };

  function draw() {
    const q = filters.q.trim().toLowerCase();
    const list = users.filter((u) => (!filters.role || u.role === filters.role)
      && (!q || [u.user_id, u.full_name, u.email].some((v) => v.toLowerCase().includes(q))));
    const box = $("#table");
    if (!list.length) {
      box.innerHTML = empty("No user matches.");
      return;
    }
    box.innerHTML = `
      <div class="table-scroll">
        <table class="table">
          <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Department</th><th class="num">Bookings</th><th>Status</th><th></th></tr></thead>
          <tbody>
            ${list.map((u) => {
              const count = activeBookings.get(u.user_id) || 0;
              const limit = limitByRole.get(u.role);
              return `
                <tr class="${u.is_active ? "" : "row-off"}">
                  <td>${esc(u.full_name)}<span class="sub">${esc(u.user_id)}</span></td>
                  <td>${esc(u.email)}</td>
                  <td class="role">${esc(u.role)}</td>
                  <td>${esc(u.department || "–")}</td>
                  <td class="num ${limit != null && count >= limit ? "over" : ""}">${count}${limit != null ? ` / ${limit}` : ""}</td>
                  <td>${u.is_active ? `<span class="status ok">Active</span>` : `<span class="status off">Inactive</span>`}</td>
                  <td class="actions"><span class="links">
                    <button class="link-btn" data-edit="${esc(u.user_id)}">Edit</button>
                    ${u.user_id === currentUser().user_id ? "" : `
                      <button class="link-btn ${u.is_active ? "danger" : ""}" data-toggle="${esc(u.user_id)}">${u.is_active ? "Deactivate" : "Activate"}</button>`}
                  </span></td>
                </tr>`;
            }).join("")}
          </tbody>
        </table>
      </div>`;
  }

  $("#table").onclick = async (e) => {
    const btn = e.target.closest("[data-edit], [data-toggle]");
    if (!btn) return;
    const user = users.find((u) => u.user_id === (btn.dataset.edit ?? btn.dataset.toggle));

    if (btn.dataset.edit) {
      if (await userForm(user, roles, departments)) renderAdminUsers(view);
      return;
    }
    try {
      await busy(btn, () => api.put(`/users/${encodeURIComponent(user.user_id)}`, { is_active: !user.is_active }));
      toast(`${user.full_name} ${user.is_active ? "deactivated" : "activated"}.`);
      renderAdminUsers(view);
    } catch (err) {
      toastError(err);
    }
  };

  draw();
}

function userForm(user, roles, departments) {
  return openModal(user ? `Edit ${user.full_name}` : "New user", (body, close) => {
    body.innerHTML = `
      <form class="stack" id="user-form" autocomplete="off">
        <div class="form-row">
          <label class="field"><span>ID</span>
            <input name="user_id" maxlength="20" required value="${esc(user?.user_id)}" ${user ? "disabled" : "autofocus"}>
          </label>
          <label class="field"><span>Full name</span>
            <input name="full_name" required value="${esc(user?.full_name)}" ${user ? "autofocus" : ""}>
          </label>
        </div>
        <label class="field"><span>Email</span><input name="email" type="email" required value="${esc(user?.email)}"></label>
        <div class="form-row">
          <label class="field"><span>Role</span>
            <select name="role_id">
              ${roles.map((r) => `<option value="${r.role_id}" ${r.role_id === user?.role_id ? "selected" : ""}>${esc(r.label)}</option>`).join("")}
            </select>
          </label>
          <label class="field"><span>Department</span>
            <select name="department_id">
              <option value="">None</option>
              ${departments.map((d) => `<option value="${d.department_id}" ${d.department_id === user?.department_id ? "selected" : ""}>${esc(d.name)}</option>`).join("")}
            </select>
          </label>
        </div>
        <label class="field">
          <span>${user ? "New password" : "Password"}</span>
          <input name="password" type="password" autocomplete="new-password" ${user ? "" : "required"}>
          ${user ? `<span class="hint">Leave empty to keep the current one.</span>` : ""}
        </label>
        <div class="alert alert-error" id="user-error" hidden></div>
        <div class="modal-actions">
          <button type="button" class="btn" data-cancel>Cancel</button>
          <button type="submit" class="btn btn-primary">${user ? "Save" : "Create"}</button>
        </div>
      </form>`;

    $("[data-cancel]", body).onclick = () => close(false);
    $("#user-form", body).onsubmit = async (e) => {
      e.preventDefault();
      const d = formData(e.target);
      const payload = {
        full_name: d.full_name,
        email: d.email,
        role_id: Number(d.role_id),
        department_id: d.department_id ? Number(d.department_id) : null,
      };
      if (d.password) payload.password = d.password;
      try {
        await busy(e.submitter, () => (user
          ? api.put(`/users/${encodeURIComponent(user.user_id)}`, payload)
          : api.post("/users", { ...payload, user_id: d.user_id })));
        toast(user ? "User saved." : "User created.");
        close(true);
      } catch (err) {
        showError($("#user-error", body), err.status === 409 ? "This ID or email is already taken." : err.message);
      }
    };
  });
}
