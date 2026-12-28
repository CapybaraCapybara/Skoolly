import { baht } from "@/lib/format";
/**
 * lib/calculatorUtils.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Deterministic calculation engine for international school costs in Thailand.
 * Fees come from each school's published version in the database (api/feesApi.ts).
 * 
 * 100% Mathematical & formula-based — Zero AI dependencies.
 */

export interface ScrapedTuitionGrade {
  grade_level: string;
  order_start?: number | null;
  order_end?: number | null;
  display_name?: string | null;
  level_code?: string | null;
  annual_thb: number;
  semester_thb?: number | null;
  notes?: string;
}

export type FeeFrequency =
  | "once"
  | "per_year"
  | "per_semester"
  | "per_term"
  | "per_month"
  | "conditional"
  | "unknown";

export interface ScrapedHiddenCost {
  name: string;
  amount_thb: number;
  /** school_data.fee_frequency; "unknown" or missing falls back to reading the notes */
  frequency?: FeeFrequency | null;
  notes?: string;
}

export interface ScrapedSchoolData {
  school_name: string;
  /** Searched too: school_name is the English one whenever there is one */
  school_name_th?: string | null;
  /** OPEC school code, used to open the calculator on a school chosen elsewhere */
  school_code?: string | null;
  homepage_url?: string;
  status?: string;
  page_scraped?: string;
  curriculum?: string;
  tuition_found?: boolean;
  tuition_by_grade: ScrapedTuitionGrade[];
  hidden_costs: ScrapedHiddenCost[];
  tuition_min_thb?: number | null;
  tuition_max_thb?: number | null;
  /** The academic year the school's page gives for these fees, e.g. "2026/27"; null when it doesn't say */
  fee_academic_year?: string | null;
  /** When the scraper read the school's fee page */
  collected_at?: string | null;
}

export interface CalculatorState {
  startingGradeIndex: number;
  durationYears: number;
  // Selected add-ons, as indexes into the school's hidden_costs (names repeat across grades)
  selectedAddonIndexes: number[];
  // Child / Sibling status
  childTier: "first_child" | "second_child";
}

export interface FeeItemBreakdown {
  category: "One-Time Mandatory" | "Annual Tuition" | "Selected Campus Add-on";
  name: string;
  unitAmountTHB: number;
  totalAmountTHB: number;
  isOneTime: boolean;
  notes?: string;
  /** Admission fee with no single amount: several rows by grade, or none published */
  amountUnknown?: "by_grade" | "missing";
  /** Deposits only. "yes": the school pays it back, shown but outside the totals; "unknown": counted, labelled */
  refund?: "yes" | "no" | "unknown";
}

export interface YearlyScheduleRow {
  yearNumber: number;
  gradeLabel: string;
  displayName?: string;
  tuitionTHB: number;
  oneTimeTHB: number;
  addonsTHB: number;
  totalTHB: number;
}

export interface CalculationResult {
  totalJourneyCostTHB: number;
  year1CostTHB: number;
  averageAnnualCostTHB: number;
  monthlyEquivalentTHB: number;
  oneTimeTotalTHB: number;
  totalTuitionTHB: number;
  totalAddonsTHB: number;
  lineItems: FeeItemBreakdown[];
  yearlySchedule: YearlyScheduleRow[];
  /** Paid at entry and given back on leaving: outside every total above */
  refundableDepositTHB: number;
}

/** Every fee is published in baht, so the calculator shows baht only */
export function formatCurrency(amountTHB: number): string {
  return `฿${baht(typeof amountTHB === "number" && !isNaN(amountTHB) ? amountTHB : 0)}`;
}

/**
 * Grades with a published annual tuition. A grade without one is left out rather than
 * given a made-up price, so it cannot be picked in the calculator.
 */
export function getSchoolGrades(school?: ScrapedSchoolData): ScrapedTuitionGrade[] {
  return (school?.tuition_by_grade ?? []).filter((g) => typeof g.annual_thb === "number" && g.annual_thb > 0);
}

/** False when the back end couldn't put the school's rows on the grade scale (grade_years.py): a row may cover several
 * years or be one of several options, so only one year can be priced */
export const yearsKnown = (grades: ScrapedTuitionGrade[]) => grades.every((g) => g.order_start != null);

/** Grades to compare schools by. `value` is order_start on the back end's 0-16 scale (grade_years.py), where
 * 0 and 1 are both เตรียมอนุบาล */
export const COMPARE_GRADES = Array.from({ length: 16 }, (_, i) => i + 1).map((value) => ({
  value,
  label: value === 1 ? "เตรียมอนุบาล" : value <= 4 ? `อ.${value - 1}` : value <= 10 ? `ป.${value - 4}` : `ม.${value - 10}`,
}));

