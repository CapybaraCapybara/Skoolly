import { useEffect, useRef, useState, type ReactNode } from "react";
import { Combobox } from "@base-ui/react/combobox";
import { Calculator, Check, ChevronRight, ExternalLink, Search, X } from "lucide-react";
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
  getSchoolAvailableAddons,
  tuitionForGrade,
  type FeePick,
  type ScrapedSchoolData,
} from "@/lib/calculatorUtils";
import { baht, feeYearText } from "@/lib/format";
import { distanceKm } from "@/lib/geo";
import { explainAccreditations } from "@/lib/highlights";
import { curriculumLabel, FREQUENCY_LABELS, parentInfoRows, schoolNames } from "@/lib/labels";
import { loadSavedPin } from "@/lib/mapPin";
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

const OTHER_FEES_SHOWN = 4;

const feesOf = (c: Column) => (c.fees.state === "ready" ? c.fees.data : null);
const webOf = (c: Column) => (c.web.state === "ready" ? c.web.data : null);
const range = (min: number, max: number) =>
  min === max ? formatCurrency(min) : `${formatCurrency(min)} – ${formatCurrency(max)}`;
const note = "mt-1 text-xs leading-relaxed text-warm-charcoal/60";

function FeeYear({ year, collectedAt }: { year?: string | null; collectedAt?: string | null }) {
  const y = feeYearText(year, collectedAt);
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
          <p className="text-base font-bold text-warm-charcoal">{range(t.min, t.max)}</p>
        )}
        {t.labels.length > 0 && <p className={note}>{t.labels.join(", ")}</p>}
        {t.unmatched && <p className={note}>แยกรายชั้นไม่ได้ จึงแสดงทั้งโรงเรียน</p>}
        <FeeYear year={fees.fee_academic_year} collectedAt={fees.collected_at} />
      </>
    );
  }
  // A site that gives per-term fees and never says how many terms: no yearly price to show
  const website = webOf(c)?.website;
  const perTerm = (website?.per_term_fees ?? []).map((f) => f.per_term);
  if (!perTerm.length) return null;
  return (
    <>
      <p className="text-base font-bold text-warm-charcoal">
        {range(Math.min(...perTerm), Math.max(...perTerm))} <span className="text-xs font-medium">/ เทอม</span>
      </p>
      <p className={note}>ทั้งโรงเรียน เว็บไซต์ไม่ได้บอกจำนวนเทอมต่อปี</p>
      <FeeYear year={website?.fee_academic_year} collectedAt={website?.collected_at} />
    </>
  );
}

