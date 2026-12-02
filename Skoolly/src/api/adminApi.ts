import type {
  OpecSchoolRecord,
  ScraperProgressState,
  WebsiteRegistryResponse,
  WebsiteHealthState,
  PendingVersionRecord,
  ScrapeLogRecord,
  CurriculumReviewResponse,
  SchoolVersion,
  VersionCompare, PublishedDetail } from "@/types/admin";
import { forgetPublishedFees } from "@/api/feesApi";

const API_BASE = ""; // Relative path to support Vite proxy and server middlewares

const BACKEND_DOWN = "เชื่อมต่อ backend (พอร์ต 8004) ไม่ได้ ตรวจสอบว่าเปิด start-dev.bat อยู่";

/** fetch, then the JSON body; on failure throws the server's `detail`, else `fallback` */
async function request<T>(
  path: string,
  fallback: string | ((status: number) => string),
  init?: RequestInit
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, init);
  } catch {
    // fetch itself rejected: nothing is listening at all.
    throw new Error(BACKEND_DOWN);
  }
  if (!res.ok) {
    // The dev proxy answers with a non-JSON 500 when the backend is down, so
    // read as text first — res.json() would throw and hide the real cause.
    const body = await res.text().catch(() => "");
    let parsed: { detail?: unknown } | null = null;
    try {
      parsed = JSON.parse(body);
    } catch {
      // not JSON — the proxy, not the API, produced this response
    }
    // FastAPI's 422 detail is a list, not a message
    const detail = typeof parsed?.detail === "string" ? parsed.detail : "";
    if (detail) throw new Error(detail);
    // 409: a pipeline job is running, or another admin saved this school after the page loaded it
    if (res.status === 409) throw new Error("มีงานอื่นกำลังทำงานอยู่");
    if (res.status >= 500 && !parsed) throw new Error(BACKEND_DOWN);
    throw new Error(typeof fallback === "function" ? fallback(res.status) : fallback);
  }
  return res.json();
}

export async function getScraperProgress(): Promise<ScraperProgressState | null> {
  // null while the backend service is not running
  return request<ScraperProgressState>(`/api/progress?t=${Date.now()}`, "", { cache: "no-store" }).catch(() => null);
}

export async function postAction(endpoint: string): Promise<{ status: string }> {
  return request(endpoint, (status) => `Action failed (HTTP ${status})`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
  });
}

// 409 as in request(), for the two calls that return null on other failures
async function throwIfBusy(res: Response): Promise<void> {
  if (res.status !== 409) return;
  const body = await res.json().catch(() => ({}));
  throw new Error(body.detail || "มีงานอื่นกำลังทำงานอยู่");
}

