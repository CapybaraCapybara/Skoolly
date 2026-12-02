/**
 * api/feesApi.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Published tuition and extra fees for the Cost Calculator, read from each
 * school's current published version (school_data.version_fees /
 * version_extra_fees) via GET /api/public/fees.
 */

import type { ScrapedSchoolData } from "@/lib/calculatorUtils";

// Every school's fees is ~470 KB: kept in memory for 10 minutes so reopening the calculator doesn't download it again.
// Only this tab holds it; a reload or a new visit always fetches fresh data.
const FRESH_MS = 10 * 60 * 1000;
let cached: { at: number; data: Promise<ScrapedSchoolData[]> } | null = null;

/** Drops the copy in memory, after an admin publishes new fees from this tab */
export function forgetPublishedFees() {
  cached = null;
}

export function getPublishedFees(): Promise<ScrapedSchoolData[]> {
  if (cached && Date.now() - cached.at < FRESH_MS) return cached.data;
  const data = fetchPublishedFees();
  cached = { at: Date.now(), data };
  data.catch(() => {
    if (cached?.data === data) cached = null; // a failed load is not kept: the next open tries again
  });
  return data;
}

async function fetchPublishedFees(): Promise<ScrapedSchoolData[]> {
  const res = await fetch(`/api/public/fees?t=${Date.now()}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Fees request failed (HTTP ${res.status})`);
  const data: unknown = await res.json();
  if (!Array.isArray(data)) throw new Error("Unexpected response from /api/public/fees");
  return data as ScrapedSchoolData[];
}
