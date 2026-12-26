import { useEffect, useRef, useState, type ReactNode } from "react";
import { Combobox } from "@base-ui/react/combobox";
import { Calculator, Check, ChevronRight, Download, ExternalLink, Search, Share2, X } from "lucide-react";
import { getPublishedFees } from "@/api/feesApi";
import { getSchoolDetail } from "@/api/schoolsApi";
import { formatThaiDate, getSchoolSources, SAFETY_ITEMS, type SchoolSources } from "@/api/sourcesApi";
import { SchoolMonogram } from "@/components/schools/SchoolMonogram";
import { MAX_COMPARE } from "@/constants";
import {
  COMPARE_GRADES,
  depositRefund,
  findAdmissionFees,
  formatCurrency,
  tuitionForGrade,
  type FeePick,
  type ScrapedSchoolData,
} from "@/lib/calculatorUtils";
import { elementToPng } from "@/lib/elementImage";
import { baht, feeYearText, formatBackendTime } from "@/lib/format";
import { distanceKm } from "@/lib/geo";
import { explainAccreditations, programCategoryLabel } from "@/lib/highlights";
import {
  curriculumLabel,
  FREQUENCY_LABELS,
  PARENT_INFO_GROUPS,
  parentInfoRows,
  schoolNames,
  type ParentInfoGroup,
} from "@/lib/labels";
import { loadSavedPin } from "@/lib/mapPin";
import { copyLink, saveImage } from "@/lib/share";
import type { School, SchoolDetail } from "@/types";

type Load<T> = { state: "loading" | "error" } | { state: "ready"; data: T };

/** One school with everything the table reads; fees and web data arrive after the table is on screen */
interface Column {
  school: School;
  detail?: SchoolDetail;
  fees: Load<ScrapedSchoolData | null>;
  web: Load<SchoolSources | null>;
}

interface Row {
  label: string;
  /** What the cell waits for; none = already in the school list */
  from?: "fees" | "web";
  /** null = the school has no such data */
  cell: (c: Column) => ReactNode;
}

const TUITION_ROW = "ค่าเทอมต่อปี"; // also holds the grade select

const feesOf = (c: Column) => (c.fees.state === "ready" ? c.fees.data : null);
const webOf = (c: Column) => (c.web.state === "ready" ? c.web.data : null);
const range = (min: number, max: number) =>
  min === max ? formatCurrency(min) : `${formatCurrency(min)} – ${formatCurrency(max)}`;
const note = "mt-1 text-xs leading-relaxed text-warm-charcoal/60";

// The day it was read has its own row further down
function FeeYear({ year }: { year?: string | null }) {
  const y = feeYearText(year, null);
  return <p className={y.old ? "mt-1 text-xs text-amber-700" : note}>{y.text}{y.old && " (ผ่านไปแล้ว)"}</p>;
}

function tuitionCell(c: Column, grade: number | null): ReactNode {
  const fees = feesOf(c);
  if (fees) {
    const t = tuitionForGrade(fees, grade);
    return (
      <>
        {t.min === null || t.max === null ? (
          <p>ไม่พบค่าเทอมของชั้นนี้</p>
        ) : (
          <p className="font-bold text-warm-charcoal sm:text-base">{range(t.min, t.max)}</p>
        )}
        {t.labels.length > 0 && <p className={note}>{t.labels.join(", ")}</p>}
        {t.unmatched && <p className={note}>แยกรายชั้นไม่ได้ จึงแสดงทั้งโรงเรียน</p>}
        {t.min !== null && <FeeYear year={fees.fee_academic_year} />}
      </>
    );
  }
  // A site that gives per-term fees and never says how many terms: no yearly price to show
  const website = webOf(c)?.website;
  const perTerm = (website?.per_term_fees ?? []).map((f) => f.per_term);
  if (!perTerm.length) return null;
  return (
    <>
      <p className="font-bold text-warm-charcoal sm:text-base">
        {range(Math.min(...perTerm), Math.max(...perTerm))} <span className="text-xs font-medium">/ เทอม</span>
      </p>
      <p className={note}>ทั้งโรงเรียน เว็บไซต์ไม่ได้บอกจำนวนเทอมต่อปี</p>
      <FeeYear year={website?.fee_academic_year} />
    </>
  );
}

