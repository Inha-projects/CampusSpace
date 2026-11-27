import { api, session, setUnauthorizedHandler } from "./api.js";
import { invalidate, isAdmin, quota } from "./store.js";
import { $, esc, toast, busy, loading, showError } from "./ui.js";
import { renderFind } from "./views/find.js";
import { renderBookings } from "./views/bookings.js";
import { renderUsage } from "./views/admin-usage.js";
import { renderAdminReservations } from "./views/admin-reservations.js";
import { renderAdminRooms } from "./views/admin-rooms.js";
import { renderAdminClosures } from "./views/admin-closures.js";
import { renderAdminUsers } from "./views/admin-users.js";
import { renderAdminSettings } from "./views/admin-settings.js";

const PAGES = {
  "/find": { title: "Find a room", render: renderFind },
  "/bookings": { title: "My bookings", render: renderBookings },
  "/admin/usage": { title: "Usage", render: renderUsage, admin: true },
  "/admin/reservations": { title: "Reservations", render: renderAdminReservations, admin: true },
  "/admin/rooms": { title: "Rooms", render: renderAdminRooms, admin: true },
  "/admin/closures": { title: "Closures", render: renderAdminClosures, admin: true },
  "/admin/users": { title: "Users", render: renderAdminUsers, admin: true },
  "/admin/settings": { title: "Reference data", render: renderAdminSettings, admin: true },
};
const ADMIN_PATHS = Object.keys(PAGES).filter((p) => PAGES[p].admin);

const DEMO_ACCOUNTS = [
  ["student01", "student, at the limit"],
  ["student02", "student"],
  ["prof01", "professor"],
  ["admin01", "administrator"],
];

setUnauthorizedHandler(() => {
  if (!session.get()) return;
  session.clear();
  invalidate();
  toast("Session expired, please sign in again.", "error");
  route();
});

window.addEventListener("hashchange", route);

function route() {
  const user = session.get();
  if (!user) return renderLogin();

  let path = location.hash.slice(1) || "/find";
  if (path === "/admin") path = "/admin/usage";
  let page = PAGES[path];
  if (!page || (page.admin && !isAdmin())) {
    path = "/find";
    page = PAGES[path];
    history.replaceState(null, "", "#/find");
  }

  renderShell(user, path);
  document.title = `${page.title} – CampusSpace`;

  const view = $("#view");
  view.onclick = null;
  view.innerHTML = loading();
  page.render(view, { refreshQuota }).catch((err) => {
    view.innerHTML = `<div class="alert alert-error">${esc(err.message)}</div>`;
  });
}

function renderShell(user, path) {
  if (!$("#topbar")) {
    $("#app").innerHTML = `
      <header class="topbar" id="topbar">
        <div class="topbar-inner">
          <a class="wordmark" href="#/find">CampusSpace</a>
          <nav class="nav" id="nav"></nav>
          <div class="account">
            <span class="quota" id="quota"></span>
            <span class="account-name">${esc(user.full_name)}<small>${esc(user.user_id)} · ${esc(user.role)}</small></span>
            <button class="link-btn" id="logout">Sign out</button>
          </div>
        </div>
      </header>
      <main class="main">
        <div id="admin-head" class="admin-head"></div>
        <div class="view" id="view"></div>
      </main>`;
    $("#logout").onclick = () => {
      session.clear();
      invalidate();
      history.replaceState(null, "", "#/find");
      route();
    };
    refreshQuota();
  }

  const inAdmin = path.startsWith("/admin");
  const link = (href, label, current) =>
    `<a href="#${href}" ${current ? 'aria-current="page"' : ""}>${label}</a>`;

  $("#nav").innerHTML =
    link("/find", "Find a room", path === "/find")
    + link("/bookings", "My bookings", path === "/bookings")
    + (isAdmin() ? link("/admin/usage", "Administration", inAdmin) : "");

  $("#admin-head").innerHTML = inAdmin ? `
    <h1>Administration</h1>
    <nav class="subnav">
      ${ADMIN_PATHS.map((p) => link(p, PAGES[p].title, p === path)).join("")}
    </nav>` : "";
}

async function refreshQuota() {
  const el = $("#quota");
  if (!el) return;
  try {
    const { active, limit } = await quota();
    el.classList.toggle("full", limit !== null && active >= limit);
    if (limit === null) {
      el.textContent = `${active} active bookings`;
    } else {
      const pips = Array.from({ length: limit }, (_, i) => `<i class="${i < active ? "on" : ""}"></i>`).join("");
      el.innerHTML = `<span class="pips" aria-hidden="true">${pips}</span>${active} of ${limit} bookings`;
    }
  } catch {
    el.textContent = "";
  }
}

// Decorative availability board shown next to the login form.
function boardPreview() {
  const rows = {
    "LIB-101": "fftfffmffftf",
    "LIB-102": "ftttffffffff",
    "SCI-101": "fffftffttfff",
    "SCI-202": "tffffffffmff",
    "ENG-102": "ffftttffffft",
    "ENG-301": "fmffffftffff",
  };
  const hours = Array.from({ length: 12 }, (_, i) => `<span>${String(8 + i).padStart(2, "0")}</span>`).join("");
  return `
    <div class="board">
      <div class="board-head"><strong>Thursday</strong><span>12 rooms · 08:00 – 20:00</span></div>
      <div class="board-hours">${hours}</div>
      ${Object.entries(rows).map(([room, cells]) => `
        <div class="board-row"><b>${room}</b>${[...cells].map((c) => `<i class="${c}"></i>`).join("")}</div>`).join("")}
    </div>`;
}

function renderLogin() {
  document.title = "Sign in – CampusSpace";
  $("#app").innerHTML = `
    <div class="login">
      <section class="login-side">
        <span class="wordmark">CampusSpace</span>
        <h1>Sign in</h1>
        <p class="login-sub">Book a study room on campus.</p>
        <form class="login-form" id="login-form" novalidate>
          <div class="alert alert-error" id="login-error" hidden></div>
          <label class="field">
            <span>Student or staff ID</span>
            <input name="user_id" autocomplete="username" autofocus>
          </label>
          <label class="field">
            <span>Password</span>
            <input name="password" type="password" autocomplete="current-password">
          </label>
          <button class="btn btn-primary btn-block" type="submit">Sign in</button>
        </form>
        <div class="demo">
          <p>Demo accounts (password <code>demo1234</code>)</p>
          <div class="demo-list">
            ${DEMO_ACCOUNTS.map(([id, label]) => `
              <button type="button" data-user="${id}"><strong>${id}</strong><span>${label}</span></button>`).join("")}
          </div>
        </div>
        <p class="login-foot">Team STG · Database project</p>
      </section>
      <section class="login-art" aria-hidden="true">${boardPreview()}</section>
    </div>`;

  const form = $("#login-form");
  const error = $("#login-error");

  $(".demo").onclick = (e) => {
    const btn = e.target.closest("[data-user]");
    if (!btn) return;
    form.user_id.value = btn.dataset.user;
    form.password.value = "demo1234";
    form.requestSubmit();
  };

  form.onsubmit = async (e) => {
    e.preventDefault();
    const user_id = form.user_id.value.trim();
    const password = form.password.value;
    if (!user_id || !password) return showError(error, "Enter your ID and password.");
    try {
      const data = await busy(form.querySelector("button"), () => api.post("/login", { user_id, password }));
      session.set(data);
      invalidate();
      route();
    } catch (err) {
      showError(error, err.message);
    }
  };
}

route();
