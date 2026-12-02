// Pipeline times are written as Bangkok local time with no zone ("2026-11-03 07:39:10"); DB times carry their zone
const BANGKOK_LOCAL = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

/** A back-end time as a Date, or null when missing or unreadable */
export function parseBackendTime(value?: string | null): Date | null {
  if (!value) return null;
  const d = new Date(BANGKOK_LOCAL.test(value) ? `${value.replace(" ", "T")}+07:00` : value);
  return isNaN(d.getTime()) ? null : d;
}

export const DATE_ONLY: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" };
export const DATE_TIME: Intl.DateTimeFormatOptions = { ...DATE_ONLY, hour: "2-digit", minute: "2-digit" };

/** A back-end time in Thai, shown in Bangkok time whatever the browser's zone; null when missing or unreadable */
export function formatBackendTime(value: string | null | undefined, options: Intl.DateTimeFormatOptions = DATE_ONLY): string | null {
  const d = parseBackendTime(value);
  return d ? d.toLocaleString("th-TH", { ...options, timeZone: "Asia/Bangkok" }) : null;
}

export const baht = (n: number) => n.toLocaleString("th-TH", { maximumFractionDigits: 0 });

/** A school's yearly tuition as the public pages show it */
export const formatTuition = (n: number) => (!n || n <= 0 ? "ติดต่อโรงเรียน" : `฿${baht(Math.round(n))}`);

/**
 * The line shown beside a school's fees: the academic year the school's page gives, or that it gives none and
 * when we read the page. `old` when that academic year is already over (Lamai: "Commencing 2021-2022").
 * Never a year we guessed: no year on the page means "ไม่ระบุปีการศึกษา".
 */
export function feeYearText(year: string | null | undefined, collectedAt: string | null | undefined, now = new Date()) {
  const date = formatBackendTime(collectedAt);
  if (!year) return { text: `ไม่ระบุปีการศึกษา${date ? ` · ข้อมูล ณ ${date}` : ""}`, old: false };
  let start = parseInt(year, 10);
  if (start > 2400) start -= 543; // Buddhist era, "2569"
  // a school year starts mid-year (May in Thai schools, August in most international ones)
  const current = now.getMonth() >= 6 ? now.getFullYear() : now.getFullYear() - 1;
  return { text: `ปีการศึกษา ${year}`, old: start < current };
}