/** "ป.1" for a grade's place on that scale */
export const thaiGrade = (order: number) => COMPARE_GRADES[Math.max(order, 1) - 1].label;

/** Yearly tuition range of one COMPARE_GRADES grade, or of the whole school (null, or `unmatched` when the
 * school's grade names couldn't be put on the scale). min/max are null when the school lists no fee for that grade. */
export function tuitionForGrade(school: ScrapedSchoolData, grade: number | null) {
  const rows = getSchoolGrades(school);
  const unmatched = grade !== null && rows.some((g) => g.order_start == null);
  const byGrade = grade !== null && !unmatched;
  const picked = byGrade ? rows.filter((g) => Math.max(g.order_start!, 1) === grade) : rows;
  const amounts = picked.map((g) => g.annual_thb);
  return {
    min: amounts.length ? Math.min(...amounts) : null,
    max: amounts.length ? Math.max(...amounts) : null,
    labels: byGrade ? picked.map((g) => g.grade_level) : [],
    unmatched,
  };
}

// "enrol" covers Enrolment/Enrollment; re-enrolment is charged again each year, so it isn't an entrance fee
const ENTRANCE_FEE_RE = /entrance|registration|admission|guaranteed|enrol/i;
const RE_ENROL_RE = /re-?\s?(enrol|registration)/i;
const SIBLING_FEE_RE = /second and subsequent|2nd child|second child|subsequent child|sibling/i;

function hasAmount(cost: ScrapedHiddenCost | undefined): cost is ScrapedHiddenCost {
  return Boolean(cost && typeof cost.amount_thb === "number");
}

/** Row behind an admission card; "by_grade" when several rows have amounts (one per grade), so none is picked */
export type FeePick = ScrapedHiddenCost | "by_grade" | undefined;

function pickFee(school: ScrapedSchoolData | null | undefined, test: (name: string) => boolean): FeePick {
  const rows = (school?.hidden_costs ?? []).filter((c) => c?.name && test(c.name));
  const priced = rows.filter(hasAmount);
  return priced.length > 1 ? "by_grade" : priced[0] ?? rows[0];
}

/** Rows for the application, entrance (first child / later child) and deposit cards */
export function findAdmissionFees(school?: ScrapedSchoolData | null) {
  return {
    application: pickFee(school, (n) => /application/i.test(n)),
    // "Registration deposit" / "Application and Registration Fee" belong to the other cards: never count one row twice
    entrance: pickFee(
      school,
      (n) => ENTRANCE_FEE_RE.test(n) && !RE_ENROL_RE.test(n) && !SIBLING_FEE_RE.test(n) && !/application|deposit/i.test(n)
    ),
    // Sibling rows are tiers (second child, subsequent children), not grades: the first one is the second-child rate
    sibling: school?.hidden_costs?.find(
      (c) => hasAmount(c) && ENTRANCE_FEE_RE.test(c.name) && SIBLING_FEE_RE.test(c.name)
    ),
    deposit: pickFee(school, (n) => /deposit/i.test(n) && !/boarding/i.test(n)),
  };
}

/** What the school's own words say about getting a deposit back. The refundable column is never filled, so the
 * name and notes decide: "Refundable Deposit", "refundable upon withdrawal" vs "non-refundable camp deposit". */
export function depositRefund(row: ScrapedHiddenCost | undefined): "yes" | "no" | "unknown" {
  const text = `${row?.name ?? ""} ${row?.notes ?? ""}`;
  if (/non[-\s]?refundable|ไม่(?:สามารถ)?(?:ขอ)?คืน/i.test(text)) return "no";
  return /refund|คืน/i.test(text) ? "yes" : "unknown";
}

/**
 * Helper to identify if an item is a sibling / alumni specific discount entry
 */
export function isSiblingOrAlumniEntry(cost: ScrapedHiddenCost): boolean {
  if (!cost || !cost.name) return false;
  const name = cost.name.toLowerCase();
  const notes = (cost.notes || "").toLowerCase();
  return (
    SIBLING_FEE_RE.test(name) ||
    name.includes("alumni") ||
    notes.includes("alumni") ||
    notes.includes("subsequent children")
  );
}

/**
 * The school's own optional fees, without the ones already on the admission cards
 */
export function getSchoolAvailableAddons(school?: ScrapedSchoolData): (ScrapedHiddenCost & { index: number })[] {
  if (!school?.hidden_costs) return [];
  const { application, entrance, deposit } = findAdmissionFees(school);
  const onCards: FeePick[] = [application, entrance, deposit];
  return school.hidden_costs
    .map((c, index) => ({ ...c, index }))
    .filter((c, i) => !onCards.includes(school.hidden_costs[i]) && !isSiblingOrAlumniEntry(c));
}

