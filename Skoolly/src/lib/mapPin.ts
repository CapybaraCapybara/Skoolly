import type { Pin } from "@/components/schools/NearbySchools";

// The map's pin survives a refresh in this browser only; a bad or blocked entry just means no pin
const PIN_KEY = "skoolly.mapPin";
export function loadSavedPin(): Pin | null {
  try {
    const p = JSON.parse(localStorage.getItem(PIN_KEY) ?? "null");
    const ok = p && Number.isFinite(p.point?.lat) && Number.isFinite(p.point?.lng) && (p.source === "device" || p.source === "pin");
    return ok ? { point: { lat: p.point.lat, lng: p.point.lng }, source: p.source, accuracyM: p.accuracyM ?? null } : null;
  } catch {
    return null;
  }
}

export function savePin(pin: Pin | null) {
  try {
    if (pin) localStorage.setItem(PIN_KEY, JSON.stringify(pin));
    else localStorage.removeItem(PIN_KEY);
  } catch {
    // storage blocked (private window): the pin just won't come back after a refresh
  }
}
