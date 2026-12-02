/**
 * Dev-only mock switch shared by the dashboard mock modules.
 *
 * Enabled only in a Vite dev build with `?mock=1` before or inside the hash:
 *   http://localhost:5173/?mock=1#/live
 *   http://localhost:5173/#/live?mock=1
 */
export function mockEnabled(): boolean {
  if (!import.meta.env.DEV) return false;
  try {
    if (new URLSearchParams(window.location.search).get("mock") === "1") return true;
    const hash = window.location.hash;
    const query = hash.includes("?") ? hash.slice(hash.indexOf("?") + 1) : "";
    return new URLSearchParams(query).get("mock") === "1";
  } catch {
    return false;
  }
}
