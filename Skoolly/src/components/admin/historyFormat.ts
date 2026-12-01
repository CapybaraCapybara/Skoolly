import { DATE_TIME, formatBackendTime } from "@/lib/format";

// Column names in school_data.schools and keys of a version's school snapshot; one not listed shows as the key
export const FIELD_LABELS: Record<string, string> = {
  name_th: "ชื่อภาษาไทย",
  name_en: "ชื่อภาษาอังกฤษ",
  status: "สถานะ",
  current_published_version_id: "ฉบับข้อมูลที่เผยแพร่",
  official_website_url: "เว็บไซต์",
  website_source: "ที่มาของเว็บไซต์",
  website_confirmed_at: "ยืนยันเว็บไซต์เมื่อ",
  opec_profile_url: "หน้าโปรไฟล์ สช.",
  official_phone: "เบอร์โทร",
  official_mobile: "มือถือ",
  social_links: "โซเชียล",
  province: "จังหวัด",
  district: "อำเภอ/เขต",
  subdistrict: "ตำบล/แขวง",
  address: "ที่อยู่",
  geom: "พิกัด",
  latitude: "ละติจูด",
  longitude: "ลองจิจูด",
  gps_precision: "ความแม่นยำของพิกัด",
  gps_source: "ที่มาของพิกัด",
  logo_url: "โลโก้",
  level_range: "ช่วงชั้น",
  levels_offered: "ระดับชั้น",
  curriculums: "หลักสูตร",
  curriculums_confirmed_at: "แอดมินยืนยันหลักสูตรเมื่อ",
  curriculums_confirmed_by: "ยืนยันหลักสูตรโดย",
  student_count: "จำนวนนักเรียน",
  teacher_count: "จำนวนครู",
  pub_tuition_min_thb: "ค่าเทอมต่ำสุด",
  pub_tuition_max_thb: "ค่าเทอมสูงสุด",
  pub_has_safeguarding_policy: "นโยบายคุ้มครองเด็ก",
  pub_data_updated_at: "วันที่ของข้อมูลค่าเทอม",
  licensee_name: "ผู้รับใบอนุญาต",
  director_name: "ผู้อำนวยการ",
  manager_name: "ผู้จัดการ",
  is_isat_member: "สมาชิก ISAT",
  isat_school_name: "ชื่อใน ISAT",
  accreditations: "การรับรอง",
  is_boarding: "มีหอพัก",
  year_established: "ปีที่ก่อตั้ง",
  opec_missing_since: "ไม่อยู่ในรายชื่อ สช. ตั้งแต่",
  archived_at: "ซ่อนจากหน้าเว็บเมื่อ",
  archived_reason: "เหตุผลที่ปิด",
};

export function when(iso?: string | null): string {
  return formatBackendTime(iso, DATE_TIME) ?? "—";
}

export function show(key: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  // the API turns a version id into its number; one it could not find stays an id
  if (key === "current_published_version_id") return typeof value === "number" ? `ฉบับ ${value}` : "ไม่ทราบเลขฉบับ";
  if (Array.isArray(value)) return value.length ? value.join(", ") : "—";
  if (typeof value === "boolean") return value ? "ใช่" : "ไม่ใช่";
  // toLocaleString keeps only 3 decimals, which would cut a coordinate
  if (typeof value === "number") return Number.isInteger(value) ? value.toLocaleString("th-TH") : String(value);
  if (typeof value === "object") return JSON.stringify(value);
  if (key.endsWith("_at") && typeof value === "string") return when(value);
  return String(value);
}
