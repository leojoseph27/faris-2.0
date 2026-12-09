import { NextResponse } from "next/server";
import { reverseGeocode } from "@/lib/geocode";
import { resolveCaller } from "@/lib/staffAuth";

/**
 * GET /api/geocode?lat=..&lng=..
 * Resolves coordinates into a street-level address via Nominatim
 * (cached). Returns { address: null } when resolution fails — callers
 * keep displaying the raw coordinates.
 */
export async function GET(request: Request) {
  // Signed-in staff or a valid Admin session (Part 16) — anonymous
  // callers never reach the geocoder.
  const caller = await resolveCaller();
  if (!caller.ok) return caller.response;
  const params = new URL(request.url).searchParams;
  const lat = Number(params.get("lat"));
  const lng = Number(params.get("lng"));
  if (Number.isNaN(lat) || Number.isNaN(lng)) {
    return NextResponse.json({ error: "lat and lng are required." }, { status: 400 });
  }
  const result = await reverseGeocode(lat, lng);
  return NextResponse.json({ address: result?.address ?? null });
}