/** Returns the school's new published version id, or null when the save failed */
export async function updateSchoolWebsite(
  schoolCode: string,
  website: string,
  expectedVersionId?: string | null
): Promise<string | null> {
  const res = await fetch(`${API_BASE}/api/school/${schoolCode}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ website, website_source: "Manual Edit", expected_version_id: expectedVersionId }),
  });
  await throwIfBusy(res);
  return res.ok ? (await res.json()).version_id ?? null : null;
}

/** Every version of one school, highest number first, and the one published now */
export async function getSchoolVersions(
  schoolCode: string
): Promise<{ current_version_id: string | null; versions: SchoolVersion[] }> {
  return request(`/api/school/${schoolCode}/versions`, "อ่านประวัติเวอร์ชันไม่สำเร็จ", { cache: "no-store" });
}

/** A version next to the one published now: what restoring it would change */
export async function getPublishedDetail(schoolCode: string): Promise<PublishedDetail> {
  return request(`/api/school/${schoolCode}/published`, "อ่านข้อมูลที่เผยแพร่อยู่ไม่สำเร็จ", { cache: "no-store" });
}

export async function getVersionCompare(schoolCode: string, versionId: string): Promise<VersionCompare> {
  return request(`/api/school/${schoolCode}/versions/${versionId}/compare`, "อ่านข้อมูลฉบับนี้ไม่สำเร็จ", { cache: "no-store" });
}

/** Publishes a new version with the values of `versionId`; the history stays as it is */
export async function restoreSchoolVersion(
  schoolCode: string,
  versionId: string,
  expectedVersionId: string | null
): Promise<{ version_id: string; version_number: number; restored_from: number }> {
  try {
    return await request(`/api/school/${schoolCode}/versions/${versionId}/restore`, "ย้อนเวอร์ชันไม่สำเร็จ", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expected_version_id: expectedVersionId }),
    });
  } finally {
    forgetPublishedFees(); // new fees may be live: the calculator loads them again
  }
}

export async function resolveSchoolWebsite(schoolCode: string): Promise<OpecSchoolRecord | null> {
  const res = await fetch(`${API_BASE}/api/school/${schoolCode}/resolve`, {
    method: "POST",
  });
  await throwIfBusy(res);
  if (res.ok) {
    return await res.json();
  }
  return null;
}

export interface SchoolChange {
  changed_at: string;
  /** "school.create", "school.update" (no source given), or "school.<action>" from tag_versions() */
  action: string;
  actor_type: "admin" | "system" | "user";
  school_code: string;
  name_th: string;
  name_en: string | null;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}

/** One school's changes, or the latest changes across every school without a code (search: name or code) */
export async function getSchoolHistory(
  schoolCode?: string,
  search = "",
  dateFrom = "",
  dateTo = ""
): Promise<SchoolChange[]> {
  const qs = new URLSearchParams();
  if (search.trim()) qs.set("q", search.trim());
  if (dateFrom) qs.set("date_from", dateFrom);
  if (dateTo) qs.set("date_to", dateTo);
  const path = schoolCode
    ? `/api/school/${schoolCode}/history`
    : `/api/schools/history${qs.toString() ? `?${qs}` : ""}`;
  return (await request<{ history: SchoolChange[] }>(path, "อ่านประวัติการแก้ไขไม่สำเร็จ", { cache: "no-store" })).history;
}

export interface SupabaseStatusResponse {
  configured: boolean;
  connected: boolean;
  masked_url?: string;
  latency_ms?: number | null;
  has_schema?: boolean;
  school_count?: number;
  error?: string | null;
}

export async function getSupabaseStatus(): Promise<SupabaseStatusResponse> {
  return request<SupabaseStatusResponse>(`/api/supabase/status?t=${Date.now()}`, "", { cache: "no-store" }).catch(
    (err) => {
      console.debug("[adminApi] getSupabaseStatus failed:", err);
      return { configured: false, connected: false, error: "ไม่สามารถเชื่อมต่อ OPEC Service ได้" };
    }
  );
}

export async function initSupabaseSchema(): Promise<{ status: string; message: string }> {
  return request(`/api/supabase/init-schema`, "สร้าง Schema ไม่สำเร็จ", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
  });
}

export async function syncOpecToSupabase(options?: {
  fetchFresh?: boolean;
  publishInitial?: boolean;
}): Promise<{ status: string }> {
  return request(`/api/sync-to-supabase`, "เริ่มนำเข้าข้อมูลไม่สำเร็จ", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fetch_fresh: options?.fetchFresh ?? true,
      publish_initial: options?.publishInitial ?? true,
    }),
  });
}

export async function clearSupabaseData(): Promise<{ status: string; deleted_count: number; message: string }> {
  return request(`/api/supabase/clear-data`, "ล้างข้อมูล Supabase ไม่สำเร็จ", {
    method: "POST",
  });
}

export async function getWebsiteRegistry(): Promise<WebsiteRegistryResponse> {
  return request(`/api/websites/registry?t=${Date.now()}`, "ไม่สามารถดึงข้อมูลทะเบียนเว็บไซต์ทางการได้", { cache: "no-store" });
}

export async function verifySchoolWebsite(
  schoolCode: string,
  website: string,
  isVerified: boolean = true,
  expectedVersionId?: string | null
): Promise<{ status: string; website: string; website_source: string; version_id: string }> {
  return request(`/api/websites/verify`, "ไม่สามารถบันทึกการรับรองเว็บไซต์ได้", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      school_code: schoolCode,
      website,
      is_verified: isVerified,
      expected_version_id: expectedVersionId,
    }),
  });
}

export async function triggerWebsiteHealthCheck(): Promise<{ status: string }> {
  return request(`/api/websites/health-check`, "ไม่สามารถเริ่มตรวจเช็คสุขภาพเว็บไซต์ได้", {
    method: "POST",
  });
}

export async function getWebsiteHealthCheckStatus(): Promise<WebsiteHealthState> {
  return request(`/api/websites/health-check/status?t=${Date.now()}`, "ไม่สามารถดึงสถานะการตรวจสุขภาพเว็บไซต์ได้", {
    cache: "no-store",
  });
}

export async function getPendingVersions(): Promise<PendingVersionRecord[]> {
  return request(`/api/supabase/pending-versions?t=${Date.now()}`, "ไม่สามารถดึงรายการเวอร์ชันที่รอตรวจสอบได้", {
    cache: "no-store",
  });
}

/** Parts of a draft an admin can turn down while approving the rest (APPROVAL_PARTS in supabase_sync.py) */
export type ApprovalPart = "fees" | "safety" | "info";

export async function approveVersion(versionId: string, keepLive: ApprovalPart[] = []): Promise<{
  status: string;
  action: string;
  version_id: string;
  school_id: string;
  min_tuition?: number | null;
  max_tuition?: number | null;
  has_safeguarding?: boolean | null;
}> {
  try {
    return await request(`/api/supabase/versions/${versionId}/approve`, "ไม่สามารถอนุมัติเวอร์ชันได้", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keep_live: keepLive }),
    });
  } finally {
    forgetPublishedFees(); // new fees may be live: the calculator loads them again
  }
}

export async function rejectVersion(
  versionId: string,
  reason?: string
): Promise<{ status: string; action: string; version_id: string }> {
  return request(`/api/supabase/versions/${versionId}/reject`, "ไม่สามารถปฏิเสธเวอร์ชันได้", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reason: reason || "ไม่ผ่านเกณฑ์การตรวจสอบของแอดมิน" }),
  });
}

export async function scrapeSchoolTuition(
  schoolId: string,
  schoolName: string,
  website: string
): Promise<{ status: string; message: string }> {
  return request(`/api/supabase/scrape-school`, "เริ่ม Scrape ข้อมูลจากเว็บไม่สำเร็จ", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      school_id: schoolId,
      school_name: schoolName,
      website: website,
    }),
  });
}

export async function getScrapeLogs(limit: number = 100, offset: number = 0): Promise<ScrapeLogRecord[]> {
  return request(`/api/supabase/scrape-logs?limit=${limit}&offset=${offset}&t=${Date.now()}`, "โหลดประวัติการ Scrape ไม่สำเร็จ", {
    cache: "no-store",
  });
}

export async function triggerBatchScrape(maxSchools?: number): Promise<{ status: string }> {
  return request(`/api/scraper/batch-run`, "ไม่สามารถเริ่ม Batch Scrape ได้", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ max_schools: maxSchools || null }),
  });
}

export async function getCurriculumReview(): Promise<CurriculumReviewResponse> {
  return request(`/api/curriculums/review?t=${Date.now()}`, "ไม่สามารถดึงรายการหลักสูตรที่ต้องตรวจได้", { cache: "no-store" });
}

// The backend also stores who confirmed; it will come from the signed-in admin once the admin page has a login
export async function confirmSchoolCurriculums(
  schoolCode: string,
  curriculums: string[],
  expectedVersionId?: string | null
): Promise<{ status: string; curriculums: string[] }> {
  return request(`/api/school/${schoolCode}/curriculums`, "บันทึกหลักสูตรไม่สำเร็จ", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ curriculums, expected_version_id: expectedVersionId }),
  });
}

export async function clearSchoolCurriculums(
  schoolCode: string,
  expectedVersionId?: string | null
): Promise<{ status: string; curriculums: string[] }> {
  const query = expectedVersionId ? `?expected_version_id=${encodeURIComponent(expectedVersionId)}` : "";
  return request(`/api/school/${schoolCode}/curriculums${query}`, "ยกเลิกการยืนยันไม่สำเร็จ", { method: "DELETE" });
}

/** Compares the schools with OPEC's current list without importing anything (about 10 seconds) */
export async function checkOpecPresence(): Promise<{
  newly_missing: string[];
  listed_again: string[];
  missing_still_shown: number;
}> {
  return request(`/api/schools/check-opec`, "ตรวจกับรายชื่อ OPEC ไม่สำเร็จ", { method: "POST" });
}

async function postSchoolClosure(schoolCode: string, action: "close" | "reopen") {
  return request<{ school_code: string; status: "active" | "archived" }>(`/api/school/${schoolCode}/${action}`, "บันทึกไม่สำเร็จ", { method: "POST" });
}

export const closeSchool = (schoolCode: string) => postSchoolClosure(schoolCode, "close");
export const reopenSchool = (schoolCode: string) => postSchoolClosure(schoolCode, "reopen");