// Times a year each frequency is charged; 0 means only once, in year 1
const FREQUENCY_MULTIPLIER: Partial<Record<FeeFrequency, number>> = {
  once: 0,
  per_year: 1,
  per_semester: 2,
  per_term: 3,   // when the school's prices don't show how many terms it has (termsPerYear)
  per_month: 12,
};

/** Terms in this school's year, from its own yearly and per-term prices. The highest one: some grades pay for fewer
 * terms (Garden's Year 11 leaves early). Undefined when no grade has both prices or they don't fit 2-4 terms. */
function termsPerYear(school: ScrapedSchoolData): number | undefined {
  const counts = school.tuition_by_grade
    .map((g) => (g.semester_thb ? Math.round(g.annual_thb / g.semester_thb) : 0))
    .filter((n) => n >= 2 && n <= 4);
  return counts.length ? Math.max(...counts) : undefined;
}

/** Times a year the school says the fee is charged, or undefined when it doesn't say. The wording was already
 * read when the draft was saved (guess_fee_frequency in supabase_sync.py), so an unknown here stays unknown. */
function statedMultiplier(cost: ScrapedHiddenCost, school: ScrapedSchoolData): number | undefined {
  if (cost.frequency === "per_term") {
    // a 10-week term is half a semester, whatever period the tuition price is for (Dragon)
    if (/\b10[\s-]weeks?\b/i.test(cost.notes ?? "")) return 4;
    return termsPerYear(school) ?? FREQUENCY_MULTIPLIER.per_term;
  }
  return cost.frequency ? FREQUENCY_MULTIPLIER[cost.frequency] : undefined;
}

// Paid on joining, for one exam, for a visa or on leaving; a bus, books or meals come round every year
const ONE_OFF_RE = /application|placement|joining|reservation|wait-?list|assessment|interview|\btest\b|exam|graduation|visa|transcript|สมัคร|แรกเข้า|จองสิทธิ์/i;

/**
 * Times a year an add-on is charged, 0 = once. When the school gives no pay cycle: once for a fee paid only in some
 * cases, an admission-type fee or one that is paid back; otherwise every year. addonCycleNote says so to the parent.
 */
export function getAddonAnnualMultiplier(cost: ScrapedHiddenCost, school: ScrapedSchoolData): number {
  const stated = statedMultiplier(cost, school);
  if (stated !== undefined) return stated;
  const once =
    cost.frequency === "conditional" ||
    ONE_OFF_RE.test(cost.name) ||
    (ENTRANCE_FEE_RE.test(cost.name) && !RE_ENROL_RE.test(cost.name)) ||
    depositRefund(cost) === "yes";
  return once ? 0 : 1;
}

/** How a fee with no stated pay cycle is counted, for the parent to check; null when the school states it */
export function addonCycleNote(cost: ScrapedHiddenCost, school: ScrapedSchoolData): string | null {
  if (statedMultiplier(cost, school) !== undefined) return null;
  return getAddonAnnualMultiplier(cost, school) === 0 ? "ไม่ระบุรอบจ่าย นับครั้งเดียว" : "ไม่ระบุรอบจ่าย นับเป็นรายปี";
}

/**
 * Core deterministic calculation function with dynamic school-specific add-ons
 */
