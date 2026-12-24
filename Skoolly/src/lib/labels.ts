/**
 * Thai display text for values that stay in English inside the data and filter logic.
 * Only what the user sees changes; comparisons keep using the original values.
 */
import type { School } from "@/types";

// Curriculum names (British, IB, ...) stay as they are; only generic words are translated
const CURRICULUM_TH: Record<string, string> = {
  International: "นานาชาติ",
  Bilingual: "สองภาษา",
  Thai: "ไทย",
  "Own Curriculum": "หลักสูตรเฉพาะ",
};

const LANGUAGE_TH: Record<string, string> = {
  English: "อังกฤษ",
  "English / Thai": "อังกฤษ / ไทย",
  French: "ฝรั่งเศส",
};

const BADGE_TH: Record<string, string> = {
  "ISAT Member": "สมาชิก ISAT",
  "Boarding School": "โรงเรียนประจำ",
};

/** parent_info read off the school's website. Each group is the part of the school page its fields belong to
 * (short facts join the basics card, discounts go with the fees); the title is that part's heading. */
export type ParentInfo = Record<string, string | string[] | null | undefined>;
export type ParentInfoGroup = "basics" | "learning" | "life" | "admission" | "fees";
export const PARENT_INFO_GROUPS: Record<ParentInfoGroup, { title: string; fields: [key: string, label: string][] }> = {
  basics: {
    title: "ข้อมูลพื้นฐาน",
    // short facts only: the sidebar column is narrow (school hours run to 100+ characters, so they sit with school life)
    fields: [["teaching_languages", "ภาษาที่ใช้สอน"], ["class_size", "ขนาดห้องเรียน"]],
  },
  learning: {
    title: "การเรียนการสอน",
    fields: [["languages_offered", "ภาษาที่เปิดสอน"], ["learning_support", "การช่วยเหลือด้านการเรียน"], ["academic_results", "ผลการเรียนและการศึกษาต่อ"]],
  },
  life: {
    title: "ชีวิตในโรงเรียน",
    fields: [["school_hours", "เวลาเรียน"], ["school_bus", "รถรับส่ง"], ["meals", "อาหาร"], ["after_school_activities", "กิจกรรมหลังเลิกเรียน"], ["student_nationalities", "สัญชาตินักเรียน"]],
  },
  admission: { title: "การรับสมัคร", fields: [["admission_requirements", "เกณฑ์รับเข้า"]] },
  fees: { title: "ส่วนลดและทุนการศึกษา", fields: [["discounts_scholarships", "ส่วนลดและทุนการศึกษา"]] },
};

/** One group's fields that say something, as display text */
export function parentInfoRows(info: ParentInfo | null | undefined, group: ParentInfoGroup) {
  const text = (v: ParentInfo[string]) => (Array.isArray(v) ? v.filter(Boolean).join(" · ") : (v ?? "").trim());
  return PARENT_INFO_GROUPS[group].fields.map(([key, label]) => ({ label, text: text(info?.[key]) })).filter((r) => r.text);
}

/** school_data.fee_frequency; "unknown" has no label */
export const FREQUENCY_LABELS: Record<string, string> = {
  once: "ครั้งเดียว",
  per_year: "ต่อปี",
  per_semester: "ต่อภาค",
  per_term: "ต่อเทอม",
  per_month: "ต่อเดือน",
  conditional: "ตามเงื่อนไข",
};

export const curriculumLabel = (value: string) => CURRICULUM_TH[value] ?? value;
export const languageLabel = (value: string) => LANGUAGE_TH[value] ?? value;
export const badgeLabel = (value: string) => BADGE_TH[value] ?? value;

/** Thai name first, English name as the second line when both exist */
export function schoolNames(school: Pick<School, "name" | "nameTh">): { primary: string; secondary: string | null } {
  const th = school.nameTh?.trim();
  if (th && th !== school.name) return { primary: th, secondary: school.name };
  return { primary: th || school.name, secondary: null };
}
