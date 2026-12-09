/**
 * Reverse geocoding via OpenStreetMap Nominatim (free, no API key).
 *
 * Street-level composition: house number + road, neighbourhood/suburb,
 * postcode, city — falling back to Nominatim's display_name, and to null
 * when resolution fails entirely (the caller then keeps showing raw
 * coordinates; addresses are never invented).
 *
 * Results are cached in the local `geocode_cache` table (rounded to 5
 * decimals ≈ 1 m) so the same task location is only resolved once and we
 * stay well inside Nominatim's 1 req/s usage policy.
 */

const NOMINATIM_URL = "https://nominatim.openstreetmap.org/reverse";
const USER_AGENT = "BLKUsers-StaffTracking/1.0 (local development)";
import pool from "@/lib/db";

export interface StreetAddress {
  address: string;
}

interface NominatimAddress {
  house_number?: string;
  road?: string;
  neighbourhood?: string;
  suburb?: string;
  quarter?: string;
  postcode?: string;
  city?: string;
  town?: string;
  village?: string;
  state?: string;
  country?: string;
}

interface NominatimResponse {
  display_name?: string;
  address?: NominatimAddress;
}

function cacheKey(lat: number, lng: number): string {
  return `${lat.toFixed(5)},${lng.toFixed(5)}`;
}

/** Builds a street-level line from Nominatim address components. */
function composeStreetLevel(addr: NominatimAddress): string | null {
  const street = [addr.house_number, addr.road].filter(Boolean).join(" ");
  const area = addr.neighbourhood || addr.suburb || addr.quarter;
  const city = addr.city || addr.town || addr.village;
  const parts = [
    street || null,
    area || null,
    addr.postcode || null,
    city || null,
  ].filter(Boolean) as string[];
  // A bare city/country alone is not street-level — only return a
  // composed address when we at least know the street or area.
  if (parts.length === 0) return null;
  if (parts.length === 1 && parts[0] === city) return null;
  return parts.join(", ");
}

async function fetchFromNominatim(
  lat: number,
  lng: number,
): Promise<StreetAddress | null> {
  const url = `${NOMINATIM_URL}?format=jsonv2&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const res = await fetch(url, {
      headers: {
        "User-Agent": USER_AGENT,
        "Accept-Language": "en",
      },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as NominatimResponse;
    if (!data) return null;

    const composed = data.address ? composeStreetLevel(data.address) : null;
    const address = composed || data.display_name || null;
    return address ? { address } : null;
  } catch (e) {
    console.error("[geocode] Nominatim request failed:", e);
    return null;
  }
}

/**
 * Resolves coordinates into a street-level address (cached).
 * Returns null when geocoding fails — callers keep showing coordinates.
 */
export async function reverseGeocode(
  lat: number,
  lng: number,
): Promise<StreetAddress | null> {
  const key = cacheKey(lat, lng);

  // 1) Cache lookup.
  try {
    const cached = await pool.query(
      `SELECT address FROM geocode_cache WHERE cache_key = $1`,
      [key],
    );
    if (cached.rows.length > 0) {
      const address = cached.rows[0].address as string | null;
      return address ? { address } : null;
    }
  } catch (e) {
    console.error("[geocode] cache read failed:", e);
  }

  // 2) Resolve from Nominatim.
  const result = await fetchFromNominatim(lat, lng);
  const address = result?.address ?? null;

  // 3) Cache (also negative results, so failures are not retried hot).
  try {
    await pool.query(
      `INSERT INTO geocode_cache (cache_key, address) VALUES ($1, $2)
       ON CONFLICT (cache_key) DO NOTHING`,
      [key, address],
    );
  } catch (e) {
    console.error("[geocode] cache write failed:", e);
  }

  return address ? { address } : null;
}