function pickCell(pick: FeePick): ReactNode {
  if (pick === "by_grade") return "มีหลายอัตรา ดูในค่าใช้จ่ายอื่น";
  return pick ? formatCurrency(pick.amount_thb) : null;
}

const REFUND_TEXT = { yes: "ได้คืน", no: "ไม่คืน", unknown: "ไม่ระบุว่าได้คืนหรือไม่" };

function depositCell(fees: ScrapedSchoolData | null): ReactNode {
  const { deposit } = findAdmissionFees(fees);
  if (!deposit || deposit === "by_grade") return pickCell(deposit);
  return (
    <>
      {pickCell(deposit)}
      <p className={note}>{REFUND_TEXT[depositRefund(deposit)]}</p>
    </>
  );
}

/** Every fee the cards above don't show, in the school's own order */
function otherFeesCell(fees: ScrapedSchoolData | null): ReactNode {
  const { application, entrance, deposit } = findAdmissionFees(fees);
  const items = (fees?.hidden_costs ?? []).filter((f) => ![application, entrance, deposit].includes(f));
  if (!items.length) return null;
  return (
    <ul className="space-y-2">
      {items.map((f, i) => (
        <li key={i} className="xl:flex xl:items-baseline xl:justify-between xl:gap-4">
          <span className="block text-xs text-warm-charcoal/60">
            {f.name}
            {/* Same name, several prices: only the note says which is which (a grade, a level) */}
            {f.notes && items.some((o) => o !== f && o.name === f.name) && ` (${f.notes})`}
          </span>
          <span className="xl:shrink-0">
            {formatCurrency(f.amount_thb)}{" "}
            <span className="inline-block text-xs text-warm-charcoal/60">{FREQUENCY_LABELS[f.frequency ?? ""] ?? "ไม่ระบุรอบจ่าย"}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function buildGroups(grade: number | null): { title: string; rows: Row[] }[] {
  const pin = loadSavedPin();
  const parentRows = (group: ParentInfoGroup) =>
    PARENT_INFO_GROUPS[group].fields.map(([, label]): Row => ({
      label,
      from: "web",
      cell: (c) => parentInfoRows(webOf(c)?.parent_info, group).find((r) => r.label === label)?.text ?? null,
    }));
  return [
    {
      title: PARENT_INFO_GROUPS.basics.title,
      rows: [
        {
          label: "หลักสูตร",
          // "IB" is enough here: the full name is too long for a phone's column
          cell: ({ school: s }) =>
            s.curricula?.length
              ? s.curricula.map((c) => c.replace(" (International Baccalaureate)", "")).join(", ")
              : curriculumLabel(s.curriculum),
        },
        { label: "ระดับชั้น", cell: (c) => c.school.grades },
        { label: "ที่ตั้ง", cell: (c) => c.school.location },
        {
          label: "ระยะทางจากหมุดของคุณ",
          cell: ({ school: s }) =>
            pin && s.coords ? (
              <>
                {s.coords.precision === "Approximate" && "ประมาณ "}
                {distanceKm(pin.point, s.coords).toFixed(1)} กม.
                <p className={note}>วัดเป็นเส้นตรง</p>
              </>
            ) : null,
        },
        { label: "ปีที่ก่อตั้ง", cell: (c) => (c.detail?.founded.startsWith("พ.ศ.") ? c.detail.founded : null) },
        { label: "จำนวนนักเรียน", cell: (c) => (c.school.studentCount ? `${baht(c.school.studentCount)} คน` : null) },
        { label: "จำนวนครู", cell: (c) => (c.school.teacherCount ? `${baht(c.school.teacherCount)} คน` : null) },
        {
          label: "นักเรียนต่อครู 1 คน",
          cell: (c) => (c.detail?.studentTeacherRatio ? `${Number(c.detail.studentTeacherRatio)} คน` : null),
        },
        // Only a yes is known: the column is false for schools nobody has checked
        { label: "หอพัก", cell: (c) => (c.school.isBoarding ? "มี" : null) },
      ],
    },
    {
      title: "ค่าใช้จ่าย",
      rows: [
        { label: TUITION_ROW, from: "fees", cell: (c) => tuitionCell(c, grade) },
        { label: "ค่าสมัคร", from: "fees", cell: (c) => pickCell(findAdmissionFees(feesOf(c)).application) },
        { label: "ค่าแรกเข้า", from: "fees", cell: (c) => pickCell(findAdmissionFees(feesOf(c)).entrance) },
        { label: "เงินมัดจำ", from: "fees", cell: (c) => depositCell(feesOf(c)) },
        { label: "ค่าใช้จ่ายอื่น", from: "fees", cell: (c) => otherFeesCell(feesOf(c)) },
        ...parentRows("fees"),
      ],
    },
    {
      title: "การเรียนและการรับรอง",
      rows: [
        ...parentRows("basics"),
        ...parentRows("learning"),
        {
          label: "โปรแกรมเด่น",
          from: "web",
          cell: (c) => {
            const programs = webOf(c)?.signature_programs;
            return programs?.length ? (
              <ul className="space-y-1.5">
                {programs.map((p) => (
                  <li key={p.name}>
                    {p.name}
                    <span className="block text-xs text-warm-charcoal/60">{programCategoryLabel(p.category)}</span>
                  </li>
                ))}
              </ul>
            ) : null;
          },
        },
        {
          label: "การรับรองมาตรฐาน",
          cell: (c) =>
            explainAccreditations(c.detail?.accreditation ?? [])
              .map((a) => (a.candidate ? `${a.label} (อยู่ระหว่างขอรับรอง)` : a.label))
              .join(", ") || null,
        },
        { label: "สมาชิก ISAT", cell: (c) => (c.school.isIsatMember ? "เป็นสมาชิก" : "ไม่ได้เป็นสมาชิก") },
      ],
    },
    {
      title: "ชีวิตในโรงเรียน",
      rows: [
        { label: "สิ่งอำนวยความสะดวก", from: "web", cell: (c) => webOf(c)?.facilities?.join(", ") || null },
        ...parentRows("life"),
      ],
    },
    { title: PARENT_INFO_GROUPS.admission.title, rows: parentRows("admission") },
    {
      title: "ความปลอดภัย",
      rows: SAFETY_ITEMS.map(({ key, label }): Row => ({
        label,
        from: "web",
        cell: (c) =>
          webOf(c)?.safety?.[key] === true ? (
            <>
              <Check className="mr-1 inline size-4 text-warm-bronze" aria-hidden /> มี
            </>
          ) : null,
      })),
    },
    {
      title: "ที่มาของข้อมูล",
      rows: [
        {
          label: "เก็บจากเว็บโรงเรียนเมื่อ",
          from: "web",
          cell: (c) => formatThaiDate(webOf(c)?.website?.collected_at),
        },
        {
          label: "เว็บไซต์โรงเรียน",
          cell: (c) =>
            c.detail?.website ? (
              <a
                href={c.detail.website}
                target="_blank"
                rel="noopener noreferrer"
                className="break-all font-semibold text-warm-bronze hover:underline"
              >
                {c.detail.website.replace(/^https?:\/\/(www\.)?/i, "").split("/")[0]}{" "}
                <ExternalLink className="inline size-3.5" aria-hidden />
              </a>
            ) : null,
        },
      ],
    },
  ];
}

/** Search box that adds one school; Thai or English name, or the OPEC code */
function SchoolPicker({ schools, onAdd }: { schools: School[]; onAdd: (id: number) => void }) {
  return (
    <Combobox.Root<School>
      items={schools}
      value={null}
      onValueChange={(s) => s && onAdd(s.id)}
      itemToStringLabel={(s) => schoolNames(s).primary}
      filter={(s, query) =>
        `${s.nameTh ?? ""} ${s.name} ${s.schoolCode ?? ""}`.toLowerCase().includes(query.trim().toLowerCase())
      }
      limit={50}
      autoHighlight
    >
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-warm-charcoal/45" aria-hidden />
        <Combobox.Input
          aria-label="เพิ่มโรงเรียน"
          placeholder="พิมพ์ชื่อเพื่อเพิ่มโรงเรียน"
          className="w-full rounded-xl border border-warm-accent bg-white py-2.5 pl-9 pr-3 text-sm font-normal text-warm-charcoal placeholder:text-warm-charcoal/45 focus:border-warm-bronze focus:outline-none focus:ring-2 focus:ring-warm-bronze/30"
        />
      </div>
      <Combobox.Portal>
        <Combobox.Positioner sideOffset={4} align="start" className="z-50">
          <Combobox.Popup className="max-h-[min(var(--available-height),20rem)] w-[max(var(--anchor-width),17rem)] max-w-(--available-width) overflow-y-auto rounded-xl border border-warm-accent bg-warm-cream p-1 shadow-xl">
            <Combobox.Empty className="px-3 py-2 text-sm text-warm-charcoal/60 empty:hidden">ไม่พบโรงเรียนนี้</Combobox.Empty>
            <Combobox.List>
              {(s: School) => (
                <Combobox.Item
                  key={s.id}
                  value={s}
                  className="cursor-pointer rounded-lg px-3 py-2 text-sm text-warm-charcoal outline-none select-none data-highlighted:bg-warm-accent/60"
                >
                  {schoolNames(s).primary}
                  <span className="block text-xs text-warm-charcoal/60">{schoolNames(s).secondary ?? s.location}</span>
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}

interface ComparePageProps {
  compareIds: number[];
  /** COMPARE_GRADES value the tuition row shows; null = every grade */
  grade: number | null;
  onGradeChange: (grade: number | null) => void;
  schools: School[];
  loadState: "loading" | "ready" | "error";
  /** Schools in the link that are no longer listed */
  missingCount: number;
  onToggle: (id: number) => void;
  onHome: () => void;
  onSchoolClick: (id: number) => void;
  onOpenCalculator: (id: number) => void;
}

export function ComparePage({
  compareIds,
  grade,
  onGradeChange,
  schools,
  loadState,
  missingCount,
  onToggle,
  onHome,
  onSchoolClick,
  onOpenCalculator,
}: ComparePageProps) {
  const [fees, setFees] = useState<Load<ScrapedSchoolData[]>>({ state: "loading" });
  const [details, setDetails] = useState<Record<number, SchoolDetail | undefined>>({});
  const [web, setWeb] = useState<Record<string, Load<SchoolSources | null>>>({});
  const requested = useRef(new Set<string>());
  const [attempt, setAttempt] = useState(0);
  const content = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const [imageState, setImageState] = useState<"idle" | "working" | "error">("idle");

  // In the order they were picked, not the list's order
  const selected = compareIds.flatMap((id) => schools.find((s) => s.id === id) ?? []);
  const codes = selected.flatMap((s) => s.schoolCode ?? []).join(",");

  useEffect(() => {
    setFees({ state: "loading" });
    getPublishedFees()
      .then((data) => setFees({ state: "ready", data }))
      .catch(() => setFees({ state: "error" }));
  }, [attempt]);

  useEffect(() => {
    for (const id of compareIds) getSchoolDetail(id).then((d) => setDetails((p) => ({ ...p, [id]: d }))).catch(() => {});
  }, [compareIds]);

  // Each school's web data is asked for once; a failed one can be asked for again
  useEffect(() => {
    for (const code of codes ? codes.split(",") : []) {
      if (requested.current.has(code)) continue;
      requested.current.add(code);
      setWeb((p) => ({ ...p, [code]: { state: "loading" } }));
      getSchoolSources(code)
        .then((data) => setWeb((p) => ({ ...p, [code]: { state: "ready", data } })))
        .catch(() => {
          requested.current.delete(code);
          setWeb((p) => ({ ...p, [code]: { state: "error" } }));
        });
    }
  }, [codes, attempt]);

  const columns: Column[] = selected.map((school) => ({
    school,
    detail: details[school.id],
    fees:
      fees.state === "ready"
        ? { state: "ready", data: fees.data.find((f) => f.school_code && f.school_code === school.schoolCode) ?? null }
        : fees,
    web: school.schoolCode ? web[school.schoolCode] ?? { state: "loading" } : { state: "ready", data: null },
  }));

  const allReady = columns.every((c) => c.fees.state === "ready" && c.web.state === "ready");
  const failed = columns.some((c) => c.fees.state === "error" || c.web.state === "error");

  // A row nobody has data for is left out, once every school has answered
  const groups = buildGroups(grade)
    .map((g) => ({
      ...g,
      rows: g.rows
        .map((r) => ({
          label: r.label,
          cells: columns.map((c) => {
            const state = r.from ? c[r.from].state : "ready";
            const content = state === "ready" ? r.cell(c) : null;
            return { id: c.school.id, state, content };
          }),
        }))
        .filter((r) => r.cells.some((c) => c.state !== "ready" || c.content !== null)),
    }))
    .filter((g) => g.rows.length > 0);

  const picker = (
    <SchoolPicker
      key={compareIds.join()} // empties the box after a pick
      schools={schools.filter((s) => !compareIds.includes(s.id))}
      onAdd={onToggle}
    />
  );
  const canAdd = selected.length < MAX_COMPARE;

  const shareLink = async () => {
    // The address bar already names the schools and the grade
    if (!(await copyLink(location.href))) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };
  const shareImage = async () => {
    if (!content.current) return;
    setImageState("working");
    try {
      const png = await elementToPng(content.current, `Skoolly · บันทึกเมื่อ ${formatBackendTime(new Date().toISOString())}`);
      await saveImage(png, `skoolly-${selected.map((s) => s.initials).join("-")}.png`);
      setImageState("idle");
    } catch (e) {
      console.error("compare image failed", e);
      setImageState("error");
    }
  };

  const toolButton = "inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-warm-accent bg-white px-3.5 py-2.5 text-sm font-semibold hover:border-warm-bronze hover:text-warm-bronze disabled:pointer-events-none disabled:opacity-60 max-sm:flex-1";
  // On a phone each row is a flex line: its name on top, the schools side by side below, so all of them fit
  const line = "max-sm:flex max-sm:flex-wrap";
  const labelCell = "text-left text-xs font-semibold text-warm-charcoal/70 max-sm:w-full sm:border-r sm:border-warm-accent/60 sm:bg-warm-cream sm:px-4";
  const schoolCell = "min-w-0 break-words px-2.5 max-sm:flex-1 max-sm:not-first-of-type:border-l max-sm:border-warm-accent/40 sm:px-4";

  return (
    <div className="min-h-screen bg-warm-bg pb-16 font-sans text-warm-charcoal">
      <div className="border-b border-warm-accent/50 bg-warm-cream/50">
        <div className="mx-auto flex max-w-7xl items-center gap-2 px-4 py-4 text-xs font-medium text-warm-charcoal/60 sm:px-6">
          <button onClick={onHome} className="cursor-pointer transition-colors hover:text-warm-bronze">หน้าแรก</button>
          <ChevronRight className="size-3.5" aria-hidden />
          <span className="font-semibold text-warm-charcoal">เปรียบเทียบโรงเรียน</span>
        </div>
      </div>

      <div ref={content} className="mx-auto max-w-7xl px-4 pt-8 sm:px-6">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">เปรียบเทียบโรงเรียน</h1>
            <p data-no-image className="mt-2 text-sm text-warm-charcoal/60">เลือกแล้ว {selected.length} จาก {MAX_COMPARE} แห่ง</p>
          </div>
          {selected.length > 0 && (
            <div data-no-image className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <button type="button" onClick={shareLink} className={toolButton}>
                <Share2 className="size-4" aria-hidden /> <span aria-live="polite">{copied ? "คัดลอกลิงก์แล้ว" : "แชร์ลิงก์"}</span>
              </button>
              {/* Waits for every school's data: a picture can't fill in later */}
              <button type="button" onClick={shareImage} disabled={!allReady || imageState === "working"} className={toolButton}>
                <Download className="size-4" aria-hidden /> {imageState === "working" ? "กำลังสร้างรูป…" : "บันทึกเป็นรูป"}
              </button>
              {canAdd && <div className="w-full sm:w-72">{picker}</div>}
            </div>
          )}
        </div>

        {imageState === "error" && (
          <p data-no-image role="alert" className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
            สร้างรูปไม่สำเร็จ ลองกดอีกครั้ง
          </p>
        )}
        {missingCount > 0 && (
          <p data-no-image role="status" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            มี {missingCount} โรงเรียนที่ไม่อยู่ในระบบแล้ว จึงนำออกจากตาราง
          </p>
        )}
        {failed && (
          <p role="alert" className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
            โหลดข้อมูลบางส่วนไม่สำเร็จ{" "}
            <button onClick={() => setAttempt((n) => n + 1)} className="cursor-pointer font-bold underline">ลองใหม่</button>
          </p>
        )}

        {loadState !== "ready" ? (
          <p className="py-24 text-center text-sm text-warm-charcoal/60">
            {loadState === "loading" ? "กำลังโหลดข้อมูลโรงเรียน…" : "โหลดข้อมูลโรงเรียนไม่สำเร็จ"}
          </p>
        ) : selected.length === 0 ? (
          <div className="rounded-2xl border border-warm-accent bg-warm-cream px-6 py-14 text-center">
            <p className="font-semibold">เลือกโรงเรียนที่อยากเทียบ ได้สูงสุด {MAX_COMPARE} แห่ง</p>
            <div className="mx-auto mt-5 max-w-sm text-left">{picker}</div>
            <button onClick={onHome} className="mt-5 cursor-pointer text-sm font-semibold text-warm-bronze hover:underline">
              ดูรายชื่อโรงเรียนทั้งหมด
            </button>
          </div>
        ) : (
          // clip, not hidden or auto: those would stop the school names from sticking under the menu bar
          <div className="overflow-clip rounded-2xl border border-warm-accent bg-white">
            {/* The roles are spelled out because a flex row stops being a table row to a screen reader */}
            <table role="table" className="w-full table-fixed border-separate border-spacing-0 text-sm max-sm:block">
              <thead role="rowgroup" className="sticky top-20 z-20 max-sm:block">
                <tr role="row" className={line}>
                  <td role="cell" className="w-44 border-b border-r border-warm-accent/60 bg-warm-cream max-sm:hidden" />
                  {columns.map(({ school: s }) => (
                    <th
                      key={s.id}
                      role="columnheader"
                      scope="col"
                      className={`${schoolCell} border-b border-warm-accent bg-warm-cream py-3 text-left align-top`}
                    >
                      <div className="flex items-start gap-3 max-sm:gap-1">
                        {/* One tone for all: the usual two make one school look picked */}
                        <SchoolMonogram
                          initials={s.initials}
                          className="hidden size-11 rounded-xl border border-warm-accent bg-warm-card text-sm text-warm-charcoal lg:flex"
                        />
                        <div className="min-w-0 flex-1">
                          <button onClick={() => onSchoolClick(s.id)} className="cursor-pointer text-left font-bold leading-snug hover:text-warm-bronze max-sm:text-xs">
                            {schoolNames(s).primary}
                          </button>
                          {schoolNames(s).secondary && (
                            <p className="mt-0.5 text-xs font-normal text-warm-charcoal/60 max-sm:hidden">{schoolNames(s).secondary}</p>
                          )}
                        </div>
                        <button
                          data-no-image
                          onClick={() => onToggle(s.id)}
                          aria-label={`เอา ${schoolNames(s).primary} ออก`}
                          title="เอาออก"
                          className="-mr-1.5 -mt-1 shrink-0 cursor-pointer rounded-full p-1.5 text-warm-charcoal/50 hover:bg-warm-accent/60 hover:text-warm-charcoal"
                        >
                          <X className="size-4" />
                        </button>
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              {groups.map((g) => (
                <tbody key={g.title} role="rowgroup" className="max-sm:block">
                  <tr role="row" className={line}>
                    <th role="rowheader" scope="rowgroup" colSpan={columns.length + 1} className="bg-warm-card px-2.5 py-2 text-left text-xs font-bold max-sm:w-full sm:px-4">
                      {g.title}
                    </th>
                  </tr>
                  {g.rows.map((r) => (
                    <tr key={r.label} role="row" className={`${line} align-baseline`}>
                      <th role="rowheader" scope="row" className={`${labelCell} px-2.5 max-sm:pb-1 max-sm:pt-3 sm:border-b sm:py-3`}>
                        {r.label}
                        {r.label === TUITION_ROW && (
                          <select
                            aria-label="ค่าเทอมของชั้น"
                            value={grade ?? ""}
                            onChange={(e) => onGradeChange(e.target.value === "" ? null : Number(e.target.value))}
                            className="cursor-pointer rounded-lg border border-warm-accent bg-white px-2 py-2 text-sm font-normal text-warm-charcoal focus:border-warm-bronze focus:outline-none focus:ring-2 focus:ring-warm-bronze/30 max-sm:ml-3 sm:mt-2 sm:block sm:w-full"
                          >
                            <option value="">ทุกระดับชั้น</option>
                            {COMPARE_GRADES.map((o) => (
                              <option key={o.value} value={o.value}>{o.label}</option>
                            ))}
                          </select>
                        )}
                      </th>
                      {r.cells.map((c) => (
                        <td key={c.id} role="cell" className={`${schoolCell} border-b border-warm-accent/40 leading-relaxed max-sm:pb-3 max-sm:pt-1 max-sm:text-[13px] sm:py-3`}>
                          {c.state === "loading" ? (
                            <span className="inline-block h-4 w-20 max-w-full animate-pulse rounded bg-warm-accent/60"><span className="sr-only">กำลังโหลด</span></span>
                          ) : c.state === "error" ? (
                            <span className="text-warm-charcoal/50">โหลดไม่สำเร็จ</span>
                          ) : (
                            c.content ?? <span className="text-warm-charcoal/50">ไม่ระบุ</span>
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              ))}
              <tbody data-no-image role="rowgroup" className="max-sm:block">
                <tr role="row" className={line}>
                  <th role="rowheader" scope="row" className={`${labelCell} max-sm:sr-only sm:py-4`}>ดูต่อ</th>
                  {columns.map(({ school: s }) => (
                    <td key={s.id} role="cell" className={`${schoolCell} py-4`}>
                      <div className="flex flex-wrap gap-2">
                        <button onClick={() => onSchoolClick(s.id)} className="cursor-pointer rounded-full border border-warm-accent px-3.5 py-2 text-xs font-bold hover:border-warm-bronze hover:text-warm-bronze max-sm:w-full max-sm:px-1">
                          รายละเอียด
                        </button>
                        <button onClick={() => onOpenCalculator(s.id)} className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-full bg-warm-charcoal px-3.5 py-2 text-xs font-bold text-white hover:bg-warm-charcoal/90 max-sm:w-full max-sm:px-1">
                          <Calculator className="size-3.5 max-sm:hidden" aria-hidden /> คำนวณค่าใช้จ่าย
                        </button>
                      </div>
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
        )}

        {selected.length > 0 && (
          <p className="mt-4 text-xs leading-relaxed text-warm-charcoal/60">
            “ไม่ระบุ” หมายถึงระบบไม่พบข้อมูล ไม่ได้แปลว่าโรงเรียนไม่มี ค่าเทอมแต่ละแห่งอาจเป็นคนละปีการศึกษา ควรสอบถามโรงเรียนก่อนตัดสินใจ
          </p>
        )}
      </div>
    </div>
  );
}
