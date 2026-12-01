import { useState, useEffect, useMemo, useDeferredValue } from "react";
import { RefreshCw, Search, ExternalLink, Loader2 } from "lucide-react";
import type { ScrapeLogRecord, PendingVersionRecord, ScraperProgressState } from "@/types/admin";
import { getScrapeLogs, triggerBatchScrape } from "@/api/adminApi";
import { ConfirmActionModal } from "@/components/admin/ConfirmActionModal";
import { formatBackendTime } from "@/lib/format";
import { cn } from "@/lib/utils";

interface ScraperLogsDashboardProps {
  pendingVersions?: PendingVersionRecord[];
  progress: ScraperProgressState | null;
  onReviewVersion: (version: PendingVersionRecord) => void;
  onRefreshData?: () => void;
  onShowToast: (message: string) => void;
  onStartScraping?: () => void;
}

const FAILED = ["error", "nav_failed", "blocked", "timeout"];

// What each run's status means, in words an admin reads at a glance
const STATUS: Record<string, { label: string; dot: string }> = {
  ok: { label: "สำเร็จ", dot: "bg-emerald-500" },
  no_tuition_found: { label: "ไม่พบค่าเทอม", dot: "bg-amber-500" },
  nav_failed: { label: "เปิดเว็บไม่ได้", dot: "bg-rose-500" },
  blocked: { label: "เว็บบล็อก", dot: "bg-rose-500" },
  timeout: { label: "หมดเวลา", dot: "bg-rose-500" },
  error: { label: "ผิดพลาด", dot: "bg-rose-500" },
};

type Filter = "all" | "ok" | "no_tuition_found" | "failed";

