import type { ApprovalPart } from "@/api/adminApi";
import type { PendingVersionRecord, VersionExtraFeeItem, VersionFeeItem, VersionSafetyData } from "@/types/admin";
import { keyed } from "@/components/admin/VersionCompare";
import { baht } from "@/lib/format";
import { FREQUENCY_LABELS, PARENT_INFO_GROUPS, parentInfoRows, type ParentInfo, type ParentInfoGroup } from "@/lib/labels";

export const SAFETY_KEYS: (keyof VersionSafetyData)[] = [
  "security_guards",
  "cctv_monitoring",
  "nurse_medical_clinic",
  "child_safeguarding_policy",
  "air_quality_pm25_protocol",
  "visitor_access_control",
];

// null = the page didn't say, which is not the same as "no" (version_safety in schema.sql)
export const yesNo = (v: unknown) => (v === true ? "มี" : v === false ? "ไม่มี" : "ไม่ระบุ");

/** The parts an admin approves separately, as named on the review cards and in the review window */
export const PART_LABELS: Record<ApprovalPart, string> = {
  fees: "ค่าเทอมและค่าใช้จ่าย",
  safety: "ความปลอดภัย",
  info: "ข้อมูลทั่วไป",
};

/** "new" = adds or changes what the site shows; "loss" = the site would lose data; "none" = nothing changes */
export type ChangeKind = "new" | "loss" | "none";
export interface DraftChange {
  part: ApprovalPart;
  kind: ChangeKind;
  text: string;
}

/** "priceless": the item stays but the draft has no amount where the live one has one, so the site loses it */
export type RowChange = "new" | "gone" | "changed" | "priceless" | "same";

/** One extra fee in the live version and/or the draft, matched by name */
export interface ExtraRow {
  name: string;
  before?: VersionExtraFeeItem;
  after?: VersionExtraFeeItem;
  change: RowChange;
}

/** One grade's tuition in the live version and/or the draft */
export interface FeeRow {
  grade: string;
  before?: VersionFeeItem;
  after?: VersionFeeItem;
  change: RowChange;
}

/** The draft's tuition next to the live one: the draft's order, then the grades only the live version has.
 * The review card and the review window both read this, so they can't disagree on what changed. */
export function feeRows(v: PendingVersionRecord): FeeRow[] {
  const before = keyed(v.previous_fees ?? [], (f) => f.grade_label);
  const after = keyed(v.fees ?? [], (f) => f.grade_label);
  const change = (b: VersionFeeItem | undefined, a: VersionFeeItem): RowChange => {
    if (!b) return "new";
    // school cards and the cost calculator only use the yearly price, so losing it is a loss even with a per-term price left
    if (a.annual_thb == null && (b.annual_thb != null || (b.semester_thb != null && a.semester_thb == null))) return "priceless";
    return (a.annual_thb ?? null) === (b.annual_thb ?? null) && (a.semester_thb ?? null) === (b.semester_thb ?? null) ? "same" : "changed";
  };
  return [
    ...[...after].map(([k, a]) => ({ grade: a.grade_label, before: before.get(k), after: a, change: change(before.get(k), a) })),
    ...[...before].filter(([k]) => !after.has(k)).map(([, b]) => ({ grade: b.grade_label, before: b, change: "gone" as const })),
  ];
}

const key = (name: string) => name.trim().toLowerCase();
const extraValue = (e?: VersionExtraFeeItem) => (e ? `${e.amount_thb ?? ""}|${e.frequency}` : "");

/** How often an extra fee is paid, in Thai; the scraper writes "unknown" when the page doesn't say */
export const frequencyLabel = (f: string) => FREQUENCY_LABELS[f] ?? (f === "unknown" ? "ไม่ระบุรอบจ่าย" : f);

