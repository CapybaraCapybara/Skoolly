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