function pickCell(pick: FeePick): ReactNode {
  if (pick === "by_grade") return "ขึ้นกับชั้น";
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

function otherFeesCell(fees: ScrapedSchoolData | null): ReactNode {
  const items = getSchoolAvailableAddons(fees ?? undefined);
  if (!items.length) return null;
  const list = (part: typeof items) => (
    <ul className="space-y-2">
      {part.map((f) => (
        <li key={f.index}>
          <span className="block text-xs text-warm-charcoal/60">{f.name}</span>
          {formatCurrency(f.amount_thb)}{" "}
          <span className="text-xs text-warm-charcoal/60">{FREQUENCY_LABELS[f.frequency ?? ""] ?? "ไม่ระบุรอบจ่าย"}</span>
        </li>
      ))}
    </ul>
  );
  const rest = items.slice(OTHER_FEES_SHOWN);
  return (
    <>
      {list(items.slice(0, OTHER_FEES_SHOWN))}
      {rest.length > 0 && (
        <details className="mt-2">
          <summary className="mb-2 cursor-pointer text-xs font-semibold text-warm-bronze">ดูอีก {rest.length} รายการ</summary>
          {list(rest)}
        </details>
      )}
    </>
  );
}

function buildGroups(grade: number | null): { title: string; rows: Row[] }[] {
  const pin = loadSavedPin();
  const basics = (label: string): Row => ({
    label,
    from: "web",
    cell: (c) => parentInfoRows(webOf(c)?.parent_info, "basics").find((r) => r.label === label)?.text ?? null,
  });
  return [
    {
      title: "ค่าใช้จ่าย",
      rows: [
        { label: "ค่าเทอมต่อปี", from: "fees", cell: (c) => tuitionCell(c, grade) },
        { label: "ค่าสมัคร", from: "fees", cell: (c) => pickCell(findAdmissionFees(feesOf(c)).application) },
        { label: "ค่าแรกเข้า", from: "fees", cell: (c) => pickCell(findAdmissionFees(feesOf(c)).entrance) },
        { label: "เงินมัดจำ", from: "fees", cell: (c) => depositCell(feesOf(c)) },
        { label: "ค่าใช้จ่ายอื่น", from: "fees", cell: (c) => otherFeesCell(feesOf(c)) },
      ],
    },
    {
      title: "การเรียน",
      rows: [
        {
          label: "หลักสูตร",
          cell: ({ school: s }) => (s.curricula?.length ? s.curricula.join(", ") : curriculumLabel(s.curriculum)),
        },
        { label: "ระดับชั้น", cell: (c) => c.school.grades },
        basics("ภาษาที่ใช้สอน"),
        basics("ขนาดห้องเรียน"),
        {
          label: "การรับรองมาตรฐาน",
          cell: (c) =>
            explainAccreditations(c.detail?.accreditation ?? [])
              .map((a) => (a.candidate ? `${a.label} (อยู่ระหว่างขอรับรอง)` : a.label))
              .join(", ") || null,
        },
      ],
    },
    {
      title: "โรงเรียน",
      rows: [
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
        { label: "จำนวนนักเรียน", cell: (c) => (c.school.studentCount ? `${baht(c.school.studentCount)} คน` : null) },
        {
          label: "นักเรียนต่อครู 1 คน",
          cell: (c) => (c.detail?.studentTeacherRatio ? `${c.detail.studentTeacherRatio} คน` : null),
        },
        // Only a yes is known: the column is false for schools nobody has checked
        { label: "หอพัก", cell: (c) => (c.school.isBoarding ? "มี" : null) },
        { label: "ปีที่ก่อตั้ง", cell: (c) => (/^\d+$/.test(c.detail?.founded ?? "") ? c.detail!.founded : null) },
      ],
    },
    {
      title: "ความปลอดภัย",
      rows: SAFETY_ITEMS.map(({ key, label }): Row => ({
        label,
        from: "web",
        cell: (c) =>
          webOf(c)?.safety?.[key] === true ? (
            <span className="inline-flex items-center gap-1.5">
              <Check className="size-4 text-warm-bronze" aria-hidden /> มี
            </span>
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
                className="inline-flex items-center gap-1 font-semibold text-warm-bronze hover:underline"
              >
                เปิดเว็บไซต์ <ExternalLink className="size-3.5" aria-hidden />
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
          placeholder="พิมพ์ชื่อโรงเรียน"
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
  schools,
  loadState,
  missingCount,
  onToggle,
  onHome,
  onSchoolClick,
  onOpenCalculator,
}: ComparePageProps) {
  const [grade, setGrade] = useState<number | null>(null);
  const [fees, setFees] = useState<Load<ScrapedSchoolData[]>>({ state: "loading" });
  const [details, setDetails] = useState<Record<number, SchoolDetail | undefined>>({});
  const [web, setWeb] = useState<Record<string, Load<SchoolSources | null>>>({});
  const requested = useRef(new Set<string>());
  const [attempt, setAttempt] = useState(0);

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
  const labelCell = "sticky left-0 z-10 w-28 min-w-28 border-r border-warm-accent/60 bg-warm-cream px-3 text-left sm:w-44 sm:min-w-44 sm:px-4";

  return (
    <div className="min-h-screen bg-warm-bg pb-16 font-sans text-warm-charcoal">
      <div className="border-b border-warm-accent/50 bg-warm-cream/50">
        <div className="mx-auto flex max-w-7xl items-center gap-2 px-4 py-4 text-xs font-medium text-warm-charcoal/60 sm:px-6">
          <button onClick={onHome} className="cursor-pointer transition-colors hover:text-warm-bronze">หน้าแรก</button>
          <ChevronRight className="size-3.5" aria-hidden />
          <span className="font-semibold text-warm-charcoal">เปรียบเทียบโรงเรียน</span>
        </div>
      </div>

      <div className="mx-auto max-w-7xl px-4 pt-8 sm:px-6">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">เปรียบเทียบโรงเรียน</h1>
            <p className="mt-2 text-sm text-warm-charcoal/60">เลือกแล้ว {selected.length} จาก {MAX_COMPARE} แห่ง</p>
          </div>
          {selected.length > 0 && (
            <label className="text-xs font-bold text-warm-charcoal/60">
              ค่าเทอมของชั้น
              <select
                value={grade ?? ""}
                onChange={(e) => setGrade(e.target.value === "" ? null : Number(e.target.value))}
                className="mt-1.5 block w-48 cursor-pointer rounded-xl border border-warm-accent bg-white px-3 py-2.5 text-sm font-normal text-warm-charcoal focus:border-warm-bronze focus:outline-none focus:ring-2 focus:ring-warm-bronze/30"
              >
                <option value="">ทุกระดับชั้น</option>
                {COMPARE_GRADES.map((g) => (
                  <option key={g.value} value={g.value}>{g.label}</option>
                ))}
              </select>
            </label>
          )}
        </div>

        {missingCount > 0 && (
          <p role="status" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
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
          // Scrolls inside its own box, so the school names and the row names both stay in view
          <div className="max-h-[85vh] overflow-auto rounded-2xl border border-warm-accent bg-white">
            <table className="w-full border-separate border-spacing-0 text-sm">
              <thead>
                <tr>
                  <th scope="col" className={`${labelCell} top-0 z-30 border-b py-4 text-xs font-bold text-warm-charcoal/60`}>โรงเรียน</th>
                  {columns.map(({ school: s }) => (
                    <th key={s.id} scope="col" className="sticky top-0 z-20 min-w-44 border-b border-warm-accent/60 bg-warm-cream p-3 text-left align-top sm:min-w-56 sm:p-4">
                      <div className="flex items-start gap-3">
                        <SchoolMonogram initials={s.initials} className="hidden size-11 rounded-xl text-sm sm:flex" />
                        <div className="min-w-0 flex-1">
                          <button onClick={() => onSchoolClick(s.id)} className="cursor-pointer text-left font-bold leading-snug hover:text-warm-bronze">
                            {schoolNames(s).primary}
                          </button>
                          {schoolNames(s).secondary && (
                            <p className="mt-0.5 text-xs font-normal text-warm-charcoal/60">{schoolNames(s).secondary}</p>
                          )}
                        </div>
                        <button
                          onClick={() => onToggle(s.id)}
                          aria-label={`เอา ${schoolNames(s).primary} ออก`}
                          title="เอาออก"
                          className="-mr-1 -mt-1 shrink-0 cursor-pointer rounded-full p-1.5 text-warm-charcoal/50 hover:bg-warm-accent/60 hover:text-warm-charcoal"
                        >
                          <X className="size-4" />
                        </button>
                      </div>
                    </th>
                  ))}
                  {canAdd && (
                    <th scope="col" className="sticky top-0 z-20 w-64 min-w-56 border-b border-warm-accent/60 bg-warm-cream p-3 text-left align-top sm:p-4">
                      <span className="mb-1.5 block text-xs font-bold text-warm-charcoal/60">เพิ่มโรงเรียน</span>
                      {picker}
                    </th>
                  )}
                </tr>
              </thead>
              {groups.map((g) => (
                <tbody key={g.title}>
                  <tr>
                    <th scope="rowgroup" colSpan={columns.length + 1 + (canAdd ? 1 : 0)} className="bg-warm-card p-0 text-left">
                      <span className="sticky left-0 inline-block px-3 py-2 text-xs font-bold sm:px-4">{g.title}</span>
                    </th>
                  </tr>
                  {g.rows.map((r) => (
                    <tr key={r.label}>
                      <th scope="row" className={`${labelCell} border-b py-3 align-top text-xs font-semibold text-warm-charcoal/70`}>{r.label}</th>
                      {r.cells.map((c) => (
                        <td key={c.id} className="border-b border-warm-accent/40 px-3 py-3 align-top leading-relaxed sm:px-4">
                          {c.state === "loading" ? (
                            <span className="block h-4 w-20 animate-pulse rounded bg-warm-accent/60"><span className="sr-only">กำลังโหลด</span></span>
                          ) : c.state === "error" ? (
                            <span className="text-warm-charcoal/50">โหลดไม่สำเร็จ</span>
                          ) : (
                            c.content ?? <span className="text-warm-charcoal/50">ไม่ระบุ</span>
                          )}
                        </td>
                      ))}
                      {canAdd && <td className="border-b border-warm-accent/40" />}
                    </tr>
                  ))}
                </tbody>
              ))}
              <tbody>
                <tr>
                  <th scope="row" className={`${labelCell} py-4 text-xs font-semibold text-warm-charcoal/70`}>ดูต่อ</th>
                  {columns.map(({ school: s }) => (
                    <td key={s.id} className="px-3 py-4 sm:px-4">
                      <div className="flex flex-wrap gap-2">
                        <button onClick={() => onSchoolClick(s.id)} className="cursor-pointer rounded-full border border-warm-accent px-3.5 py-2 text-xs font-bold hover:border-warm-bronze hover:text-warm-bronze">
                          รายละเอียด
                        </button>
                        <button onClick={() => onOpenCalculator(s.id)} className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-warm-charcoal px-3.5 py-2 text-xs font-bold text-white hover:bg-warm-charcoal/90">
                          <Calculator className="size-3.5" aria-hidden /> คำนวณค่าใช้จ่าย
                        </button>
                      </div>
                    </td>
                  ))}
                  {canAdd && <td />}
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
