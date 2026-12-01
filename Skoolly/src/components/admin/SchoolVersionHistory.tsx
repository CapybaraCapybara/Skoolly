import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ExternalLink, RotateCcw } from "lucide-react";
import { cn } from "@/lib/utils";
import { getSchoolVersions, restoreSchoolVersion } from "@/api/adminApi";
import { ConfirmActionModal } from "@/components/admin/ConfirmActionModal";
import { VersionCompare } from "@/components/admin/VersionCompare";
import type { SchoolVersion } from "@/types/admin";
import { FIELD_LABELS, show, when } from "@/components/admin/historyFormat";
import { baht } from "@/lib/format";

// diff_summary.action, and the action tag_versions() gave an audit_log row (SchoolChangeHistory) -> what was done
export const ACTION_LABELS: Record<string, string> = {
  edit_website: "แอดมินแก้ลิงก์เว็บไซต์",
  set_gps: "แอดมินปักหมุด",
  clear_gps: "แอดมินลบหมุดที่ปักเอง",
  confirm_curriculums: "แอดมินยืนยันหลักสูตร",
  clear_curriculums: "แอดมินยกเลิกการยืนยันหลักสูตร",
  opec_import: "นำเข้าข้อมูลจาก สช.",
  gps_step: "ขั้นหาพิกัด",
  website_step: "ขั้นหาเว็บไซต์",
  registry_sync: "ซิงค์ทะเบียนเว็บไซต์",
  rollback: "แอดมินย้อนเวอร์ชัน",
  approve_version: "แอดมินอนุมัติข้อมูลจากเว็บ",
  close_school: "แอดมินซ่อนโรงเรียนจากหน้าเว็บ",
  reopen_school: "แอดมินแสดงโรงเรียนบนหน้าเว็บอีกครั้ง",
  opec_presence: "ตรวจรายชื่อ สช.",
  name_en_step: "ขั้นหาชื่อภาษาอังกฤษ",
  isat_step: "ขั้นดึงข้อมูล ISAT",
};

const STATUS: Record<SchoolVersion["status"], { label: string; chip: string }> = {
  published: { label: "เผยแพร่อยู่", chip: "bg-warm-charcoal text-white" },
  superseded: { label: "ฉบับเก่า", chip: "bg-warm-card text-[#78716c]" },
  pending_review: { label: "รออนุมัติ", chip: "bg-amber-100 text-amber-800" },
  approved: { label: "อนุมัติแล้ว", chip: "bg-warm-card text-[#78716c]" },
  rejected: { label: "ไม่อนุมัติ", chip: "bg-rose-50 text-rose-700" },
};

const SHOWN_AT_FIRST = 4;

/** Who made the version and where its data came from */
function origin(v: SchoolVersion): string {
  const action = v.diff_summary?.action;
  if (action === "rollback") return `แอดมินย้อนกลับไปใช้ฉบับ ${v.diff_summary?.restored_from}`;
  if (v.source_type === "scraper") {
    return v.status === "published" || v.status === "superseded"
      ? "เก็บจากเว็บโรงเรียน · แอดมินอนุมัติ"
      : "เก็บจากเว็บโรงเรียน";
  }
  if (action && ACTION_LABELS[action]) return ACTION_LABELS[action];
  if (v.source_type === "opec_import") return "นำเข้าข้อมูลจาก สช.";
  if (v.source_type === "admin") return "แอดมิน";
  return "ระบบ";
}

const range = (v: SchoolVersion) =>
  v.annual_min == null || v.annual_max == null
    ? "ไม่มี"
    : v.annual_min === v.annual_max
      ? baht(v.annual_min)
      : `${baht(v.annual_min)}–${baht(v.annual_max)}`;

/** The three numbers parents' data comes down to, for a version: [label, value] */
function stats(v: SchoolVersion): [string, string][] {
  return [
    ["ค่าเทอม", v.has_web_data ? `${v.fee_rows} รายการ` : "—"],
    ["ช่วงต่อปี", v.has_web_data ? range(v) : "—"],
    ["ค่าใช้จ่ายอื่น", v.has_web_data ? `${v.extra_rows} รายการ` : "—"],
  ];
}

/** Three boxes; next to the published version, a box that differs is gold and says what is live now */
function StatBoxes({ v, against }: { v: SchoolVersion; against?: SchoolVersion }) {
  const now = against ? stats(against) : null;
  return (
    <div className="grid grid-cols-3 gap-2">
      {stats(v).map(([label, value], i) => {
        const differs = now !== null && now[i][1] !== value;
        return (
          <div
            key={label}
            className={cn(
              "rounded-lg border bg-white px-2.5 py-1.5",
              differs ? "border-warm-bronze/60 bg-warm-bronze/[0.06]" : "border-warm-accent/70"
            )}
          >
            <div className="text-[10.5px] text-[#a8a29e]">{label}</div>
            <div className="font-bold tabular-nums text-warm-charcoal">{value}</div>
            {differs && <div className="text-[10.5px] text-[#8a6a22]">ใช้อยู่: {now![i][1]}</div>}
          </div>
        );
      })}
    </div>
  );
}

