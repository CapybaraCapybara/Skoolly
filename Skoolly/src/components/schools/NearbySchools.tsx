import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, LocateFixed, MapPinOff } from "lucide-react";
import type { School } from "@/types";
import { cn } from "@/lib/utils";
import { formatTuition } from "@/components/schools/SchoolCard";
import { schoolNames } from "@/lib/labels";
import {
  SchoolMap,
  formatDistance,
  shortCurriculum,
  type MapPoint,
  type MapSelection,
} from "@/components/schools/SchoolMap";

const RADII = [5, 10, 20];

type LocationSource = "device" | "pin";
/** The placed pin; HomePage keeps it (and saves it) so the map and "nearest first" share it */
export type Pin = { point: MapPoint; source: LocationSource; accuracyM: number | null };

const LOCATION_LABEL: Record<LocationSource, string> = {
  device: "ตำแหน่งของคุณ",
  pin: "จุดที่ปักไว้",
};

export function distanceKm(a: MapPoint, b: MapPoint) {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

interface NearbySchoolsProps {
  schools: School[];
  loading?: boolean;
  onOpenSchool: (id: number) => void;
  /** null = no pin */
  pin: Pin | null;
  onPinChange: (pin: Pin | null) => void;
  locating: boolean;
  geoError: string | null;
  onLocate: () => void;
}

export function NearbySchools({
  schools,
  loading,
  onOpenSchool,
  pin,
  onPinChange,
  locating,
  geoError,
  onLocate,
}: NearbySchoolsProps) {
  const center = pin?.point ?? null;
  const [radiusKm, setRadiusKm] = useState(10);
  const [selected, setSelected] = useState<MapSelection>(null);
  const [hoveredId, setHoveredId] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const mapped = useMemo(() => schools.filter((s) => s.coords), [schools]);

  const distances = useMemo(() => {
    const result = new Map<number, number>();
    if (center) mapped.forEach((s) => result.set(s.id, distanceKm(center, s.coords!)));
    return result;
  }, [mapped, center]);

  const nearby = useMemo(
    () =>
      center
        ? mapped
            .filter((s) => (distances.get(s.id) ?? Infinity) <= radiusKm)
            .sort((a, b) => distances.get(a.id)! - distances.get(b.id)!)
        : [],
    [mapped, distances, radiusKm, center]
  );
  // Without a pin there is no "far away": every school is drawn as a full pin
  const nearbyIds = useMemo(() => new Set((center ? nearby : mapped).map((s) => s.id)), [center, nearby, mapped]);

  const placePin = (next: Pin) => {
    onPinChange(next);
    setSelected(null);
  };

  // A pin clicked on the map scrolls its row into view inside the list (not the page)
  useEffect(() => {
    if (selected?.from !== "map") return;
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>(`[data-school-id="${selected.id}"]`);
    if (!list || !row) return;
    const top = row.offsetTop;
    if (top < list.scrollTop || top + row.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTo({ top: Math.max(0, top - 8), behavior: "smooth" });
    }
  }, [selected]);

  const removePin = () => {
    onPinChange(null);
    setSelected(null);
  };

  return (
    <div>
      {/* Heading and controls */}
      <div className="flex items-end justify-between gap-4 flex-wrap mb-5">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-warm-charcoal">โรงเรียนใกล้คุณ</h2>
          <p className="text-warm-charcoal/60 text-sm mt-1">
            {pin
              ? `${nearby.length} แห่ง ในระยะ ${radiusKm} กม. จาก${LOCATION_LABEL[pin.source]}`
              : "คลิกบนแผนที่เพื่อปักหมุด หรือใช้ตำแหน่งของคุณ"}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={onLocate}
            disabled={locating}
            className="inline-flex items-center gap-2 rounded-full border border-warm-accent bg-warm-cream px-4 py-2 text-sm font-medium text-warm-charcoal transition-colors hover:border-warm-bronze disabled:opacity-60 cursor-pointer"
          >
            <LocateFixed className="size-4 text-warm-bronze" />
            {locating ? "กำลังหาตำแหน่ง…" : "ใช้ตำแหน่งของฉัน"}
          </button>
          {pin && (
            <button
              type="button"
              onClick={removePin}
              className="inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-sm text-warm-charcoal/60 transition-colors hover:text-warm-charcoal cursor-pointer"
            >
              <MapPinOff className="size-3.5" />
              เอาหมุดออก
            </button>
          )}
          <div role="group" aria-label="รัศมีค้นหา" className="flex rounded-full border border-warm-accent bg-warm-cream p-1">
            {RADII.map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={radiusKm === r}
                onClick={() => {
                  setRadiusKm(r);
                  setSelected(null);
                }}
                className={cn(
                  "rounded-full px-3 py-1 text-sm font-medium transition-colors cursor-pointer",
                  radiusKm === r ? "bg-warm-charcoal text-white" : "text-warm-charcoal/70 hover:text-warm-charcoal"
                )}
              >
                {r} กม.
              </button>
            ))}
          </div>
        </div>
      </div>

      {geoError && <p className="-mt-2 mb-4 text-sm text-rose-700">{geoError}</p>}
      {pin?.source === "device" && pin.accuracyM != null && pin.accuracyM > 1000 && (
        <p className="-mt-2 mb-4 text-sm text-warm-charcoal/60">
          ตำแหน่งที่เบราว์เซอร์ให้มาอาจคลาดเคลื่อนประมาณ {(pin.accuracyM / 1000).toFixed(1)} กม. ถ้าไม่ตรง ลากหมุดรูปบ้านไปวางที่ที่ถูกต้องได้
        </p>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Map */}
        <div className="lg:col-span-2">
          <div className="isolate h-[360px] sm:h-[480px] overflow-hidden rounded-[2rem] border border-warm-accent">
            <SchoolMap
              schools={mapped}
              center={center}
              radiusKm={radiusKm}
              nearbyIds={nearbyIds}
              distances={distances}
              selected={selected}
              hoveredId={hoveredId}
              onSelect={(id) => setSelected({ id, from: "map" })}
              onPopupClose={(id) => setSelected((cur) => (cur?.id === id ? null : cur))}
              onHover={setHoveredId}
              onCenterChange={(point) => placePin({ point, source: "pin", accuracyM: null })}
              onOpenSchool={onOpenSchool}
            />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-warm-charcoal/60">
            <span className="inline-flex items-center gap-1.5">
              <span className="size-3 rounded-full bg-warm-charcoal ring-2 ring-white" />
              {pin ? `ในระยะ ${radiusKm} กม.` : "โรงเรียน"}
            </span>
            {pin && (
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2.5 rounded-full bg-[#8f9bb0]" />
                ไกลออกไป
              </span>
            )}
            <span className="inline-flex items-center gap-1.5">
              <span className="size-3 rounded-full border-2 border-dashed border-warm-charcoal bg-warm-bg" />
              ตำแหน่งโดยประมาณ
            </span>
            <span>{pin ? "ลากหมุดรูปบ้านเพื่อย้ายจุด" : "คลิกบนแผนที่เพื่อปักหมุด"}</span>
          </div>
        </div>

        {/* Nearest schools */}
        <div className="flex h-[360px] sm:h-[480px] flex-col overflow-hidden rounded-[2rem] border border-warm-accent bg-warm-cream">
          <div className="flex items-center justify-between border-b border-warm-accent px-5 py-3.5">
            <h3 className="text-sm font-bold text-warm-charcoal">เรียงจากใกล้ที่สุด</h3>
            {pin && (
              <span className="rounded-full bg-warm-charcoal px-2.5 py-0.5 text-xs font-semibold tabular-nums text-white">
                {nearby.length} แห่ง
              </span>
            )}
          </div>

          <div ref={listRef} className="relative flex-1 overflow-y-auto scrollbar-thin">
            {schools.length === 0 ? (
              <p className="p-5 text-sm text-warm-charcoal/60">
                {loading ? "กำลังโหลดรายชื่อโรงเรียน…" : "ไม่มีโรงเรียนตามตัวกรองที่เลือก"}
              </p>
            ) : !pin ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                <p className="text-sm text-warm-charcoal/60">
                  ปักหมุดบนแผนที่ หรือกด “ใช้ตำแหน่งของฉัน” แล้วรายชื่อโรงเรียนที่ใกล้ที่สุดจะขึ้นตรงนี้
                </p>
                <button
                  type="button"
                  onClick={onLocate}
                  disabled={locating}
                  className="inline-flex items-center gap-2 rounded-full bg-warm-charcoal px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-warm-charcoal/90 disabled:opacity-60 cursor-pointer"
                >
                  <LocateFixed className="size-4" />
                  {locating ? "กำลังหาตำแหน่ง…" : "ใช้ตำแหน่งของฉัน"}
                </button>
              </div>
            ) : nearby.length === 0 ? (
              <p className="p-5 text-sm text-warm-charcoal/60">
                ไม่มีโรงเรียนในระยะ {radiusKm} กม. ลองขยายรัศมี
              </p>
            ) : (
              nearby.map((school, i) => {
                const isSelected = selected?.id === school.id;
                const approximate = school.coords?.precision === "Approximate";
                const { primary, secondary } = schoolNames(school);
                const curricula = school.curricula?.length ? school.curricula : [school.curriculum].filter(Boolean);
                return (
                  <div
                    key={school.id}
                    data-school-id={school.id}
                    role="button"
                    tabIndex={0}
                    aria-pressed={isSelected}
                    onClick={() => setSelected({ id: school.id, from: "list" })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelected({ id: school.id, from: "list" });
                      }
                    }}
                    onMouseEnter={() => setHoveredId(school.id)}
                    onMouseLeave={() => setHoveredId(null)}
                    className={cn(
                      "relative flex gap-3 border-b border-warm-accent/60 px-4 py-3 transition-colors cursor-pointer outline-none focus-visible:bg-white",
                      isSelected ? "bg-white" : hoveredId === school.id ? "bg-white/70" : "hover:bg-white/70"
                    )}
                  >
                    {isSelected && <span className="absolute inset-y-0 left-0 w-1 bg-warm-bronze" />}
                    {/* Rank: the order is the point of this list */}
                    <span
                      className={cn(
                        "mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg text-xs font-bold tabular-nums",
                        isSelected ? "bg-warm-bronze text-white" : "bg-warm-charcoal/[0.06] text-warm-charcoal/70"
                      )}
                    >
                      {i + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-semibold leading-snug text-warm-charcoal line-clamp-1">{primary}</div>
                          {secondary && <div className="text-[11px] leading-snug text-warm-charcoal/50 line-clamp-1">{secondary}</div>}
                        </div>
                        <span
                          className="shrink-0 rounded-full bg-warm-bronze/10 px-2 py-0.5 text-[11px] font-bold tabular-nums text-warm-bronze"
                          title={approximate ? "ตำแหน่งโดยประมาณ" : undefined}
                        >
                          {approximate ? "≈ " : ""}
                          {formatDistance(distances.get(school.id) ?? 0)}
                        </span>
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1">
                        {curricula.slice(0, 2).map((c) => (
                          <span key={c} className="rounded-full bg-[#eef1f6] px-2 py-px text-[11px] font-semibold text-warm-charcoal">
                            {shortCurriculum(c)}
                          </span>
                        ))}
                        {curricula.length > 2 && (
                          <span className="rounded-full bg-warm-accent/50 px-2 py-px text-[11px] font-semibold text-warm-charcoal/60">
                            +{curricula.length - 2}
                          </span>
                        )}
                        <span className="ml-auto text-[11px] tabular-nums">
                          {school.tuitionStart > 0 ? (
                            <span className="font-semibold text-warm-charcoal">
                              {formatTuition(school.tuitionStart)}
                              <span className="font-normal text-warm-charcoal/50">/ปี</span>
                            </span>
                          ) : (
                            <span className="text-warm-charcoal/40">ยังไม่เปิดเผยค่าเทอม</span>
                          )}
                        </span>
                      </div>
                      {isSelected && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenSchool(school.id);
                          }}
                          className="mt-2.5 inline-flex items-center gap-1 rounded-full bg-warm-charcoal px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-warm-bronze cursor-pointer"
                        >
                          ดูรายละเอียดโรงเรียน
                          <ArrowRight className="size-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
