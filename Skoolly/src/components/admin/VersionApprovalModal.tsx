import { useState, type ReactNode } from "react";
import { AlertTriangle, BookOpen, ChevronDown, CircleDollarSign, ExternalLink, Loader2, ShieldCheck, X } from "lucide-react";
import type { PendingVersionRecord } from "@/types/admin";
import { confirmSchoolCurriculums, type ApprovalPart } from "@/api/adminApi";
import { programCategoryLabel } from "@/lib/highlights";
import { PARENT_INFO_GROUPS, parentInfoRows, type ParentInfoGroup } from "@/lib/labels";
import { baht, formatBackendTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { SAFETY_LABELS } from "@/components/admin/VersionCompare";
import { confidenceChip } from "@/components/admin/reviewStyles";
import {
  draftChanges,
  draftConfidence,
  extraRows,
  facilityDiff,
  frequencyLabel,
  PART_LABELS,
  SAFETY_KEYS,
  yesNo,
  type ChangeKind,
  type RowChange,
} from "@/components/admin/draftChanges";

interface VersionApprovalModalProps {
  version: PendingVersionRecord | null;
  onClose: () => void;
  onApprove: (versionId: string, keepLive?: ApprovalPart[]) => Promise<void>;
  /** Opens the page's reject dialog for this draft */
  onReject: () => void;
  /** After a curriculum is picked for the school, so the page can reload its drafts */
  onCurriculumSaved?: (message: string) => void;
  isActionLoading?: boolean;
}

// The parts an admin approves separately; a part left out keeps what the site shows now
const PARTS: { part: ApprovalPart; icon: ReactNode }[] = [
  { part: "fees", icon: <CircleDollarSign className="size-4" /> },
  { part: "safety", icon: <ShieldCheck className="size-4" /> },
  { part: "info", icon: <BookOpen className="size-4" /> },
];

const KIND_TEXT: Record<ChangeKind, string> = {
  new: "text-[#8a6a22]",
  loss: "text-rose-700",
  none: "text-[#a8a29e]",
};
const ROW_TAG: Record<RowChange, [string, string]> = {
  new: ["ใหม่", "text-[#8a6a22]"],
  changed: ["เปลี่ยน", "text-[#8a6a22]"],
  gone: ["จะหาย", "text-rose-700"],
  priceless: ["ราคาหาย", "text-rose-700"],
  same: ["เท่าเดิม", "text-[#a8a29e]"],
};

const th = "pb-1.5 pr-3 text-left text-[11px] font-medium text-[#a8a29e]";
const td = "py-1.5 pr-3 align-top";
const dash = <span className="text-[#d6d3d1]">—</span>;
const money = (n?: number | null) => (n != null ? baht(n) : dash);

/** A titled block inside a part */
const Block = ({ title, children }: { title: string; children: ReactNode }) => (
  <div>
    <h4 className="mb-1.5 text-xs font-semibold text-warm-charcoal">{title}</h4>
    {children}
  </div>
);

/** "แสดงอีก N รายการที่เท่าเดิม" under a table whose unchanged rows are folded */
const MoreButton = ({ hidden, open, onClick }: { hidden: number; open: boolean; onClick: () => void }) =>
  hidden > 0 ? (
    <button type="button" onClick={onClick} className="mt-1 text-xs font-semibold text-warm-bronze hover:underline">
      {open ? "ซ่อนรายการที่เท่าเดิม" : `แสดงอีก ${hidden} รายการที่เท่าเดิม`}
    </button>
  ) : null;

export function VersionApprovalModal({
  version,
  onClose,
  onApprove,
  onReject,
  onCurriculumSaved,
  isActionLoading = false,
}: VersionApprovalModalProps) {
  const [turnedDown, setTurnedDown] = useState<ApprovalPart[]>([]);
  // the curriculum picked here when OPEC and the website disagree; saved for the school straight away
  const [pickedCurriculum, setPickedCurriculum] = useState<string | null>(null);
  const [curriculumError, setCurriculumError] = useState<string | null>(null);
  const [savingCurriculum, setSavingCurriculum] = useState(false);
  // parts with nothing to change start closed; an admin opens them on request
  const [opened, setOpened] = useState<Partial<Record<ApprovalPart, boolean>>>({});
  const [showSame, setShowSame] = useState({ fees: false, extra: false });

  if (!version) return null;

  const { lines, anythingNew } = draftChanges(version);
  const change = (p: ApprovalPart) => lines.find((l) => l.part === p)!;

  const fees = version.fees ?? [];
  const prevFees = version.previous_fees ?? [];
  const prevByGrade = new Map(prevFees.map((f) => [f.grade_label, f.annual_thb]));
  const feeRows: { grade: string; before?: number | null; after?: number | null; notes?: string | null; change: RowChange }[] = [
    ...fees.map((f) => {
      const before = prevByGrade.get(f.grade_label);
      const ch: RowChange = !prevByGrade.has(f.grade_label) ? "new" : before === f.annual_thb ? "same" : "changed";
      return { grade: f.grade_label, before, after: f.annual_thb, notes: f.notes, change: ch };
    }),
    ...prevFees
      .filter((p) => !fees.some((f) => f.grade_label === p.grade_label))
      .map((p) => ({ grade: p.grade_label, before: p.annual_thb, after: null, notes: p.notes, change: "gone" as RowChange })),
  ];
  const extras = extraRows(version);
  const fac = facilityDiff(version);
  const safety = version.safety ?? null;
  const prevSafety = version.previous_safety ?? null;
  const safetyRows = SAFETY_KEYS.filter((k) => yesNo(prevSafety?.[k]) !== "ไม่ระบุ" || yesNo(safety?.[k]) !== "ไม่ระบุ");
  const curricula = version.scraped_curriculums ?? [];
  const prevCurricula = version.previous_curriculums ?? version.current_curriculums ?? [];
  const added = new Set(version.added_curriculums ?? []);
  const removed = new Set(version.removed_curriculums ?? []);
  const siteCurricula = version.curriculums_from_site ?? [];
  const aboveLicence: { grade_level?: string }[] = version.data_snapshot?.tuition_rows_above_licence ?? [];
  const parentGroups = (Object.keys(PARENT_INFO_GROUPS) as ParentInfoGroup[])
    .map((g) => ({ title: PARENT_INFO_GROUPS[g].title, rows: parentInfoRows(version.data_snapshot?.parent_info, g) }))
    .filter((g) => g.rows.length > 0);
  const programs = version.scraped_signature_programs ?? [];
  const about = version.scraped_general_info?.about;
  const conflict = version.curriculum_conflict ?? null;
  const curriculumNames = (codes: string[]) => codes.map((c) => conflict?.labels[c] ?? c).join(", ");
  const pickCurriculum = async (codes: string[]) => {
    if (!version.opec_school_code) return;
    setSavingCurriculum(true);
    setCurriculumError(null);
    try {
      await confirmSchoolCurriculums(version.opec_school_code, codes, version.current_published_version_id);
      setPickedCurriculum(curriculumNames(codes));
      onCurriculumSaved?.(`บันทึกหลักสูตรของ ${version.name_th} เป็น ${curriculumNames(codes)} แล้ว`);
    } catch (err: any) {
      setCurriculumError(err.message || "บันทึกหลักสูตรไม่สำเร็จ");
    } finally {
      setSavingCurriculum(false);
    }
  };

  const taken = (p: ApprovalPart) => !turnedDown.includes(p);
  const toggle = (p: ApprovalPart) =>
    setTurnedDown((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));
  const isOpen = (p: ApprovalPart) => opened[p] ?? (change(p).kind !== "none" || (p === "info" && !!version.curriculum_conflict));
  const takenCount = PARTS.length - turnedDown.length;

  const confidence = draftConfidence(version);
  const submitted = formatBackendTime(version.submitted_at, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const liveSince = formatBackendTime(version.previous_submitted_at ?? version.current_pub_data_updated_at);

  // with live fees to compare against, unchanged rows fold away
  const sameFees = prevFees.length ? feeRows.filter((r) => r.change === "same").length : 0;
  const shownFees = showSame.fees || !prevFees.length ? feeRows : feeRows.filter((r) => r.change !== "same");
  const sameExtras = extras.filter((r) => r.change === "same").length;
  const shownExtras = showSame.extra ? extras : extras.filter((r) => r.change !== "same");

  const bodies: Record<ApprovalPart, ReactNode> = {
    fees: (
      <div className="space-y-4">
        {change("fees").kind === "loss" && taken("fees") && (
          <p className="flex items-start gap-2 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-800">
            <AlertTriangle className="mt-px size-3.5 shrink-0" />
            ถ้ารับหมวดนี้ รายการที่ป้ายเป็นสีแดง (“จะหาย” หรือ “ราคาหาย”) จะหายจากหน้าเว็บ
          </p>
        )}
        <Block title="ค่าเทอม (บาท/ปี)">
          {feeRows.length === 0 ? (
            <p className="text-xs text-[#a8a29e]">ไม่มีทั้งสองฝั่ง</p>
          ) : (
            <>
              {shownFees.length > 0 && (
                <table className="w-full text-sm">
                  <thead>
                    <tr>
                      <th className={th}>ระดับชั้น</th>
                      <th className={cn(th, "text-right")}>ใช้อยู่</th>
                      <th className={cn(th, "text-right")}>ร่างนี้</th>
                      <th className={cn(th, "w-16")} />
                    </tr>
                  </thead>
                  <tbody>
                    {shownFees.map((r, i) => (
                      <tr key={`${r.grade}-${i}`} className="border-t border-warm-accent/50" title={r.notes ?? undefined}>
                        <td className={cn(td, "text-warm-charcoal")}>{r.grade}</td>
                        <td className={cn(td, "text-right tabular-nums text-[#a8a29e]")}>{money(r.before)}</td>
                        <td className={cn(td, "text-right font-semibold tabular-nums text-warm-charcoal")}>{money(r.after)}</td>
                        <td className={cn(td, "text-right text-[11px]", ROW_TAG[r.change][1])}>{ROW_TAG[r.change][0]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <MoreButton hidden={sameFees} open={showSame.fees} onClick={() => setShowSame((s) => ({ ...s, fees: !s.fees }))} />
            </>
          )}
          {aboveLicence.length > 0 && (
            <p className="mt-2 text-xs text-[#a8a29e]">
              ตัดออก {aboveLicence.length} แถว เพราะเป็นชั้นที่ใบอนุญาต สช. ของโรงเรียนนี้ไม่ได้เปิดสอน (น่าจะเป็นของวิทยาเขตอื่น):{" "}
              {aboveLicence.map((r) => r.grade_level).join(", ")}
            </p>
          )}
        </Block>

        <Block title="ค่าใช้จ่ายอื่น (บาท)">
          {extras.length === 0 ? (
            <p className="text-xs text-[#a8a29e]">ไม่มีทั้งสองฝั่ง</p>
          ) : (
            <>
              {shownExtras.length > 0 && (
                <table className="w-full text-sm">
                  <thead>
                    <tr>
                      <th className={th}>รายการ</th>
                      <th className={cn(th, "text-right")}>ใช้อยู่</th>
                      <th className={cn(th, "text-right")}>ร่างนี้</th>
                      <th className={cn(th, "w-16")} />
                    </tr>
                  </thead>
                  <tbody>
                    {shownExtras.map((r, i) => {
                      const e = r.after ?? r.before!;
                      const freqChanged = r.before && r.after && r.before.frequency !== r.after.frequency;
                      return (
                        <tr key={`${r.name}-${i}`} className="border-t border-warm-accent/50" title={e.notes ?? undefined}>
                          <td className={cn(td, "text-warm-charcoal")}>
                            {r.name}
                            <span className={cn("ml-1.5 text-[11px]", freqChanged ? "text-[#8a6a22]" : "text-[#a8a29e]")}>
                              {freqChanged ? `${frequencyLabel(r.before!.frequency)} → ${frequencyLabel(r.after!.frequency)}` : frequencyLabel(e.frequency)}
                            </span>
                          </td>
                          <td className={cn(td, "text-right tabular-nums text-[#a8a29e]")}>{r.before ? money(r.before.amount_thb) : dash}</td>
                          <td className={cn(td, "text-right font-semibold tabular-nums text-warm-charcoal")}>
                            {r.after ? money(r.after.amount_thb) : dash}
                          </td>
                          <td className={cn(td, "text-right text-[11px]", ROW_TAG[r.change][1])}>{ROW_TAG[r.change][0]}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
              <MoreButton hidden={sameExtras} open={showSame.extra} onClick={() => setShowSame((s) => ({ ...s, extra: !s.extra }))} />
            </>
          )}
        </Block>
      </div>
    ),

    safety: (
      <div className="space-y-3">
        {safetyRows.length === 0 ? (
          <p className="text-xs text-[#a8a29e]">ทั้งข้อมูลที่ใช้อยู่และร่างนี้ไม่ระบุสักหัวข้อ</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className={th}>หัวข้อ</th>
                <th className={cn(th, "w-20")}>ใช้อยู่</th>
                <th className={cn(th, "w-20")}>ร่างนี้</th>
              </tr>
            </thead>
            <tbody>
              {safetyRows.map((k) => {
                const before = yesNo(prevSafety?.[k]);
                const after = yesNo(safety?.[k]);
                return (
                  <tr key={k} className="border-t border-warm-accent/50">
                    <td className={cn(td, "text-warm-charcoal")}>{SAFETY_LABELS[k]}</td>
                    <td className={cn(td, "text-[#a8a29e]")}>{before}</td>
                    <td className={cn(td, "font-semibold", before !== after ? "text-[#8a6a22]" : "text-warm-charcoal")}>{after}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {safety?.policy_url && (
          <a href={safety.policy_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold text-warm-bronze hover:underline">
            <ExternalLink className="size-3.5" />
            หน้านโยบายของโรงเรียน
          </a>
        )}
      </div>
    ),

    info: (
      <div className="space-y-4">
        <Block title="หลักสูตร">
          <div className="grid gap-x-3 gap-y-1 text-xs sm:grid-cols-[3.5rem_1fr]">
            <span className="text-[#a8a29e]">ใช้อยู่</span>
            <span className="text-[#57534e]">
              {prevCurricula.length
                ? prevCurricula.map((c, i) => (
                    <span key={c}>
                      {i > 0 && ", "}
                      <span className={removed.has(c) ? "text-rose-700 line-through" : ""} title={removed.has(c) ? "จะหายจากหน้าเว็บ" : undefined}>
                        {c}
                      </span>
                    </span>
                  ))
                : "—"}
            </span>
            <span className="text-[#a8a29e]">ร่างนี้</span>
            <span className="text-warm-charcoal">
              {curricula.length
                ? curricula.map((c, i) => (
                    <span key={c}>
                      {i > 0 && ", "}
                      <span className={added.has(c) ? "font-semibold text-[#8a6a22]" : ""}>
                        {c}
                        {added.has(c) && " (ใหม่)"}
                      </span>
                    </span>
                  ))
                : "—"}
            </span>
            {siteCurricula.length > 0 && (
              <>
                <span className="text-[#a8a29e]">คำบนเว็บ</span>
                <span className="text-[#a8a29e]">{siteCurricula.join(", ")}</span>
              </>
            )}
          </div>
          {version.curriculums_locked && (
            <p className="mt-1.5 text-xs text-[#a8a29e]">แอดมินยืนยันหลักสูตรของโรงเรียนนี้ไว้แล้ว อนุมัติร่างนี้หลักสูตรก็ไม่เปลี่ยน</p>
          )}
          {conflict && (
            <div className="mt-2 space-y-2 rounded-lg bg-amber-50 px-3 py-2.5 text-xs text-amber-900">
              {pickedCurriculum ? (
                <p className="font-semibold">บันทึกแล้ว: หน้าเว็บแสดงหลักสูตร {pickedCurriculum}</p>
              ) : (
                <>
                  <p>
                    OPEC บอก <strong>{curriculumNames(conflict.opec)}</strong> แต่เว็บโรงเรียนบอก{" "}
                    <strong>{curriculumNames(conflict.website)}</strong> ถ้าไม่เลือก หน้าเว็บจะใช้ตาม OPEC
                    เลือกแล้วบันทึกทันที และใช้ต่อไปแม้ดึงข้อมูล OPEC รอบใหม่
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={savingCurriculum}
                      onClick={() => pickCurriculum(conflict.opec)}
                      className="rounded-full border border-amber-300 bg-white px-3 py-1 font-semibold hover:bg-amber-100 disabled:opacity-50"
                    >
                      ใช้ตาม OPEC
                    </button>
                    <button
                      type="button"
                      disabled={savingCurriculum}
                      onClick={() => pickCurriculum(conflict.website)}
                      className="rounded-full border border-amber-300 bg-white px-3 py-1 font-semibold hover:bg-amber-100 disabled:opacity-50"
                    >
                      ใช้ตามเว็บโรงเรียน
                    </button>
                    {savingCurriculum && <Loader2 className="size-3.5 animate-spin" />}
                    {curriculumError && <span className="text-rose-700">{curriculumError}</span>}
                  </div>
                </>
              )}
            </div>
          )}
        </Block>

        {fac.added.length + fac.removed.length + fac.kept.length > 0 && (
          <Block title="สิ่งอำนวยความสะดวก">
            <div className="flex flex-wrap gap-1.5 text-xs">
              {fac.added.map((f) => (
                <span key={f} className="rounded-full border border-warm-bronze/60 bg-warm-bronze/10 px-2.5 py-0.5 font-semibold text-[#8a6a22]">
                  + {f}
                </span>
              ))}
              {fac.removed.map((f) => (
                <span key={f} className="rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-rose-700 line-through" title="จะหายจากหน้าเว็บ">
                  {f}
                </span>
              ))}
              {fac.kept.map((f) => (
                <span key={f} className="rounded-full border border-warm-accent px-2.5 py-0.5 text-[#78716c]">
                  {f}
                </span>
              ))}
            </div>
          </Block>
        )}

        {programs.length > 0 && (
          <Block title="โปรแกรมเด่น">
            <ul className="space-y-1.5 text-xs">
              {programs.map((p, i) => (
                // the scraper checked the quote is on the page; it shows on hover for the admin to check it fits
                <li key={`${p.name}-${i}`} title={p.evidence ? `“${p.evidence}”` : undefined}>
                  <span className="font-semibold text-warm-charcoal">{p.name}</span>
                  <span className="text-[#a8a29e]"> · {programCategoryLabel(p.category)}</span>
                  {p.description && <span className="text-[#57534e]"> — {p.description}</span>}
                </li>
              ))}
            </ul>
          </Block>
        )}

        {/* list items were checked against the page; sentences are the model's summary: check them here */}
        {parentGroups.map((g) => (
          <Block key={g.title} title={g.title}>
            <dl className="grid gap-x-3 gap-y-0.5 text-xs sm:grid-cols-[6.5rem_1fr]">
              {g.rows.map((r) => (
                <div key={r.label} className="contents">
                  <dt className="text-[#a8a29e]">{r.label}</dt>
                  <dd className="text-[#57534e]">{r.text}</dd>
                </div>
              ))}
            </dl>
          </Block>
        ))}

        {about && (
          <details className="text-xs">
            <summary className="cursor-pointer font-semibold text-warm-charcoal">คำอธิบายโรงเรียนที่อ่านได้</summary>
            <p className="mt-1.5 whitespace-pre-line leading-relaxed text-[#57534e]">{about}</p>
          </details>
        )}
      </div>
    ),
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-warm-charcoal/60 p-3 backdrop-blur-xs sm:p-6"
      onClick={onClose}
    >
      <div
        className="relative my-6 flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-[1.75rem] border border-warm-accent bg-warm-bg shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-warm-accent bg-white px-5 py-4 sm:px-6">
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-warm-charcoal">{version.name_th}</h2>
            <p className="text-xs text-[#a8a29e]">
              อ่านจากเว็บเมื่อ {submitted ?? "—"}
              {liveSince && <> · เทียบกับข้อมูลที่ขึ้นอยู่ ({liveSince})</>}
            </p>
            {confidence && (
              <p className="mt-1 text-xs text-[#78716c]" title={version.confidence_reasoning ?? undefined}>
                <span className={confidenceChip(confidence.pct)}>น่าเชื่อถือ {confidence.pct}%</span>{" "}
                {confidence.factors.join(" · ")}
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {version.scraped_page_url && (
              <a
                href={version.scraped_page_url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold text-warm-bronze hover:bg-warm-cream"
              >
                <ExternalLink className="size-3.5" />
                หน้าเว็บที่อ่านมา
              </a>
            )}
            <button type="button" onClick={onClose} className="rounded-lg p-2 text-[#78716c] hover:bg-warm-cream hover:text-warm-charcoal" title="ปิด">
              <X className="size-5" />
            </button>
          </div>
        </div>

        {/* Parts */}
        <div className="flex-1 space-y-3 overflow-y-auto p-4 sm:p-5">
          {!anythingNew && (
            <p className="rounded-xl border border-warm-accent bg-white px-4 py-3 text-sm text-[#57534e]">
              ร่างนี้ไม่มีอะไรใหม่สำหรับหน้าเว็บ กด “ไม่อนุมัติ” ได้เลย
            </p>
          )}

          {PARTS.map(({ part, icon }) => {
            const c = change(part);
            const open = isOpen(part);
            return (
              <section
                key={part}
                className={cn(
                  "overflow-hidden rounded-2xl border bg-white transition-opacity",
                  taken(part) ? "border-warm-accent" : "border-dashed border-warm-accent opacity-60"
                )}
              >
                <div className="flex items-center gap-3 px-4 py-3">
                  <button
                    type="button"
                    onClick={() => setOpened((o) => ({ ...o, [part]: !open }))}
                    aria-expanded={open}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-warm-bg text-warm-bronze">{icon}</span>
                    <span className="min-w-0">
                      <span className="block text-sm font-bold text-warm-charcoal">{PART_LABELS[part]}</span>
                      <span className={cn("block text-xs", KIND_TEXT[c.kind], c.kind !== "none" && "font-semibold")}>{c.text}</span>
                    </span>
                    <ChevronDown className={cn("ml-auto size-4 shrink-0 text-[#a8a29e] transition-transform", open && "rotate-180")} />
                  </button>
                  <label
                    className={cn(
                      "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold",
                      taken(part) ? "border-warm-charcoal bg-warm-charcoal text-white" : "border-warm-accent bg-white text-[#78716c]"
                    )}
                  >
                    <input type="checkbox" checked={taken(part)} onChange={() => toggle(part)} className="size-3.5 accent-white" />
                    {taken(part) ? "รับ" : "ใช้ของเดิม"}
                  </label>
                </div>
                {open && <div className="border-t border-warm-accent px-4 py-4">{bodies[part]}</div>}
              </section>
            );
          })}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-warm-accent bg-white px-5 py-3 sm:px-6">
          <div className="text-xs text-[#78716c]">
            {takenCount === PARTS.length ? "รับทุกหมวด" : takenCount === 0 ? "ยังไม่ได้เลือกหมวด" : `รับ ${takenCount} จาก ${PARTS.length} หมวด`}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onReject}
              disabled={isActionLoading}
              className="rounded-xl border border-rose-200 bg-white px-4 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
            >
              ไม่อนุมัติ
            </button>
            <button
              type="button"
              onClick={() => onApprove(version.version_id, turnedDown)}
              disabled={isActionLoading || takenCount === 0}
              className="inline-flex items-center gap-2 rounded-xl bg-warm-charcoal px-5 py-2 text-xs font-semibold text-white hover:bg-black disabled:opacity-50"
            >
              {isActionLoading && <Loader2 className="size-3.5 animate-spin" />}
              {isActionLoading ? "กำลังบันทึก…" : takenCount === PARTS.length ? "อนุมัติและเผยแพร่" : "อนุมัติหมวดที่เลือก"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