/** A scrape that came back with nothing usable: no tuition rows and no extra fees */
const emptyScrape = (v: SchoolVersion) => v.source_type === "scraper" && v.fee_rows === 0 && v.extra_rows === 0;

/** One school's versions as a timeline, highest number first; any version that was published can be restored (UC-11) */
export function SchoolVersionHistory({
  schoolCode,
  onDialogChange,
  onRestored,
}: {
  schoolCode: string;
  /** The confirm dialog opened or closed; the parent modal ignores Escape while it is open */
  onDialogChange?: (open: boolean) => void;
  onRestored?: (restoredFrom: number) => void;
}) {
  const [data, setData] = useState<{ current_version_id: string | null; versions: SchoolVersion[] } | null>(null);
  const [error, setError] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [comparing, setComparing] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<SchoolVersion | null>(null);
  const [busy, setBusy] = useState(false);
  const [restoreError, setRestoreError] = useState("");

  const load = useCallback(() => {
    setError("");
    return getSchoolVersions(schoolCode)
      .then(setData)
      .catch((e: Error) => setError(e.message));
  }, [schoolCode]);

  useEffect(() => {
    load();
  }, [load]);

  const pick = (v: SchoolVersion | null) => {
    setRestoring(v);
    setRestoreError("");
    onDialogChange?.(v !== null);
  };

  const restore = async () => {
    if (!restoring || !data) return;
    setBusy(true);
    try {
      // the version the list showed as published: another admin's save since then gets 409
      const res = await restoreSchoolVersion(schoolCode, restoring.version_id, data.current_version_id);
      pick(null);
      setComparing(null);
      await load();
      onRestored?.(res.restored_from);
    } catch (e: any) {
      pick(null);
      setRestoreError(e.message || "ย้อนเวอร์ชันไม่สำเร็จ");
      await load();
    } finally {
      setBusy(false);
    }
  };

  const versions = data?.versions ?? [];
  const current = versions.find((v) => v.version_id === data?.current_version_id);
  // the published version gets its own card on top; the timeline lists the others, newest first
  const others = versions.filter((v) => v !== current);
  const shown = showAll ? others : others.slice(0, SHOWN_AT_FIRST);

  const notes = (v: SchoolVersion): string => {
    const parts = [];
    if (!v.school) parts.push("ฉบับนี้บันทึกก่อนที่ลิงก์ หมุด และหลักสูตรจะเป็นเวอร์ชัน จึงย้อนเฉพาะข้อมูลจากเว็บ ส่วนลิงก์ หมุด และหลักสูตรคงค่าปัจจุบัน");
    if (!v.has_web_data) parts.push("ฉบับนี้ไม่มีข้อมูลจากเว็บ ค่าเทอม ค่าใช้จ่ายแฝง และความปลอดภัยจะหายจากหน้าเว็บ");
    return parts.join(" ");
  };

  const actions = (v: SchoolVersion) => (
    <div className="flex shrink-0 items-center gap-1">
      <button
        type="button"
        onClick={() => setComparing(comparing === v.version_id ? null : v.version_id)}
        aria-expanded={comparing === v.version_id}
        className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-warm-accent bg-white px-2.5 py-1 font-semibold text-warm-charcoal transition-colors hover:border-warm-bronze"
      >
        {comparing === v.version_id ? "ซ่อน" : "เทียบละเอียด"}
        <ChevronDown className={cn("size-3.5 transition-transform", comparing === v.version_id && "rotate-180")} />
      </button>
      {v.status === "superseded" && (
        <button
          type="button"
          onClick={() => pick(v)}
          className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-warm-accent bg-white px-2.5 py-1 font-semibold text-warm-charcoal transition-colors hover:border-warm-bronze"
        >
          <RotateCcw className="size-3.5" />
          ย้อนกลับ
        </button>
      )}
    </div>
  );

  return (
    <div className="flex flex-col gap-3 text-xs">
      {error && <p className="text-rose-700">{error}</p>}
      {!data && !error && <p className="text-[#78716c]">กำลังโหลด…</p>}
      {data && !versions.length && <p className="italic text-[#a8a29e]">ยังไม่มีเวอร์ชัน</p>}
      {restoreError && <p className="text-rose-700">{restoreError}</p>}

      {/* The version the site shows now */}
      {current && (
        <div className="rounded-2xl border-2 border-warm-charcoal/80 bg-white p-4 shadow-xs">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="rounded-full bg-warm-charcoal px-2.5 py-0.5 text-[11px] font-bold text-white">ใช้อยู่ตอนนี้</span>
            <span className="text-sm font-bold text-warm-charcoal">ฉบับ {current.version_number}</span>
            <span className="text-[#a8a29e]">{when(current.reviewed_at ?? current.submitted_at)}</span>
            <span className="ml-auto text-[#a8a29e]">ทั้งหมด {versions.length} ฉบับ</span>
          </div>
          <div className="mt-1 mb-3 text-[#78716c]">
            {origin(current)}
            {current.web_from_number ? ` · ข้อมูลจากเว็บมาจากฉบับ ${current.web_from_number}` : ""}
          </div>
          <StatBoxes v={current} />
        </div>
      )}

      {others.length > 0 && (
        <div className="mt-1 flex items-center gap-2 text-[11px] font-bold uppercase tracking-wide text-[#a8a29e]">
          ฉบับอื่น
          <span className="h-px flex-1 bg-warm-accent" />
        </div>
      )}

      {shown.map((v) => {
        const empty = emptyScrape(v);
        const muted = v.status === "rejected" || v.status === "pending_review";
        const fields = Object.entries(v.diff_summary?.fields ?? {});
        const head = (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm font-bold text-warm-charcoal">ฉบับ {v.version_number}</span>
            {v.status !== "superseded" && (
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS[v.status].chip}`}>
                {STATUS[v.status].label}
              </span>
            )}
            <span className="text-[#a8a29e]">{when(v.reviewed_at ?? v.submitted_at)}</span>
            <span className="text-[#78716c]">· {origin(v)}</span>
          </div>
        );

        // A scrape that found nothing: one quiet line, the details only on request
        if (empty) {
          return (
            <div key={v.version_id} className="rounded-xl border border-dashed border-warm-accent bg-white/60 px-3.5 py-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 opacity-70">
                  {head}
                  <div className="mt-0.5 text-[#a8a29e]">
                    เก็บจากเว็บแล้วไม่พบค่าเทอมหรือค่าใช้จ่าย
                    {v.scraped_page_url && <> · {v.scraped_page_url.replace(/^https?:\/\/(www\.)?/, "")}</>}
                  </div>
                </div>
                {actions(v)}
              </div>
              {comparing === v.version_id && (
                <div className="mt-3">
                  <VersionCompare schoolCode={schoolCode} versionId={v.version_id} />
                </div>
              )}
            </div>
          );
        }

        return (
          <div key={v.version_id} className={cn("rounded-xl border border-warm-accent bg-white p-3.5", muted && "opacity-75")}>
            <div className="mb-2.5 flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">{head}</div>
              {actions(v)}
            </div>

            <StatBoxes v={v} against={v.status === "superseded" || v.status === "approved" ? current : undefined} />

            {v.source_type === "scraper" && v.scraped_page_url && (
              <a
                href={v.scraped_page_url}
                target="_blank"
                rel="noopener noreferrer"
                title={v.scraped_page_url}
                className="mt-2 inline-flex max-w-full items-center gap-1 text-warm-bronze hover:underline"
              >
                <ExternalLink className="size-3 shrink-0" />
                <span className="truncate">{v.scraped_page_url.replace(/^https?:\/\/(www\.)?/, "")}</span>
              </a>
            )}

            {fields.length > 0 && (
              <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 rounded-lg border border-warm-accent/70 bg-warm-cream px-2.5 py-1.5">
                {fields.map(([k, [before, after]]) => (
                  <div key={k} className="contents">
                    <dt className="text-[#78716c]">{FIELD_LABELS[k] ?? k}</dt>
                    <dd className="min-w-0 break-words">
                      <span className="text-[#a8a29e] line-through">{show(k, before)}</span>
                      <span className="text-[#78716c]">{" → "}</span>
                      <span className="font-medium text-warm-charcoal">{show(k, after)}</span>
                    </dd>
                  </div>
                ))}
              </dl>
            )}

            {v.status === "rejected" && v.rejection_reason && (
              <div className="mt-2 text-rose-700">เหตุผลที่ไม่อนุมัติ: {v.rejection_reason}</div>
            )}

            {comparing === v.version_id && (
              <div className="mt-3">
                <VersionCompare schoolCode={schoolCode} versionId={v.version_id} />
              </div>
            )}
          </div>
        );
      })}

      {others.length > SHOWN_AT_FIRST && (
        <button
          type="button"
          onClick={() => setShowAll(!showAll)}
          className="self-start font-semibold text-warm-bronze hover:underline"
        >
          {showAll ? "แสดงน้อยลง" : `แสดงอีก ${others.length - SHOWN_AT_FIRST} ฉบับ`}
        </button>
      )}

      <ConfirmActionModal
        isOpen={restoring !== null}
        onClose={() => pick(null)}
        onConfirm={restore}
        title={`ย้อนกลับไปใช้ฉบับ ${restoring?.version_number ?? ""}?`}
        description={
          `ระบบจะสร้างฉบับใหม่ที่มีค่าเหมือนฉบับ ${restoring?.version_number ?? ""} แล้วเผยแพร่แทนฉบับปัจจุบัน ` +
          "ฉบับเก่าทั้งหมดยังอยู่ในประวัติ" +
          (restoring && notes(restoring) ? ` ${notes(restoring)}` : "")
        }
        confirmText="ย้อนกลับ"
        variant="warning"
        iconType="help"
        isLoading={busy}
      />
    </div>
  );
}