/** The draft's extra fees next to the live ones: the draft's order, then the ones only the live version has */
export function extraRows(v: PendingVersionRecord): ExtraRow[] {
  const after = v.extra_fees ?? [];
  // Names repeat (one row per grade), so each live row is used once: the row with the same price first, then by name
  const left = [...(v.previous_extra_fees ?? [])];
  const take = (match: (b: VersionExtraFeeItem) => boolean) => {
    const i = left.findIndex(match);
    return i < 0 ? undefined : left.splice(i, 1)[0];
  };
  const unchanged = after.map((e) => take((b) => key(b.name) === key(e.name) && extraValue(b) === extraValue(e)));
  const rows: ExtraRow[] = after.map((e, i) => {
    const b = unchanged[i] ?? take((x) => key(x.name) === key(e.name));
    const change: RowChange = !b
      ? "new"
      : extraValue(b) === extraValue(e)
        ? "same"
        : b.amount_thb != null && e.amount_thb == null
          ? "priceless"
          : "changed";
    return { name: e.name, before: b, after: e, change };
  });
  return [...rows, ...left.map((b) => ({ name: b.name, before: b, change: "gone" as const }))];
}

/** Facilities the draft adds, and the live ones it drops */
export function facilityDiff(v: PendingVersionRecord) {
  const before = new Set((v.previous_facilities ?? []).map(key));
  const after = v.scraped_facilities ?? [];
  const inDraft = new Set(after.map(key));
  return {
    added: after.filter((f) => !before.has(key(f))),
    kept: after.filter((f) => before.has(key(f))),
    removed: (v.previous_facilities ?? []).filter((f) => !inDraft.has(key(f))),
  };
}

/** What the draft says to parents (school hours, languages, admission...) next to the live version, by field label */
function parentInfoDiff(v: PendingVersionRecord) {
  const texts = (info?: ParentInfo | null) =>
    new Map((Object.keys(PARENT_INFO_GROUPS) as ParentInfoGroup[]).flatMap((g) => parentInfoRows(info, g).map((r) => [r.label, r.text] as const)));
  const before = texts(v.previous_parent_info);
  const after = texts(v.data_snapshot?.parent_info);
  return {
    added: [...after.keys()].filter((k) => !before.has(k)),
    changed: [...after].filter(([k, t]) => before.has(k) && before.get(k) !== t).map(([k]) => k),
    gone: [...before.keys()].filter((k) => !after.has(k)),
  };
}

type Piece = [ChangeKind, string];

function line(part: ApprovalPart, pieces: Piece[], nothing: string): DraftChange {
  const shown = pieces.filter(([, t]) => t);
  const kind: ChangeKind = shown.some(([k]) => k === "loss") ? "loss" : shown.some(([k]) => k === "new") ? "new" : "none";
  return { part, kind, text: shown.length ? shown.map(([, t]) => t).join(" · ") : nothing };
}

export interface Warning {
  part: ApprovalPart;
  text: string;
}

/**
 * What the admin should check before approving, from what the scraper already recorded, by the part it is about.
 * checks: may be wrong (fees from an older year, a big price jump). notes: changed on purpose, worth a glance.
 */
