// Cached reference data shared by every view. Call `invalidate(key)` after a write.
import { api, session } from "./api.js";

const cache = new Map();

const loaders = {
  slots: () => api.get("/slots"),
  rooms: () => api.get("/rooms"),
  roles: () => api.get("/roles"),
  reasons: () => api.get("/cancellation-reasons"),
  buildings: () => api.get("/buildings"),
  roomTypes: () => api.get("/room-types"),
  facilities: () => api.get("/facilities"),
  departments: () => api.get("/departments"),
  closures: () => api.get("/closures"),
  myReservations: () => api.get("/reservations?mine=true"),
};

export function load(key) {
  if (!cache.has(key)) {
    const promise = loaders[key]().catch((err) => { cache.delete(key); throw err; });
    cache.set(key, promise);
  }
  return cache.get(key);
}

export function invalidate(...keys) {
  if (!keys.length) cache.clear();
  for (const key of keys) cache.delete(key);
}

export const currentUser = () => session.get();
export const isAdmin = () => session.get()?.role === "admin";

// Active reservations (not cancelled), and the role's limit (null = unlimited).
export async function quota() {
  const [mine, roles] = await Promise.all([load("myReservations"), load("roles")]);
  const role = roles.find((r) => r.label === currentUser()?.role);
  const active = mine.filter((r) => !r.cancelled_at).length;
  return { active, limit: role?.max_active_reservations ?? null };
}
