import { useState, useMemo, useEffect, useDeferredValue } from "react";
import {
  Search,
  School,
  Globe,
  MapPin,
  Eye,
  CheckCircle2,
  AlertCircle,
  Link2Off,
  Filter,
  X,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  ArrowUpDown,
  Sparkles,
} from "lucide-react";
import type { OpecSchoolRecord } from "@/types/admin";

interface AdminSchoolsTableProps {
  schools: OpecSchoolRecord[];
  /** Closed by an admin; shown only when the status filter asks for them */
  closedSchools?: OpecSchoolRecord[];
  onSelectSchool: (school: OpecSchoolRecord) => void;
  onRefresh: () => void;
  onScrapeSchool?: (school: OpecSchoolRecord) => void;
}

type StatusFilter = "open" | "closed";
type StatFilter = "all" | "has_website" | "missing_en" | "missing_gps" | "missing_website";
export type SortOption =
  | "code_asc"
  | "code_desc"
  | "name_th_asc"
  | "name_th_desc"
  | "province_asc"
  | "province_desc"
  | "students_desc"
  | "students_asc"
  | "completion_asc"
  | "completion_desc";

export function AdminSchoolsTable({
  schools,
  closedSchools = [],
  onSelectSchool,
  onRefresh,
  onScrapeSchool,
}: AdminSchoolsTableProps) {
  const [activeStatFilter, setActiveStatFilter] = useState<StatFilter>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("open");
  const baseSchools = statusFilter === "closed" ? closedSchools : schools;
  const [search, setSearch] = useState("");
  // Keep typing responsive: re-filter the full dataset off the keystroke's render.
  const deferredSearch = useDeferredValue(search);
  const [selectedProvince, setSelectedProvince] = useState<string>("ALL");
  const [sortBy, setSortBy] = useState<SortOption>("code_asc");
  const [pageSize, setPageSize] = useState<number>(100);
  const [currentPage, setCurrentPage] = useState<number>(1);

  // Provinces list
  const provincesList = useMemo(() => {
    const set = new Set<string>();
    baseSchools.forEach((s) => {
      if (s.province) set.add(s.province.trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, "th"));
  }, [baseSchools]);

  // Quick stat counts
  const statCounts = useMemo(() => {
    let hasWeb = 0;
    let missingWeb = 0;
    let missingEn = 0;
    let missingGps = 0;

    baseSchools.forEach((s) => {
      if (s.website && s.website.trim()) hasWeb++;
      else missingWeb++;

      if (!s.school_name_en || !s.school_name_en.trim()) missingEn++;
      if (!s.latitude || !s.longitude || s.gps_precision !== "Exact") missingGps++;
    });

    return {
      all: baseSchools.length,
      hasWebsite: hasWeb,
      missingEn,
      missingGps,
      provinces: provincesList.length,
      missingWebsite: missingWeb,
    };
  }, [baseSchools, provincesList]);

  // Filter, Search, and Sort logic
  const filteredSchools = useMemo(() => {
    const list = baseSchools.filter((s) => {
      // 1. Stat Card Filter
      if (activeStatFilter === "has_website" && (!s.website || !s.website.trim())) return false;
      if (activeStatFilter === "missing_website" && s.website && s.website.trim()) return false;
      if (activeStatFilter === "missing_en" && s.school_name_en && s.school_name_en.trim()) return false;
      if (activeStatFilter === "missing_gps" && s.latitude && s.longitude && s.gps_precision === "Exact")
        return false;

      // 2. Province Filter
      if (selectedProvince !== "ALL" && s.province?.trim() !== selectedProvince) return false;

      // 3. Search Query
      if (deferredSearch.trim()) {
        const q = deferredSearch.toLowerCase();
        const matchTh = s.school_name_th?.toLowerCase().includes(q);
        const matchEn = s.school_name_en?.toLowerCase().includes(q);
        const matchCode = s.school_code?.includes(q);
        const matchProv = s.province?.toLowerCase().includes(q);
        const matchDist = s.district?.toLowerCase().includes(q);
        if (!matchTh && !matchEn && !matchCode && !matchProv && !matchDist) return false;
      }

      return true;
    });

    // Helper: calculate data completeness score (higher = more complete)
    const getCompletenessScore = (s: OpecSchoolRecord) => {
      let score = 0;
      if (s.school_name_en && s.school_name_en.trim()) score += 2;
      if (s.website && s.website.trim()) score += 2;
      if (s.latitude && s.longitude) {
        score += s.gps_precision === "Exact" ? 2 : 1;
      }
      return score;
    };

    // Sort
    return list.sort((a, b) => {
      switch (sortBy) {
        case "code_asc":
          return (a.school_code || "").localeCompare(b.school_code || "", undefined, { numeric: true });
        case "code_desc":
          return (b.school_code || "").localeCompare(a.school_code || "", undefined, { numeric: true });
        case "name_th_asc":
          return (a.school_name_th || "").localeCompare(b.school_name_th || "", "th");
        case "name_th_desc":
          return (b.school_name_th || "").localeCompare(a.school_name_th || "", "th");
        case "province_asc":
          return (a.province || "").localeCompare(b.province || "", "th") || (a.school_name_th || "").localeCompare(b.school_name_th || "", "th");
        case "province_desc":
          return (b.province || "").localeCompare(a.province || "", "th") || (b.school_name_th || "").localeCompare(a.school_name_th || "", "th");
        case "students_desc":
          return (Number(b.student_count) || 0) - (Number(a.student_count) || 0);
        case "students_asc":
          return (Number(a.student_count) || 0) - (Number(b.student_count) || 0);
        case "completion_asc": // ขาดข้อมูลเยอะสุดขึ้นก่อน (score น้อยสุด)
          return getCompletenessScore(a) - getCompletenessScore(b);
        case "completion_desc": // ข้อมูลครบถ้วนขึ้นก่อน
          return getCompletenessScore(b) - getCompletenessScore(a);
        default:
          return 0;
      }
    });
  }, [baseSchools, activeStatFilter, selectedProvince, deferredSearch, sortBy]);

  // Reset to page 1 when filter changes
  useEffect(() => {
    setCurrentPage(1);
  }, [activeStatFilter, statusFilter, selectedProvince, deferredSearch, pageSize]);

  // Pagination slice
  const totalPages = Math.max(1, Math.ceil(filteredSchools.length / pageSize));
  const paginatedSchools = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredSchools.slice(start, start + pageSize);
  }, [filteredSchools, currentPage, pageSize]);

  const statFilterLabels: Record<StatFilter, string> = {
    all: "โรงเรียนทั้งหมด",
    has_website: "มีเว็บไซต์แล้ว",
    missing_en: "ยังไม่มีชื่อภาษาอังกฤษ",
    missing_gps: "ยังไม่มีพิกัด GPS ระดับอาคาร",
    missing_website: "ยังไม่มีเว็บไซต์",
  };

  return (
    <div className="space-y-6">
      {/* 6 Clickable Stat Filter Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3.5">
        <button
          type="button"
          onClick={() => setActiveStatFilter("all")}
          className={`w-full text-left p-4 rounded-2xl border cursor-pointer transition-all shadow-[0_1px_3px_rgba(28,25,23,0.03)] ${
            activeStatFilter === "all"
              ? "bg-[#faf7f2] border-warm-bronze ring-2 ring-warm-bronze/30 shadow-sm"
              : "bg-white border-[#e2d8c7] hover:border-warm-bronze hover:shadow-xs"
          }`}
        >
          <div className="flex items-center justify-between mb-2">
            <School className="w-4 h-4 text-warm-bronze" />
            <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${
              activeStatFilter === "all"
                ? "text-stone-900 bg-warm-bronze/20 border-warm-bronze/40"
                : "text-warm-bronze bg-warm-bronze/10 border-warm-bronze/20"
            }`}>
              {activeStatFilter === "all" ? "เลือกอยู่" : "กรอง"}
            </span>
          </div>
          <div className="text-xl lg:text-2xl font-bold text-warm-charcoal">
            {statCounts.all.toLocaleString()}
          </div>
          <div className="text-xs font-medium text-[#78716c] truncate">
            โรงเรียนทั้งหมด
          </div>
        </button>

        <button
          type="button"
          onClick={() => setActiveStatFilter("has_website")}
          className={`w-full text-left p-4 rounded-2xl border cursor-pointer transition-all shadow-[0_1px_3px_rgba(28,25,23,0.03)] ${
            activeStatFilter === "has_website"
              ? "bg-teal-50/70 border-teal-600 ring-2 ring-teal-600/30 shadow-sm"
              : "bg-white border-[#e2d8c7] hover:border-teal-600 hover:shadow-xs"
          }`}
        >
          <div className="flex items-center justify-between mb-2">
            <Globe className="w-4 h-4 text-teal-600" />
            <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${
              activeStatFilter === "has_website"
                ? "text-teal-900 bg-teal-100 border-teal-300"
                : "text-teal-700 bg-teal-50 border-teal-200"
            }`}>
              {activeStatFilter === "has_website" ? "เลือกอยู่" : "กรอง"}
            </span>
          </div>
          <div className="text-xl lg:text-2xl font-bold text-warm-charcoal">
            {statCounts.hasWebsite}
          </div>
          <div className="text-xs font-medium text-[#78716c] truncate">
            มี Website แล้ว
          </div>
        </button>

        <button
          type="button"
          onClick={() => setActiveStatFilter("missing_en")}
          className={`w-full text-left p-4 rounded-2xl border cursor-pointer transition-all shadow-[0_1px_3px_rgba(28,25,23,0.03)] ${
            activeStatFilter === "missing_en"
              ? "bg-amber-50/70 border-amber-600 ring-2 ring-amber-600/30 shadow-sm"
              : "bg-white border-[#e2d8c7] hover:border-amber-600 hover:shadow-xs"
          }`}
        >
          <div className="flex items-center justify-between mb-2">
            <AlertCircle className="w-4 h-4 text-amber-600" />
            <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${
              activeStatFilter === "missing_en"
                ? "text-amber-900 bg-amber-100 border-amber-300"
                : "text-amber-700 bg-amber-50 border-amber-200"
            }`}>
              {activeStatFilter === "missing_en" ? "เลือกอยู่" : "กรอง"}
            </span>
          </div>
          <div className="text-xl lg:text-2xl font-bold text-warm-charcoal">
            {statCounts.missingEn}
          </div>
          <div className="text-xs font-medium text-[#78716c] truncate">
            ไม่มีชื่อ EN
          </div>
        </button>

        <button
          type="button"
          onClick={() => setActiveStatFilter("missing_gps")}
          className={`w-full text-left p-4 rounded-2xl border cursor-pointer transition-all shadow-[0_1px_3px_rgba(28,25,23,0.03)] ${
            activeStatFilter === "missing_gps"
              ? "bg-rose-50/70 border-rose-600 ring-2 ring-rose-600/30 shadow-sm"
              : "bg-white border-[#e2d8c7] hover:border-rose-600 hover:shadow-xs"
          }`}
        >
          <div className="flex items-center justify-between mb-2">
            <MapPin className="w-4 h-4 text-rose-600" />
            <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${
              activeStatFilter === "missing_gps"
                ? "text-rose-900 bg-rose-100 border-rose-300"
                : "text-rose-700 bg-rose-50 border-rose-200"
            }`}>
              {activeStatFilter === "missing_gps" ? "เลือกอยู่" : "กรอง"}
            </span>
          </div>
          <div className="text-xl lg:text-2xl font-bold text-warm-charcoal">
            {statCounts.missingGps}
          </div>
          <div className="text-xs font-medium text-[#78716c] truncate">
            ไม่มี/GPS ประมาณการ
          </div>
        </button>

        <button
          type="button"
          onClick={() => setSelectedProvince("ALL")}
          className="w-full text-left p-4 rounded-2xl bg-white border border-[#e2d8c7] hover:border-[#456ca6] hover:shadow-xs transition-all cursor-pointer shadow-[0_1px_3px_rgba(28,25,23,0.03)]"
        >
          <div className="flex items-center justify-between mb-2">
            <MapPin className="w-4 h-4 text-[#456ca6]" />
            <span className="text-[11px] font-bold text-[#456ca6] bg-[#456ca6]/10 px-2 py-0.5 rounded-full border border-[#456ca6]/20">
              จังหวัด
            </span>
          </div>
          <div className="text-xl lg:text-2xl font-bold text-warm-charcoal">
            {statCounts.provinces}
          </div>
          <div className="text-xs text-[#78716c] font-medium truncate">
            ครอบคลุมทั่วประเทศ
          </div>
        </button>

        <button
          type="button"
          onClick={() => setActiveStatFilter("missing_website")}
          className={`w-full text-left p-4 rounded-2xl border cursor-pointer transition-all shadow-[0_1px_3px_rgba(28,25,23,0.03)] ${
            activeStatFilter === "missing_website"
              ? "bg-rose-50/70 border-rose-600 ring-2 ring-rose-600/30 shadow-sm"
              : "bg-white border-[#e2d8c7] hover:border-rose-600 hover:shadow-xs"
          }`}
        >
          <div className="flex items-center justify-between mb-2">
            <Link2Off className="w-4 h-4 text-rose-600" />
            <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${
              activeStatFilter === "missing_website"
                ? "text-rose-900 bg-rose-100 border-rose-300"
                : "text-rose-700 bg-rose-50 border-rose-200"
            }`}>
              {activeStatFilter === "missing_website" ? "เลือกอยู่" : "กรอง"}
            </span>
          </div>
          <div className="text-xl lg:text-2xl font-bold text-warm-charcoal">
            {statCounts.missingWebsite}
          </div>
          <div className="text-xs text-[#78716c] font-medium truncate">
            ยังไม่มี Website
          </div>
        </button>
      </div>

      {/* Active Filter Indicator */}
      {activeStatFilter !== "all" && (
        <div className="p-3.5 bg-warm-cream border border-warm-accent rounded-2xl flex items-center justify-between shadow-xs">
          <div className="flex items-center gap-2.5 text-xs text-warm-charcoal font-medium">
            <Filter className="w-4 h-4 text-warm-bronze" />
            <span>กรอง: <strong>{statFilterLabels[activeStatFilter]}</strong></span>
            <span className="px-2.5 py-0.5 bg-warm-charcoal text-white rounded-full text-xs font-bold">
              {filteredSchools.length} แห่ง
            </span>
          </div>
          <button
            type="button"
            onClick={() => setActiveStatFilter("all")}
            className="px-3 py-1 bg-white hover:bg-white border border-warm-accent text-warm-charcoal rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-xs transition-colors"
          >
            <X className="w-3.5 h-3.5" /> ล้างตัวกรอง
          </button>
        </div>
      )}

      {/* Controls Bar: Search, Province Dropdown, Refresh */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 bg-white border border-[#e2d8c7] rounded-2xl shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
        <div className="flex flex-wrap items-center gap-3 flex-1 min-w-[280px]">
          {/* Search Box */}
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-[#a8a29e] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ค้นหาชื่อโรงเรียน (ไทย/EN), รหัส สช., อำเภอ, จังหวัด..."
              className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-[#dcd1bf] bg-white text-xs text-warm-charcoal placeholder:text-[#a8a29e] focus:outline-none focus:ring-2 focus:ring-warm-bronze/30 focus:border-warm-bronze"
            />
          </div>

          {/* Province Dropdown */}
          <div className="w-44">
            <select
              value={selectedProvince}
              onChange={(e) => setSelectedProvince(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl border border-[#dcd1bf] bg-white text-xs text-warm-charcoal focus:outline-none focus:ring-2 focus:ring-warm-bronze/30 focus:border-warm-bronze"
            >
              <option value="ALL">ทุกจังหวัด ({baseSchools.length})</option>
              {provincesList.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>

          {/* Status: open schools by default; closed ones only on request */}
          <div className="w-36">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
              aria-label="สถานะโรงเรียน"
              className="w-full px-3 py-2.5 rounded-xl border border-[#dcd1bf] bg-white text-xs text-warm-charcoal focus:outline-none focus:ring-2 focus:ring-warm-bronze/30 focus:border-warm-bronze"
            >
              <option value="open">เปิดอยู่ ({schools.length})</option>
              <option value="closed">ซ่อนอยู่ ({closedSchools.length})</option>
            </select>
          </div>

          {/* Sort By Dropdown */}
          <div className="w-48 relative">
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortOption)}
              className="w-full pl-8 pr-3 py-2.5 rounded-xl border border-[#dcd1bf] bg-white/70 text-xs font-semibold text-warm-charcoal focus:outline-none focus:ring-2 focus:ring-warm-bronze/30 focus:border-warm-bronze"
              title="จัดเรียงลำดับข้อมูล"
            >
              <option value="code_asc">เรียงตามรหัส สช. (น้อย ➔ มาก)</option>
              <option value="code_desc">เรียงตามรหัส สช. (มาก ➔ น้อย)</option>
              <option value="name_th_asc">ชื่อโรงเรียน (ก ➔ ฮ)</option>
              <option value="name_th_desc">ชื่อโรงเรียน (ฮ ➔ ก)</option>
              <option value="province_asc">เรียงตามจังหวัด (ก ➔ ฮ)</option>
              <option value="province_desc">เรียงตามจังหวัด (ฮ ➔ ก)</option>
              <option value="completion_asc">ขาดข้อมูลมากสุดก่อน</option>
              <option value="completion_desc">ข้อมูลครบก่อน</option>
              <option value="students_desc">จำนวนนักเรียน (มาก ➔ น้อย)</option>
              <option value="students_asc">จำนวนนักเรียน (น้อย ➔ มาก)</option>
            </select>
            <ArrowUpDown className="w-3.5 h-3.5 text-[#78716c] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          </div>
        </div>

        <div className="flex items-center gap-3">
          <span className="text-xs text-[#78716c] font-medium">
            แสดง <strong>{filteredSchools.length}</strong> จาก {baseSchools.length} แห่ง
          </span>

          <button
            type="button"
            onClick={onRefresh}
            className="p-2.5 bg-[#f5ede0] border border-[#e2d8c7] hover:bg-warm-accent text-warm-charcoal rounded-xl text-xs font-bold transition-colors flex items-center gap-1.5 shadow-xs"
            title="รีเฟรชข้อมูล"
          >
            <RefreshCw className="w-4 h-4 text-[#78716c]" />
          </button>
        </div>
      </div>

      {/* Main Table */}
      <div className="bg-white border border-[#e2d8c7] rounded-2xl shadow-[0_1px_4px_rgba(28,25,23,0.04)] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[#e2d8c7] bg-[#f8f4ed] text-[#57534e] font-bold text-xs uppercase tracking-wider select-none">
                <th className="py-3 px-3 w-12 text-center">#</th>
                <th
                  onClick={() => setSortBy(sortBy === "code_asc" ? "code_desc" : "code_asc")}
                  className="py-3 px-3 w-28 cursor-pointer hover:text-warm-charcoal hover:bg-warm-accent/40 transition-colors"
                  title="คลิกเพื่อจัดเรียงตามรหัส สช."
                >
                  <div className="flex items-center gap-1">
                    <span>รหัส สช.</span>
                    <ArrowUpDown className={`w-3 h-3 ${sortBy.startsWith("code") ? "text-warm-bronze" : "text-[#a8a29e]"}`} />
                  </div>
                </th>
                <th
                  onClick={() => setSortBy(sortBy === "name_th_asc" ? "name_th_desc" : "name_th_asc")}
                  className="py-3 px-4 min-w-[280px] cursor-pointer hover:text-warm-charcoal hover:bg-warm-accent/40 transition-colors"
                  title="คลิกเพื่อจัดเรียงตามชื่อโรงเรียน"
                >
                  <div className="flex items-center gap-1">
                    <span>ชื่อโรงเรียน</span>
                    <ArrowUpDown className={`w-3 h-3 ${sortBy.startsWith("name") ? "text-warm-bronze" : "text-[#a8a29e]"}`} />
                  </div>
                </th>
                <th
                  onClick={() => setSortBy(sortBy === "province_asc" ? "province_desc" : "province_asc")}
                  className="py-3 px-3 min-w-[150px] cursor-pointer hover:text-warm-charcoal hover:bg-warm-accent/40 transition-colors"
                  title="คลิกเพื่อจัดเรียงตามจังหวัด"
                >
                  <div className="flex items-center gap-1">
                    <span>ที่ตั้ง / จังหวัด</span>
                    <ArrowUpDown className={`w-3 h-3 ${sortBy.startsWith("province") ? "text-warm-bronze" : "text-[#a8a29e]"}`} />
                  </div>
                </th>
                <th
                  onClick={() => setSortBy(sortBy === "completion_asc" ? "completion_desc" : "completion_asc")}
                  className="py-3 px-4 min-w-[200px] cursor-pointer hover:text-warm-charcoal hover:bg-warm-accent/40 transition-colors"
                  title="คลิกเพื่อจัดเรียงตามความสมบูรณ์ของข้อมูล"
                >
                  <div className="flex items-center gap-1">
                    <span>ความครบของข้อมูล</span>
                    <ArrowUpDown className={`w-3 h-3 ${sortBy.startsWith("completion") ? "text-warm-bronze" : "text-[#a8a29e]"}`} />
                  </div>
                </th>
                <th className="py-3 px-3 text-center whitespace-nowrap">ดูข้อมูล</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#ece4d8]">
              {paginatedSchools.length > 0 ? (
                paginatedSchools.map((s, idx) => {
                  const hasEnName = Boolean(s.school_name_en && s.school_name_en.trim());
                  const hasWebsite = Boolean(s.website && s.website.trim());
                  const hasGps = Boolean(s.latitude && s.longitude);
                  const isExactGps = hasGps && s.gps_precision === "Exact";
                  const isApproxGps = hasGps && s.gps_precision !== "Exact";
                  const isComplete = hasEnName && hasWebsite && isExactGps;

                  return (
                    <tr
                      key={s.school_code || idx}
                      onClick={() => onSelectSchool(s)}
                      className="hover:bg-[#f7f2ea]/80 transition-colors odd:bg-white even:bg-[#faf7f2]/40 cursor-pointer group"
                    >
                      <td className="py-3.5 px-3 text-center text-[#a8a29e] font-mono">
                        {(currentPage - 1) * pageSize + idx + 1}
                      </td>
                      <td className="py-3.5 px-3 font-mono font-bold text-[#78716c]">
                        {s.school_code}
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="font-bold text-warm-charcoal group-hover:text-warm-bronze transition-colors">
                          {s.school_name_th}
                          {s.status === "archived" ? (
                            <span className="ml-2 rounded-full bg-rose-50 border border-rose-200 px-2 py-0.5 text-[10px] font-bold text-rose-700">
                              ซ่อนอยู่
                            </span>
                          ) : (
                            s.opec_missing_since && (
                              <span className="ml-2 rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                                ไม่อยู่ใน OPEC แล้ว
                              </span>
                            )
                          )}
                        </div>
                        <div className="text-xs text-[#78716c] truncate max-w-md">
                          {hasEnName ? (
                            s.school_name_en
                          ) : (
                            <span className="text-amber-700 italic">ยังไม่มีชื่อภาษาอังกฤษ</span>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-3">
                        <div className="font-bold text-warm-charcoal">
                          {s.province}
                        </div>
                        <div className="text-xs text-[#78716c]">
                          {s.district ? `${s.district}` : "—"}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        {isComplete ? (
                          <span className="inline-flex items-center gap-1.5 text-teal-800 font-bold text-xs bg-teal-50 px-3 py-1 rounded-full border border-teal-200 shadow-2xs">
                            <CheckCircle2 className="w-3.5 h-3.5 text-teal-600" />
                            <span>ข้อมูลครบ</span>
                          </span>
                        ) : (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {!hasEnName && (
                              <span className="inline-flex items-center gap-1 text-amber-800 font-bold text-[11px] bg-amber-50 px-2 py-0.5 rounded-md border border-amber-200">
                                ขาดชื่อ EN
                              </span>
                            )}
                            {!hasWebsite && (
                              <span className="inline-flex items-center gap-1 text-rose-800 font-bold text-[11px] bg-rose-50 px-2 py-0.5 rounded-md border border-rose-200">
                                ขาดเว็บไซต์
                              </span>
                            )}
                            {!hasGps && (
                              <span className="inline-flex items-center gap-1 text-red-800 font-bold text-[11px] bg-red-50 px-2 py-0.5 rounded-md border border-red-200">
                                ขาด GPS
                              </span>
                            )}
                            {isApproxGps && (
                              <span className="inline-flex items-center gap-1 text-warm-bronze font-bold text-[11px] bg-warm-card px-2 py-0.5 rounded-md border border-warm-accent" title="พิกัดระดับตำบลหรืออำเภอ">
                                GPS โดยประมาณ
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-3 text-center" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onSelectSchool(s)}
                            className="px-3 py-1.5 bg-white/70 hover:bg-warm-charcoal hover:text-white border border-warm-accent text-warm-charcoal rounded-full text-xs font-semibold whitespace-nowrap transition-colors inline-flex items-center gap-1"
                          >
                            <Eye className="w-3.5 h-3.5 text-warm-bronze" />
                            <span>ดูข้อมูล</span>
                          </button>

                          {onScrapeSchool && s.website && (
                            <button
                              type="button"
                              onClick={() => onScrapeSchool(s)}
                              className="group px-3 py-1.5 bg-white/70 hover:bg-warm-bronze hover:text-white border border-warm-accent text-warm-charcoal rounded-full text-xs font-semibold whitespace-nowrap transition-colors inline-flex items-center gap-1"
                              title="เริ่มดึงข้อมูลค่าเทอมจากเว็บไซต์"
                            >
                              <Sparkles className="w-3.5 h-3.5 text-warm-bronze group-hover:text-white" />
                              <span className="hidden sm:inline">Scrape</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={6} className="text-center py-16 text-[#a8a29e] italic">
                    ไม่พบโรงเรียนที่ตรงกับเงื่อนไขการค้นหา
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination & Page Size */}
        <div className="p-4.5 border-t border-warm-accent flex flex-wrap items-center justify-between gap-3 bg-warm-cream/60">
          <div className="flex items-center gap-2 text-xs text-[#78716c]">
            <span>แสดงหน้าละ:</span>
            <select
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
              className="px-3 py-1.5 rounded-xl border border-warm-accent bg-white text-xs text-warm-charcoal font-medium focus:outline-none focus:ring-2 focus:ring-warm-bronze/40"
            >
              <option value={25}>25 รายการ</option>
              <option value={50}>50 รายการ</option>
              <option value={100}>100 รายการ</option>
              <option value={200}>200 รายการ</option>
              <option value={1000}>แสดงทั้งหมด ({baseSchools.length} โรงเรียน)</option>
            </select>
            <span>
              หน้า <strong>{currentPage}</strong> จาก {totalPages}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              disabled={currentPage === 1}
              className="p-2 rounded-xl border border-warm-accent bg-white text-warm-charcoal hover:bg-warm-cream disabled:opacity-40 transition-colors shadow-xs"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="px-3 py-1 font-mono text-xs font-bold text-warm-charcoal">
              {currentPage} / {totalPages}
            </span>
            <button
              type="button"
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              disabled={currentPage === totalPages}
              className="p-2 rounded-xl border border-warm-accent bg-white text-warm-charcoal hover:bg-warm-cream disabled:opacity-40 transition-colors shadow-xs"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
