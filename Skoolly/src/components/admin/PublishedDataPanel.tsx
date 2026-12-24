import { useEffect, useState, type ReactNode } from "react";
import { CircleDollarSign, ExternalLink, Receipt, ShieldCheck, Sparkles, Building } from "lucide-react";
import { getPublishedDetail } from "@/api/adminApi";
import type { PublishedDetail } from "@/types/admin";
import { baht, formatBackendTime } from "@/lib/format";
import { SAFETY_LABELS } from "@/components/admin/VersionCompare";
import { FREQUENCY_LABELS } from "@/lib/labels";
import { cn } from "@/lib/utils";

function Card({ icon, title, note, children }: { icon: ReactNode; title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-warm-accent bg-white p-4 shadow-xs sm:p-5">
      <div className="mb-3 flex items-center justify-between gap-2 border-b border-warm-accent/80 pb-2.5">
        <h4 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-warm-bronze">
          {icon}
          {title}
        </h4>
        {note && <span className="text-[11px] text-[#a8a29e]">{note}</span>}
      </div>
      {children}
    </section>
  );
}

const Empty = ({ children }: { children: ReactNode }) => <p className="text-xs text-[#a8a29e]">{children}</p>;

// null = the scraper found nothing on the page, not "the school has none" (version_safety in schema.sql)
function SafetyState({ value }: { value: boolean | null | undefined }) {
  const [label, style] =
    value === true
      ? ["มี", "bg-emerald-50 text-emerald-700 border-emerald-200"]
      : value === false
        ? ["ไม่มี", "bg-rose-50 text-rose-700 border-rose-200"]
        : ["ไม่ระบุ", "bg-stone-50 text-[#a8a29e] border-stone-200"];
  return <span className={cn("shrink-0 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-bold", style)}>{label}</span>;
}

