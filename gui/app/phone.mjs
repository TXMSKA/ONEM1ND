import { createOperation, request } from "./api.mjs";
import { element } from "./components.mjs";

export const PHONE_NAV = ["hierarchy", "chats", "waiting"];

export function canPerform(capabilities, action) {
  return Array.isArray(capabilities) && capabilities.includes(action);
}

export function renderPhone(document, t, modes, current, onNavigate, iconFor) {
  const nav = element(document, "nav", { class: "phone-nav", "data-phone": "true" });
  for (const mode of modes) {
    const icon = iconFor?.(document, mode === "waiting" ? "waiting" : mode);
    nav.append(element(document, "button", {
      type: "button",
      "data-phone-mode": mode,
      "data-action": `phone-${mode}`,
      "aria-pressed": String(current === mode),
      onclick: () => onNavigate?.(mode),
    }, icon, t(mode)));
  }
  return nav;
}

export async function logout(api) {
  if (!api.token) return { status: 204, data: null, meta: null };
  const operation = createOperation({ method: "POST", path: "/auth/logout", body: {} });
  try {
    const result = await request(api, "POST", "/auth/logout", { operation });
    api.token = null;
    if (api.live) api.live.stopped = true;
    return result;
  } catch (error) {
    api.token = null;
    if (api.live) api.live.stopped = true;
    if (error.status === 401 || error.status === 204) return { status: 204, data: null, meta: null };
    throw error;
  }
}