export function draftWarnings(v: PendingVersionRecord): { checks: Warning[]; notes: Warning[] } {
  const checks: Warning[] = [];
  const notes: Warning[] = [];
  const check = (part: ApprovalPart, text: string) => checks.push({ part, text });
  const note = (part: ApprovalPart, text: string) => notes.push({ part, text });
  // the scraper's note when the page names fees for a later year than the draft holds (NIS)
  const newer = v.confidence_reasoning?.match(/ค่าเทอมปี (\d{4}) ที่ใหม่กว่าปี (\S+)/);
  if (newer) check("fees", `ค่าเทอมอาจเป็นปีเก่า: ร่างนี้ปี ${newer[2]} แต่เว็บมีปี ${newer[1]}`);

  const rows = feeRows(v);
  const jumps = rows.filter(({ before: b, after: a }) =>
    b?.annual_thb && a?.annual_thb && Math.abs(a.annual_thb - b.annual_thb) / b.annual_thb > 0.3);
  if (jumps.length) {
    const j = jumps[0];
    check("fees", `ค่าเทอมเปลี่ยนเกิน 30%: ${j.grade} ${baht(j.before?.annual_thb ?? 0)} → ${baht(j.after?.annual_thb ?? 0)}${jumps.length > 1 ? ` และอีก ${jumps.length - 1} ชั้น` : ""}`);
  }

  const priceless = rows.filter((r) => r.change === "priceless");
  if (priceless.length) {
    check("fees", `ราคาต่อปีจะหาย: ${priceless[0].grade}${priceless.length > 1 ? ` และอีก ${priceless.length - 1} ชั้น` : ""}`);
  }

  // scraper_service.UNCHECKED_FEE_NOTE: the amount isn't in the page text, it was read off an image or attachment
  const fromImage = (v.fees ?? []).filter((f) => /not in the page text: read from an image/.test(f.notes ?? "")).length;
  if (fromImage) check("fees", `${fromImage} แถวอ่านจากรูปหรือไฟล์แนบ ระบบตรวจกับข้อความหน้าเว็บไม่ได้: เทียบกับต้นฉบับก่อน`);

  // supabase_sync.rows_outside_licence: kept, but outside the grades on the OPEC licence of a group campus
  const outside = v.data_snapshot?.tuition_rows_licence_check;
  if (Array.isArray(outside) && outside.length) {
    check("fees", `${outside.join(", ")}: อยู่นอกระดับชั้นในใบอนุญาต สช. อาจเป็นของวิทยาเขตอื่น หรือใบอนุญาตยังไม่อัปเดต ตรวจกับเว็บโรงเรียน`);
  }

  // supabase_sync.fetch_pending_versions: approving keeps OPEC's curriculum until one is picked in the review window
  const cc = v.curriculum_conflict;
  if (cc) {
    const names = (codes: string[]) => codes.map((c) => cc.labels[c] ?? c).join(", ");
    check("info", `หลักสูตรไม่ตรงกัน: OPEC บอก ${names(cc.opec)} แต่เว็บบอก ${names(cc.website)} เลือกได้ในหน้าเปิดดู`);
  }

  const cut = v.data_snapshot?.tuition_rows_above_licence;
  if (Array.isArray(cut) && cut.length) note("fees", `ตัดชั้นที่ใบอนุญาตไม่ได้เปิดสอน ${cut.length} แถว (น่าจะเป็นของวิทยาเขตอื่น)`);
  const feeNotes = (v.fees ?? []).map((f) => `${f.grade_label} ${f.notes ?? ""}`);
  if (feeNotes.some((n) => /paid upfront for the whole year/.test(n))) note("fees", "ใช้ยอดเต็มปี ไม่ใช่ราคาส่วนลดเมื่อจ่ายล่วงหน้า");
  if (feeNotes.some((n) => /no annual: the site gives a per-term fee/.test(n))) note("fees", "มีแค่ราคาต่อเทอม เว็บไม่ได้บอกว่าปีละกี่เทอม");
  if (feeNotes.some((n) => /starting price|ราคาเริ่มต้น/i.test(n))) note("fees", "เป็นราคาเริ่มต้นเท่านั้น");
  return { checks, notes };
}

/** The draft's confidence and what it is made of. Drafts scraped from 3 Dec 2569 carry the scraper's score: the
 * model's own, lowered by what the checks against the page threw away and capped where the scraper knows it is
 * unsure, with one reason per factor on the first line. Older drafts have only the model's word for it. */
export function draftConfidence(v: PendingVersionRecord): { pct: number; factors: string[]; measured: boolean } | null {
  if (v.confidence_score == null) return null;
  const first = (v.confidence_reasoning ?? "").split("\n")[0];
  const measured = first.startsWith("AI ประเมินเอง");
  return {
    pct: Math.round(v.confidence_score * 100),
    factors: measured ? first.split(" · ") : ["AI ประเมินเอง ยังไม่ได้ตรวจกับหน้าเว็บ (ร่างก่อน 3 ธ.ค. 2569)"],
    measured,
  };
}

/** Drafts worth opening before approving: a warning, tuition or a curriculum the site would lose, or a measured
 * confidence under 50%. A facility dropped or a draft with no fees at all is shown on the card but not singled
 * out. Older drafts' scores are the model's word only and were capped at 40% just for having no fees, so not used. */
export function needsLook(v: PendingVersionRecord): boolean {
  const hasFees = (v.fees ?? []).length > 0;
  const confidence = draftConfidence(v);
  return draftWarnings(v).checks.length > 0
    || (!hasFees && (v.previous_fees ?? []).length > 0)
    || (v.removed_curriculums?.length ?? 0) > 0
    || Boolean(confidence?.measured && confidence.pct < 50);
}