/** The data parents see now for one school: its published version's fees, extra fees, safety and facilities */
export function PublishedDataPanel({ schoolCode }: { schoolCode: string }) {
  const [data, setData] = useState<PublishedDetail | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    setData(null);
    setError("");
    getPublishedDetail(schoolCode)
      .then((d) => live && setData(d))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [schoolCode]);

  if (error) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
        <p className="font-bold">โหลดข้อมูลที่เผยแพร่อยู่ไม่สำเร็จ</p>
        <p className="mt-1 text-xs">
          {error}
          {/* FastAPI's own 404 for a route it doesn't have: the backend is running older code */}
          {error === "Not Found" && " · backend ที่รันอยู่ยังไม่มีหน้านี้ ปิด start-dev.bat แล้วเปิดใหม่"}
        </p>
      </div>
    );
  }
  if (!data) return <p className="text-sm text-[#78716c]">กำลังโหลดข้อมูลที่เผยแพร่อยู่…</p>;

  if (!data.has_web_data) {
    return (
      <div className="rounded-2xl border border-dashed border-warm-accent bg-white p-8 text-center">
        <p className="font-bold text-warm-charcoal">ยังไม่มีข้อมูลจากเว็บโรงเรียนที่เผยแพร่อยู่</p>
        <p className="mt-1 text-sm text-[#78716c]">
          กด “Scrape ข้อมูลจากเว็บ” ด้านล่าง แล้วอนุมัติร่างในหน้ารอตรวจ ค่าเทอม ค่าใช้จ่ายอื่น และข้อมูลความปลอดภัยจะขึ้นตรงนี้
        </p>
      </div>
    );
  }

  const approved = formatBackendTime(data.web_approved_at, { day: "numeric", month: "short", year: "numeric" });
  const annual = data.fees.map((f) => f.annual_thb).filter((n): n is number => n != null && n > 0);
  const safety = data.safety;
  const safetyKeys = Object.keys(SAFETY_LABELS) as (keyof typeof SAFETY_LABELS)[];

  return (
    <div className="space-y-4">
      {/* Where it came from */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-2xl border border-warm-accent bg-warm-bg/60 px-4 py-3 text-xs">
        <span className="rounded-full bg-warm-charcoal px-2.5 py-0.5 font-bold text-white">
          ฉบับ {data.version_number} · เผยแพร่อยู่
        </span>
        {approved && <span className="text-[#78716c]">อนุมัติเมื่อ {approved}</span>}
        {data.page_url && (
          <a
            href={data.page_url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-w-0 items-center gap-1 font-semibold text-warm-bronze hover:underline"
          >
            <ExternalLink className="size-3.5 shrink-0" />
            <span className="truncate">{data.page_url.replace(/^https?:\/\/(www\.)?/, "")}</span>
          </a>
        )}
      </div>

      {/* Tuition */}
      <Card
        icon={<CircleDollarSign className="size-4" />}
        title="ค่าเทอมตามระดับชั้น"
        note={annual.length ? `${baht(Math.min(...annual))} – ${baht(Math.max(...annual))} บาท/ปี` : undefined}
      >
        {data.fees.length === 0 ? (
          <Empty>ไม่มีค่าเทอมในฉบับนี้</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[11px] font-bold text-[#a8a29e]">
                  <th className="pb-2 pr-3 font-bold">ระดับชั้น</th>
                  <th className="pb-2 pr-3 text-right font-bold">ต่อปี</th>
                  <th className="pb-2 pr-3 text-right font-bold">ต่อภาค</th>
                  <th className="pb-2 font-bold">หมายเหตุ</th>
                </tr>
              </thead>
              <tbody>
                {data.fees.map((f, i) => (
                  <tr key={`${f.grade_label}-${i}`} className="border-t border-warm-accent/60 align-top">
                    <td className="py-2 pr-3 font-semibold text-warm-charcoal">{f.grade_label}</td>
                    <td className="py-2 pr-3 text-right font-bold tabular-nums text-warm-charcoal">
                      {f.annual_thb != null ? baht(f.annual_thb) : <span className="text-[#d6d3d1]">—</span>}
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums text-[#78716c]">
                      {f.semester_thb != null ? baht(f.semester_thb) : <span className="text-[#d6d3d1]">—</span>}
                    </td>
                    <td className="py-2 text-xs text-[#78716c]">{f.notes || ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Extra fees */}
        <Card icon={<Receipt className="size-4" />} title="ค่าใช้จ่ายอื่น" note={data.extra_fees.length ? `${data.extra_fees.length} รายการ` : undefined}>
          {data.extra_fees.length === 0 ? (
            <Empty>ไม่มีค่าใช้จ่ายอื่นในฉบับนี้</Empty>
          ) : (
            <ul className="divide-y divide-warm-accent/60">
              {data.extra_fees.map((e) => (
                <li key={e.extra_fee_id} className="flex items-start justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-warm-charcoal">{e.name}</div>
                    {e.notes && <div className="text-xs text-[#78716c]">{e.notes}</div>}
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="text-sm font-bold tabular-nums text-warm-charcoal">
                      {e.amount_thb != null ? `${baht(e.amount_thb)} ฿` : "ไม่ระบุ"}
                    </div>
                    <div className="text-[11px] text-[#a8a29e]">{FREQUENCY_LABELS[e.frequency] ?? e.frequency}</div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {/* Safety and policy */}
        <Card icon={<ShieldCheck className="size-4" />} title="ความปลอดภัยและนโยบาย">
          {!safety ? (
            <Empty>ไม่มีข้อมูลความปลอดภัยในฉบับนี้</Empty>
          ) : (
            <div className="space-y-3">
              <ul className="grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-2">
                {safetyKeys.map((k) => (
                  <li key={k} className="flex items-center justify-between gap-2 text-xs text-warm-charcoal">
                    <span>{SAFETY_LABELS[k]}</span>
                    <SafetyState value={safety[k as keyof typeof safety] as boolean | null | undefined} />
                  </li>
                ))}
              </ul>
              {safety.highlights && safety.highlights.length > 0 && (
                <ul className="space-y-1 border-t border-warm-accent/60 pt-2.5">
                  {safety.highlights.map((h) => (
                    <li key={h} className="flex gap-1.5 text-xs text-warm-charcoal">
                      <Sparkles className="mt-0.5 size-3 shrink-0 text-warm-bronze" />
                      {h}
                    </li>
                  ))}
                </ul>
              )}
              {safety.policy_summary && (
                <p className="rounded-xl bg-warm-bg/70 p-3 text-xs leading-relaxed text-warm-charcoal">{safety.policy_summary}</p>
              )}
              {safety.policy_url && (
                <a
                  href={safety.policy_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-semibold text-warm-bronze hover:underline"
                >
                  <ExternalLink className="size-3.5" />
                  เปิดหน้านโยบาย
                </a>
              )}
            </div>
          )}
        </Card>
      </div>

      {/* Facilities */}
      <Card icon={<Building className="size-4" />} title="สิ่งอำนวยความสะดวก" note={data.facilities.length ? `${data.facilities.length} รายการ` : undefined}>
        {data.facilities.length === 0 ? (
          <Empty>ไม่มีข้อมูลสิ่งอำนวยความสะดวกในฉบับนี้</Empty>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {data.facilities.map((f) => (
              <span key={f} className="rounded-full border border-warm-accent bg-warm-bg/60 px-2.5 py-1 text-xs font-medium text-warm-charcoal">
                {f}
              </span>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