export function ScraperLogsDashboard({
  pendingVersions = [],
  progress,
  onReviewVersion,
  onRefreshData,
  onShowToast,
  onStartScraping,
}: ScraperLogsDashboardProps) {
  const [logs, setLogs] = useState<ScrapeLogRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const deferredSearch = useDeferredValue(searchQuery);
  const [filter, setFilter] = useState<Filter>("all");
  const [isTriggeringBatch, setIsTriggeringBatch] = useState(false);
  const [confirmBatch, setConfirmBatch] = useState(false);

  const isScraperRunning = Boolean(progress?.is_running);

  const fetchLogs = async () => {
    setLoading(true);
    try {
      setLogs(await getScrapeLogs(200, 0));
    } catch (err: any) {
      onShowToast(`โหลดประวัติไม่สำเร็จ: ${err.message || "เกิดข้อผิดพลาด"}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchLogs();
  }, []);

  const runBatchScrape = async () => {
    setConfirmBatch(false);
    setIsTriggeringBatch(true);
    try {
      await triggerBatchScrape();
      onShowToast("เริ่ม Scrape ทุกโรงเรียนแล้ว ดูความคืบหน้าได้ด้านบน");
      onStartScraping?.();
      onRefreshData?.();
      await fetchLogs();
    } catch (err: any) {
      onShowToast(`เริ่ม Scrape ไม่สำเร็จ: ${err.message || "เกิดข้อผิดพลาด"}`);
    } finally {
      setIsTriggeringBatch(false);
    }
  };

  const counts = useMemo(() => {
    const secs = logs.map((l) => l.elapsed_sec).filter((e): e is number => typeof e === "number" && e > 0);
    return {
      all: logs.length,
      ok: logs.filter((l) => l.status === "ok").length,
      no_tuition_found: logs.filter((l) => l.status === "no_tuition_found").length,
      failed: logs.filter((l) => FAILED.includes(l.status)).length,
      avgSec: secs.length ? secs.reduce((a, b) => a + b, 0) / secs.length : null,
    };
  }, [logs]);

  const filteredLogs = useMemo(() => {
    const q = deferredSearch.toLowerCase().trim();
    return logs.filter((l) => {
      if (filter === "failed" ? !FAILED.includes(l.status) : filter !== "all" && l.status !== filter) return false;
      if (!q) return true;
      return [l.name_th, l.name_en, l.opec_school_code, l.page_scraped].some((t) => t?.toLowerCase().includes(q));
    });
  }, [logs, filter, deferredSearch]);

  const FILTERS: [Filter, string][] = [
    ["all", "ทั้งหมด"],
    ["ok", "สำเร็จ"],
    ["no_tuition_found", "ไม่พบค่าเทอม"],
    ["failed", "ล้มเหลว"],
  ];

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-[#78716c]">
          {counts.all} รอบล่าสุด
          {counts.avgSec !== null && <> · เฉลี่ย {counts.avgSec.toFixed(0)} วินาทีต่อโรงเรียน</>}
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={fetchLogs}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-warm-accent bg-white px-3 py-2 text-xs font-semibold text-warm-charcoal hover:border-warm-bronze disabled:opacity-50"
          >
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
            รีเฟรช
          </button>
          <button
            type="button"
            onClick={() => (isScraperRunning ? onShowToast("มีงาน Scrape รันอยู่แล้ว") : setConfirmBatch(true))}
            disabled={isScraperRunning || isTriggeringBatch}
            className="inline-flex items-center gap-1.5 rounded-lg bg-warm-charcoal px-4 py-2 text-xs font-semibold text-white hover:bg-black disabled:opacity-50"
          >
            {(isScraperRunning || isTriggeringBatch) && <Loader2 className="size-3.5 animate-spin" />}
            {isScraperRunning || isTriggeringBatch ? "กำลัง Scrape…" : "Scrape ทุกโรงเรียน"}
          </button>
        </div>
      </div>

      {/* Running now */}
      {isScraperRunning && (
        <div className="rounded-xl border border-warm-accent bg-white px-4 py-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-warm-charcoal">กำลัง Scrape</span>
            <span className="tabular-nums text-[#78716c]">
              {progress?.current || 0} / {progress?.total || 0}
            </span>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-warm-accent/60">
            <div className="h-full bg-warm-bronze transition-all duration-300" style={{ width: `${progress?.percent || 0}%` }} />
          </div>
          {progress?.log && <p className="mt-1.5 truncate text-xs text-[#78716c]">{progress.log}</p>}
        </div>
      )}

      {/* Filters double as the totals */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1 rounded-xl border border-warm-accent bg-white p-1">
          {FILTERS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={cn(
                "rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors",
                filter === key ? "bg-warm-charcoal text-white" : "text-[#78716c] hover:text-warm-charcoal"
              )}
            >
              {label} <span className={cn("tabular-nums", filter === key ? "text-white/70" : "text-[#a8a29e]")}>{counts[key]}</span>
            </button>
          ))}
        </div>
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[#a8a29e]" />
          <input
            type="text"
            placeholder="ค้นหาชื่อโรงเรียนหรือรหัส สช."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full rounded-lg border border-warm-accent bg-white py-2 pl-9 pr-3 text-xs text-warm-charcoal placeholder-[#a8a29e] focus:outline-hidden focus:ring-2 focus:ring-warm-bronze/30"
          />
        </div>
      </div>

      {/* Runs */}
      <div className="overflow-hidden rounded-2xl border border-warm-accent bg-white">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="whitespace-nowrap border-b border-warm-accent text-[11px] text-[#a8a29e]">
              <tr>
                <th className="px-4 py-2.5 font-semibold">เวลา</th>
                <th className="px-3 py-2.5 font-semibold">โรงเรียน</th>
                <th className="px-3 py-2.5 font-semibold">ผล</th>
                <th className="px-3 py-2.5 text-right font-semibold">ใช้เวลา</th>
                <th className="px-3 py-2.5 font-semibold">หมายเหตุ</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {loading && logs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-14 text-center text-xs text-[#78716c]">
                    กำลังโหลด…
                  </td>
                </tr>
              ) : filteredLogs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-14 text-center text-xs text-[#a8a29e]">
                    ไม่มีรายการ
                  </td>
                </tr>
              ) : (
                filteredLogs.map((log) => {
                  const status = STATUS[log.status] ?? { label: log.status, dot: "bg-rose-500" };
                  const when = formatBackendTime(log.created_at, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) ?? "—";
                  // only the draft this run wrote, and only while it waits for review
                  const draft = log.version_id ? pendingVersions.find((pv) => pv.version_id === log.version_id) : undefined;
                  const note = log.ai_reasoning || log.error_message;
                  return (
                    <tr key={log.log_id} className="border-b border-warm-accent/50 align-top last:border-0 hover:bg-warm-cream/40">
                      <td className="whitespace-nowrap px-4 py-3 text-xs tabular-nums text-[#78716c]">{when}</td>
                      <td className="px-3 py-3">
                        <div className="font-medium text-warm-charcoal">{log.name_th || "—"}</div>
                        <div className="text-[11px] tabular-nums text-[#a8a29e]">{log.opec_school_code}</div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-xs">
                        <span className="inline-flex items-center gap-1.5 text-warm-charcoal">
                          <span className={cn("size-2 rounded-full", status.dot)} />
                          {status.label}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-right text-xs tabular-nums text-[#78716c]">
                        {log.elapsed_sec ? `${log.elapsed_sec.toFixed(0)} วิ` : "—"}
                      </td>
                      <td className="max-w-md px-3 py-3 text-xs text-[#57534e]">
                        <p className="line-clamp-2" title={[note, log.ai_model].filter(Boolean).join("\n")}>
                          {note || <span className="text-[#a8a29e]">—</span>}
                        </p>
                        {log.page_scraped && (
                          <a
                            href={log.page_scraped}
                            target="_blank"
                            rel="noreferrer"
                            className="mt-0.5 inline-flex max-w-full items-center gap-1 text-[11px] text-warm-bronze hover:underline"
                          >
                            <ExternalLink className="size-3 shrink-0" />
                            <span className="truncate">{log.page_scraped.replace(/^https?:\/\/(www\.)?/, "")}</span>
                          </a>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right">
                        {draft && (
                          <button
                            type="button"
                            onClick={() => onReviewVersion(draft)}
                            className="rounded-lg border border-warm-accent px-3 py-1.5 text-xs font-semibold text-warm-charcoal hover:border-warm-bronze"
                          >
                            ตรวจร่าง
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <ConfirmActionModal
        isOpen={confirmBatch}
        onClose={() => setConfirmBatch(false)}
        onConfirm={runBatchScrape}
        title="Scrape ทุกโรงเรียนที่มีเว็บไซต์?"
        description="ระบบจะเปิดเว็บของทุกโรงเรียนที่มีเว็บไซต์ แล้วบันทึกสิ่งที่อ่านได้เป็นร่างรออนุมัติ ใช้เวลานานและใช้โควตา Gemini"
        confirmText="เริ่ม Scrape"
        cancelText="ยกเลิก"
        variant="primary"
        iconType="help"
        isLoading={isTriggeringBatch}
      />
    </div>
  );
}