/** What the site would show differently if this draft were approved, one line per approval part */
export function draftChanges(v: PendingVersionRecord): { lines: DraftChange[]; anythingNew: boolean } {
  const fees = v.fees ?? [];
  const prev = v.previous_fees ?? [];

  const annual = fees.map((f) => f.annual_thb).filter((n): n is number => n != null && n > 0);
  const range = annual.length ? ` (${baht(Math.min(...annual))}–${baht(Math.max(...annual))} บาท/ปี)` : "";
  const count = (c: RowChange, rows: { change: RowChange }[] = ex) => rows.filter((r) => r.change === c).length;
  const ex = extraRows(v);
  let tuition: Piece[];
  if (!fees.length && !prev.length) tuition = [["none", "ไม่พบค่าเทอม"]];
  else if (!prev.length) tuition = [["new", `ค่าเทอมใหม่ ${fees.length} ระดับชั้น${range}`]];
  else if (!fees.length) tuition = [["loss", `ค่าเทอม ${prev.length} ระดับชั้นจะหาย`]];
  else {
    const rows = feeRows(v);
    const [added, changed, gone, priceless] = (["new", "changed", "gone", "priceless"] as const).map((c) => count(c, rows));
    tuition = rows.every((r) => r.change === "same") ? [["none", "ค่าเทอมเท่าเดิม"]] : [
      ["new", added ? `ค่าเทอมใหม่ ${added} ระดับชั้น` : ""],
      ["new", changed ? `ค่าเทอมเปลี่ยน ${changed} ระดับชั้น` : ""],
      ["loss", gone ? `ค่าเทอม ${gone} ระดับชั้นจะหาย` : ""],
      ["loss", priceless ? `ราคาต่อปีหาย ${priceless} ระดับชั้น` : ""],
    ];
  }
  const fee = line(
    "fees",
    [
      ...tuition,
      ["new", count("new") ? `ค่าใช้จ่ายอื่นใหม่ ${count("new")} รายการ` : ""],
      ["new", count("changed") ? `ค่าใช้จ่ายอื่นเปลี่ยน ${count("changed")} รายการ` : ""],
      ["loss", count("gone") ? `ค่าใช้จ่ายอื่นหาย ${count("gone")} รายการ` : ""],
      ["loss", count("priceless") ? `ค่าใช้จ่ายอื่นราคาหาย ${count("priceless")} รายการ` : ""],
    ],
    "ไม่เปลี่ยน"
  );

  const safetyChanged = SAFETY_KEYS.filter((k) => yesNo(v.previous_safety?.[k]) !== yesNo(v.safety?.[k])).length;
  const safetyKnown = SAFETY_KEYS.some((k) => yesNo(v.safety?.[k]) !== "ไม่ระบุ" || yesNo(v.previous_safety?.[k]) !== "ไม่ระบุ");
  const safety = line(
    "safety",
    [["new", safetyChanged ? `เปลี่ยน ${safetyChanged} หัวข้อ` : ""]],
    safetyKnown ? "ไม่เปลี่ยน" : "ไม่พบข้อมูลทั้งสองฝั่ง"
  );

  const added = v.added_curriculums ?? [];
  const fac = facilityDiff(v);
  const programs = v.scraped_signature_programs?.length ?? 0;
  const parent = parentInfoDiff(v);
  const info = line(
    "info",
    [
      ["new", added.length ? `หลักสูตรใหม่ ${added.join(", ")}` : ""],
      ["loss", v.removed_curriculums?.length ? `หลักสูตรหาย ${v.removed_curriculums.join(", ")}` : ""],
      ["new", fac.added.length ? `สิ่งอำนวยความสะดวกใหม่ ${fac.added.length} รายการ` : ""],
      ["loss", fac.removed.length ? `สิ่งอำนวยความสะดวกหาย ${fac.removed.length} รายการ` : ""],
      ["new", programs ? `โปรแกรมเด่น ${programs} รายการ` : ""],
      ["new", parent.added.length ? `เพิ่มข้อมูล ${parent.added.join(", ")}` : ""],
      ["new", parent.changed.length ? `เปลี่ยนข้อมูล ${parent.changed.join(", ")}` : ""],
      ["loss", parent.gone.length ? `ข้อมูลหาย ${parent.gone.join(", ")}` : ""],
    ],
    "ไม่เปลี่ยน"
  );

  const lines = [fee, safety, info];
  return { lines, anythingNew: lines.some((l) => l.kind !== "none") };
}
