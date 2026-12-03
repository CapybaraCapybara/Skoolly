import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ExternalLink, Loader2, RotateCcw } from "lucide-react";
import type { CurriculumReviewItem, CurriculumReviewResponse } from "@/types/admin";
import { clearSchoolCurriculums, confirmSchoolCurriculums, getCurriculumReview } from "@/api/adminApi";
import { cn } from "@/lib/utils";
import { formatBackendTime } from "@/lib/format";
import { review } from "@/components/admin/reviewStyles";

/** Approved schools whose OPEC and website curriculums disagree, and the ones an admin already picked for */
export function useCurriculumReview() {
  const [data, setData] = useState<CurriculumReviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await getCurriculumReview());
      setError(null);
    } catch (err: any) {
      setError(err.message || "โหลดรายการไม่สำเร็จ");
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  return { data, error, load };
}

// Short names keep the line readable: "สหราชอาณาจักร (British)" -> "British"
const namer = (labels: Record<string, string>) => (codes: string[]) =>
  codes.length
    ? codes.map((c) => (c === "IB" ? "IB" : labels[c]?.match(/\(([^)]+)\)/)?.[1] ?? labels[c] ?? c)).join(", ")
    : "ไม่ระบุ";

interface CardProps {
  item: CurriculumReviewItem;
  labels: Record<string, string>;
  onShowToast: (msg: string) => void;
  onSaved: () => void;
}

const websiteLink = (item: CurriculumReviewItem) =>
  item.website_url && (
    <a href={item.website_url} target="_blank" rel="noreferrer" className={review.linkIcon} title="เปิดเว็บโรงเรียน">
      <ExternalLink className="w-4 h-4" />
    </a>
  );

/** One approved school whose curriculums disagree, laid out like a draft card: one "หลักสูตร" line and its warning */
export function CurriculumConflictCard({ item, labels, onShowToast, onSaved }: CardProps) {
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<string[] | null>(null);
  const names = namer(labels);

  const save = async (codes: string[]) => {
    setBusy(true);
    try {
      await confirmSchoolCurriculums(item.school_code, codes, item.version_id);
      onShowToast(`บันทึกหลักสูตรของ ${item.name_th || item.name_en} แล้ว`);
      onSaved();
    } catch (err: any) {
      onShowToast(`บันทึกไม่สำเร็จ: ${err.message}`);
      setBusy(false);
    }
  };

  return (
    <div className={cn(review.card, "space-y-4")}>
      <div className={review.row}>
        <div className="min-w-0 space-y-1.5">
          <p className={review.meta}>
            {item.school_code}
            {item.province && <> · {item.province}</>}
          </p>
          <h3 className={review.title}>{item.name_th || item.name_en}</h3>
          <div className="grid gap-x-4 gap-y-1.5 pt-1 text-xs sm:grid-cols-[8.5rem_1fr]">
            <span className="text-[#a8a29e]">หลักสูตร</span>
            <div className="space-y-0.5">
              <p className="text-warm-charcoal">แสดงอยู่: {names(item.current_codes)}</p>
              <p
                className="flex items-start gap-1.5 font-semibold text-amber-700"
                title={item.opec_text.length ? `OPEC เขียนว่า ${item.opec_text.join(" · ")}` : undefined}
              >
                <AlertTriangle className="mt-px size-3.5 shrink-0" />
                <span>
                  หลักสูตรไม่ตรงกัน: OPEC บอก {names(item.opec_codes)} แต่เว็บบอก {names(item.website_codes)}
                </span>
              </p>
              {picked === null && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setPicked(item.current_codes.filter((c) => c !== "SCHOOL_SPECIFIC"))}
                  className="text-[#78716c] underline underline-offset-2 hover:text-warm-charcoal cursor-pointer"
                >
                  ไม่ใช่ทั้งสองแบบ เลือกเอง
                </button>
              )}
            </div>
          </div>
        </div>

        <div className={review.actions}>
          {busy && <Loader2 className="w-4 h-4 animate-spin text-warm-bronze" />}
          {websiteLink(item)}
          {picked === null ? (
            <>
              <button type="button" disabled={busy} onClick={() => save(item.opec_codes)} className={review.btnNavy}>
                ใช้ตาม OPEC
              </button>
              <button type="button" disabled={busy} onClick={() => save(item.website_codes)} className={review.btnNavy}>
                ใช้ตามเว็บโรงเรียน
              </button>
            </>
          ) : (
            <>
              <button type="button" onClick={() => setPicked(null)} className={review.btnOutline}>
                ยกเลิก
              </button>
              <button type="button" disabled={busy || picked.length === 0} onClick={() => save(picked)} className={review.btnNavy}>
                บันทึกที่เลือก
              </button>
            </>
          )}
        </div>
      </div>

      {picked !== null && (
        <div className="flex flex-wrap gap-x-4 gap-y-2 border-t border-warm-accent pt-4">
          {Object.keys(labels).map((c) => (
            <label key={c} className="inline-flex items-center gap-1.5 text-xs text-warm-charcoal cursor-pointer">
              <input
                type="checkbox"
                checked={picked.includes(c)}
                onChange={(e) => setPicked((p) => (e.target.checked ? [...(p ?? []), c] : (p ?? []).filter((x) => x !== c)))}
              />
              {labels[c]}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

/** Curriculums an admin picked, folded at the bottom of the review list, each with a way to undo */
export function CurriculumConfirmedList({
  items,
  labels,
  onShowToast,
  onSaved,
}: Omit<CardProps, "item"> & { items: CurriculumReviewItem[] }) {
  const [busyCode, setBusyCode] = useState<string | null>(null);
  const names = namer(labels);
  if (!items.length) return null;

  const clear = async (item: CurriculumReviewItem) => {
    setBusyCode(item.school_code);
    try {
      await clearSchoolCurriculums(item.school_code, item.version_id);
      onShowToast(`ยกเลิกการเลือกหลักสูตรของ ${item.name_th || item.name_en} แล้ว`);
      onSaved();
    } catch (err: any) {
      onShowToast(`ยกเลิกไม่สำเร็จ: ${err.message}`);
    } finally {
      setBusyCode(null);
    }
  };

  return (
    <details>
      <summary className="cursor-pointer text-xs font-semibold text-[#78716c] hover:text-warm-charcoal">
        หลักสูตรที่แอดมินเลือกไว้แล้ว ({items.length})
      </summary>
      <ul className="mt-3 divide-y divide-warm-accent rounded-2xl border border-warm-accent bg-warm-cream text-xs">
        {items.map((item) => (
          <li key={item.school_code} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
            <div>
              <span className="font-bold text-warm-charcoal">{item.name_th || item.name_en}</span>
              <span className="ml-2 text-[#57534e]">{names(item.current_codes)}</span>
              <span className="ml-2 text-[#a8a29e]">เลือกเมื่อ {formatBackendTime(item.confirmed_at) ?? "-"}</span>
            </div>
            <button
              type="button"
              disabled={busyCode === item.school_code}
              onClick={() => clear(item)}
              className="inline-flex items-center gap-1 text-[#78716c] hover:text-warm-charcoal cursor-pointer disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              ยกเลิกการเลือก
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}
