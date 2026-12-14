/**
 * What a member can do from a task's details: open the place in Google Maps
 * and call the customer. Both work only from the values saved on the task.
 */

export interface TicketPlace {
  area?: string | null;
  street?: string | null;
  building?: string | null;
  floor?: string | null;
  apartment?: string | null;
}

const clean = (v?: string | null) => (typeof v === "string" ? v.trim() : "");

/** True when the task has any saved place information at all. */
export function hasPlace(t: TicketPlace): boolean {
  return Boolean(clean(t.area) || clean(t.street) || clean(t.building));
}

/**
 * Google Maps search for the saved place, or null when there is not enough
 * to find it: the area and at least the street or the building are needed.
 * Every part is URL-encoded; the country is always added.
 */
export function mapsUrl(t: TicketPlace): string | null {
  const area = clean(t.area);
  const street = clean(t.street);
  const building = clean(t.building);
  if (!area || !(street || building)) return null;
  const floor = clean(t.floor);
  const apartment = clean(t.apartment);
  const parts = [
    area,
    street,
    building,
    floor && `Floor ${floor}`,
    apartment && `Apartment ${apartment}`,
    "Kuwait",
  ].filter(Boolean);
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(parts.join(", "))}`;
}

/** Digits, spaces and + - ( ) only, 5 to 15 digits (the server applies the same rule). */
export function isDialablePhone(value?: string | null): boolean {
  const v = clean(value);
  if (!v || !/^\+?[0-9][0-9\s\-()]*$/.test(v)) return false;
  const digits = v.replace(/\D/g, "").length;
  return digits >= 5 && digits <= 15;
}

/** The tel: link for a saved number (digits and a leading plus only), or null. */
export function telHref(value?: string | null): string | null {
  if (!isDialablePhone(value)) return null;
  const v = clean(value);
  return `tel:${v.startsWith("+") ? "+" : ""}${v.replace(/\D/g, "")}`;
}