export function calculateSchoolCosts(school: ScrapedSchoolData, state: CalculatorState): CalculationResult {
  const grades = getSchoolGrades(school);

  // 1. One-Time Mandatory Admission Costs: application, entrance (by child tier), deposit
  let oneTimeTotalTHB = 0;
  const lineItems: FeeItemBreakdown[] = [];
  const fees = findAdmissionFees(school);
  const admissionCards: [string, FeePick][] = [
    ["ค่าสมัคร", fees.application],
    ["ค่าแรกเข้า", (state.childTier === "second_child" && fees.sibling) || fees.entrance],
    ["เงินประกัน", fees.deposit],
  ];
  let refundableDepositTHB = 0;
  for (const [name, row] of admissionCards) {
    const amount = row !== "by_grade" && hasAmount(row) ? row.amount_thb : null;
    const refund = name === "เงินประกัน" && row !== "by_grade" ? depositRefund(row) : null;
    // a deposit the school pays back is money parked, not spent: shown on its own, outside the totals
    if (refund === "yes") refundableDepositTHB += amount ?? 0;
    else oneTimeTotalTHB += amount ?? 0;
    lineItems.push({
      category: "One-Time Mandatory",
      name,
      unitAmountTHB: amount ?? 0,
      totalAmountTHB: amount ?? 0,
      isOneTime: true,
      notes: row === "by_grade" ? "เลือกตามชั้นในบริการเสริม" : amount === null ? "ไม่ระบุในเอกสาร" : row?.notes,
      amountUnknown: row === "by_grade" ? "by_grade" : amount === null ? "missing" : undefined,
      refund: amount === null ? undefined : refund ?? undefined,
    });
  }

  // 2. Multi-Year Schedule & Annual Tuition
  // 17 = every year from pre-nursery to ม.6 (the 0-16 scale in grade_years.py)
  const duration = yearsKnown(grades) ? Math.max(1, Math.min(state.durationYears || 1, 17)) : 1;
  const startIndex = Math.max(0, Math.min(state.startingGradeIndex || 0, Math.max(0, grades.length - 1)));

  // 3. Dynamic Add-ons calculation (Only for selected items that this school actually has)
  const availableAddons = getSchoolAvailableAddons(school);
  let annualAddonsPerYear = 0;
  let oneTimeAddonsTotal = 0;

  availableAddons.forEach((addon) => {
    if (state.selectedAddonIndexes.includes(addon.index)) {
      const multiplier = getAddonAnnualMultiplier(addon, school);
      const cycleNote = addonCycleNote(addon, school);
      if (multiplier === 0) {
        // One-time add-on (e.g. Learning Resources one-time)
        oneTimeAddonsTotal += addon.amount_thb;
        lineItems.push({
          category: "Selected Campus Add-on",
          name: addon.name,
          unitAmountTHB: addon.amount_thb,
          totalAmountTHB: addon.amount_thb,
          isOneTime: true,
          notes: [addon.notes, cycleNote].filter(Boolean).join(" · ") || "จ่ายครั้งเดียว",
        });
      } else {
        const annualCost = addon.amount_thb * multiplier;
        annualAddonsPerYear += annualCost;
        lineItems.push({
          category: "Selected Campus Add-on",
          name: addon.name,
          unitAmountTHB: annualCost,
          totalAmountTHB: annualCost * duration,
          isOneTime: false,
          notes: [addon.notes, cycleNote].filter(Boolean).join(" · ") || (multiplier > 1 ? `${multiplier} ครั้งต่อปี` : "ต่อปี"),
        });
      }
    }
  });

  oneTimeTotalTHB += oneTimeAddonsTotal;

  let totalTuitionTHB = 0;
  // one-time add-ons are already in oneTimeTotalTHB; counting them here too pushed the cost bar past 100%
  const totalAddonsTHB = annualAddonsPerYear * duration;
  const yearlySchedule: YearlyScheduleRow[] = [];

  // Build year-by-year schedule
  for (let y = 0; y < duration; y++) {
    const gradeItem = grades[Math.min(startIndex + y, grades.length - 1)];
    if (!gradeItem) break;   // no grade has a published price: nothing to schedule
    const tuitionForYear = gradeItem.annual_thb as number;

    const oneTimeForYear = y === 0 ? oneTimeTotalTHB : 0;
    const addonsForYear = annualAddonsPerYear;
    const rowTotal = tuitionForYear + addonsForYear + oneTimeForYear;

    totalTuitionTHB += tuitionForYear;

    yearlySchedule.push({
      yearNumber: y + 1,
      gradeLabel: gradeItem.grade_level || `Grade ${y + 1}`,
      displayName: gradeItem.display_name || gradeItem.grade_level || `Grade ${y + 1}`,
      tuitionTHB: tuitionForYear,
      oneTimeTHB: oneTimeForYear,
      addonsTHB: addonsForYear,
      totalTHB: rowTotal,
    });
  }

  const startLabel = grades[startIndex]?.display_name || grades[startIndex]?.grade_level || "ชั้นปีที่ 1";
  const endLabel = grades[Math.min(startIndex + duration - 1, grades.length - 1)]?.display_name || grades[Math.min(startIndex + duration - 1, grades.length - 1)]?.grade_level || `ชั้นปีที่ ${duration}`;

  // Insert Base Tuition line item at position 3
  lineItems.splice(3, 0, {
    category: "Annual Tuition",
    name: `ค่าเทอม ${duration} ปี`,
    unitAmountTHB: Math.round(totalTuitionTHB / duration),
    totalAmountTHB: totalTuitionTHB,
    isOneTime: false,
    notes: startLabel === endLabel ? startLabel : `${startLabel} ถึง ${endLabel}`,
  });

  const totalJourneyCostTHB = totalTuitionTHB + (annualAddonsPerYear * duration) + oneTimeTotalTHB;
  const year1CostTHB = yearlySchedule.length > 0 ? yearlySchedule[0].totalTHB : 0;
  const averageAnnualCostTHB = Math.round(totalJourneyCostTHB / duration);
  const monthlyEquivalentTHB = Math.round(averageAnnualCostTHB / 12);

  return {
    totalJourneyCostTHB,
    year1CostTHB,
    averageAnnualCostTHB,
    monthlyEquivalentTHB,
    oneTimeTotalTHB,
    totalTuitionTHB,
    totalAddonsTHB,
    lineItems,
    yearlySchedule,
    refundableDepositTHB,
  };
}
