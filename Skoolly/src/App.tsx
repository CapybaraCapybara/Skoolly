import { useState, useEffect, useCallback, lazy, Suspense } from "react";
import { Navbar, type NavKey } from "@/components/layout/Navbar";
import { HomePage } from "@/pages/HomePage";
import { AuthModal } from "@/components/layout/AuthModal";
import { CompareBar } from "@/components/schools/CompareBar";
import { CompareLimitModal } from "@/components/schools/CompareLimitModal";
import { getSchools } from "@/api/schoolsApi";
import { MAX_COMPARE } from "@/constants";
import { COMPARE_GRADES } from "@/lib/calculatorUtils";
import type { School, View } from "@/types";

const AdminPage = lazy(() =>
  import("@/pages/AdminPage").then((m) => ({ default: m.AdminPage }))
);
// Only the home page is in the first bundle; the others load when they are opened
const SchoolDetailPage = lazy(() => import("@/pages/SchoolDetailPage").then((m) => ({ default: m.SchoolDetailPage })));
const CostCalculatorPage = lazy(() => import("@/pages/CostCalculatorPage").then((m) => ({ default: m.CostCalculatorPage })));
const FavoritesPage = lazy(() => import("@/pages/FavoritesPage").then((m) => ({ default: m.FavoritesPage })));
const ComparePage = lazy(() => import("@/pages/ComparePage").then((m) => ({ default: m.ComparePage })));
const LoginPage = lazy(() => import("@/pages/LoginPage").then((m) => ({ default: m.LoginPage })));
const ForumPage = lazy(() => import("@/pages/ForumPage").then((m) => ({ default: m.ForumPage })));

function parseHashView(): View {
  if (typeof window === "undefined") return "home";
  const hash = window.location.hash.replace(/^#\/?/, "");
  if (
    hash === "admin" ||
    hash === "supabase-admin" ||
    hash === "database" ||
    hash === "supabase" ||
    hash === "db" ||
    hash === "scrape" ||
    hash === "scraper"
  ) {
    return "admin";
  }
  if (hash === "forum") return "forum";
  if (hash === "calculator") return "calculator";
  if (hash.startsWith("calculator/")) {
    const schoolId = parseInt(hash.replace("calculator/", ""), 10);
    if (!isNaN(schoolId)) return { type: "calculator", schoolId };
  }
  if (hash === "favorites" || hash === "saved") return "favorites";
  if (hash === "compare" || hash.startsWith("compare/")) return "compare";
  if (hash === "login" || hash === "signin" || hash === "signup") return "login";
  if (hash.startsWith("school/")) {
    const id = parseInt(hash.replace("school/", ""), 10);
    if (!isNaN(id)) return { type: "school", id };
  }
  return "home";
}

/** Schools and tuition grade in a #compare/<id>,<id>?grade=5 link; null when the hash names no school */
function parseCompareLink(): { ids: number[]; grade: number | null } | null {
  const [, list, g] = window.location.hash.match(/^#\/?compare\/([\d,]+)(?:\?grade=(\d+))?/) ?? [];
  if (!list) return null;
  return {
    ids: [...new Set(list.split(",").filter(Boolean).map(Number))].slice(0, MAX_COMPARE),
    grade: COMPARE_GRADES.find((o) => o.value === Number(g))?.value ?? null,
  };
}

const compareHash = (ids: number[], grade: number | null) =>
  `#compare${ids.length ? `/${ids.join(",")}${grade ? `?grade=${grade}` : ""}` : ""}`;

export default function App() {
  const [view, setView] = useState<View>(() => parseHashView());
  const [compareIds, setCompareIds] = useState<number[]>(() => parseCompareLink()?.ids ?? []);
  const [compareGrade, setCompareGrade] = useState<number | null>(() => parseCompareLink()?.grade ?? null);
  const [missingCompare, setMissingCompare] = useState(0);
  // In-memory state for favorites (ready to sync with user_data.favorites in DB once logged in)
  const [favorites, setFavorites] = useState<Set<number>>(new Set());
  const [authModal, setAuthModal] = useState<string | null>(null);
  const [schools, setSchools] = useState<School[]>([]);
  const [schoolsState, setSchoolsState] = useState<"loading" | "ready" | "error">("loading");
  const [replaceLimitSchool, setReplaceLimitSchool] = useState<School | null>(null);

  // ── Sync with browser URL hash ──────────────────────────────────────────
  useEffect(() => {
    const onHashChange = () => {
      setView(parseHashView());
      const link = parseCompareLink();
      if (link) {
        setCompareIds(link.ids);
        setCompareGrade(link.grade);
        setMissingCompare(0);   // the count belongs to the last link; the check below sets it again for this one
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // ── One school list for the whole site (home, detail, compare) ─────────────
  const loadSchools = useCallback(() => {
    setSchoolsState("loading");
    getSchools()
      .then((data) => {
        setSchools(data);
        setSchoolsState("ready");
      })
      .catch(() => setSchoolsState("error"));
  }, []);
  useEffect(loadSchools, [loadSchools]);
  // A failed load (backend restarting) is tried again on the next page change; getMergedData drops the
  // failed promise, so this really refetches
  useEffect(() => {
    if (schoolsState === "error") loadSchools();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  // The compare page's address always names its schools and grade, so a refresh or a copied link opens the same table
  useEffect(() => {
    if (view === "compare") window.history.replaceState(null, "", compareHash(compareIds, compareGrade));
  }, [view, compareIds, compareGrade]);
  // Schools a link names that are closed or unknown are dropped, and the page says so
  useEffect(() => {
    if (schoolsState !== "ready") return;
    const known = compareIds.filter((id) => schools.some((s) => s.id === id));
    if (known.length === compareIds.length) return;
    setMissingCompare(compareIds.length - known.length);
    setCompareIds(known);
  }, [schoolsState, schools, compareIds]);

  const goHome = useCallback(() => {
    setView("home");
    if (window.location.hash) {
      window.history.pushState(null, "", window.location.pathname);
    }
    window.scrollTo(0, 0);
  }, []);

  const goFavorites = useCallback(() => {
    setView("favorites");
    window.location.hash = "favorites";
    window.scrollTo(0, 0);
  }, []);

  const goCompare = useCallback((ids: number[]) => {
    setMissingCompare(0);
    setCompareIds(ids);
    setView("compare");
    window.location.hash = compareHash(ids, compareGrade);
    window.scrollTo(0, 0);
  }, [compareGrade]);

  const goForum = useCallback(() => {
    setView("forum");
    window.location.hash = "forum";
    window.scrollTo(0, 0);
  }, []);

  const goCalculator = useCallback((schoolId?: number) => {
    setView(schoolId ? { type: "calculator", schoolId } : "calculator");
    // Keep the school in the hash, otherwise the hashchange listener resets the view and drops it
    window.location.hash = schoolId ? `calculator/${schoolId}` : "calculator";
    window.scrollTo(0, 0);
  }, []);

  const goSchool = useCallback((id: number) => {
    setView({ type: "school", id });
    window.location.hash = `school/${id}`;
    window.scrollTo(0, 0);
  }, []);

  const goAdmin = useCallback(() => {
    setView("admin");
    window.location.hash = "admin";
    window.scrollTo(0, 0);
  }, []);

  // Always opens on the sign-in form; the form links to sign-up
  const goLogin = useCallback(() => {
    setView("login");
    window.location.hash = "login";
    window.scrollTo(0, 0);
  }, []);

  const clearAllFavorites = useCallback(() => {
    setFavorites(new Set());
  }, []);

  const showAuth = useCallback((reason: string) => setAuthModal(reason), []);

  function toggleCompare(id: number) {
    // A school past the limit asks which one to swap out, from every page that offers compare
    if (!compareIds.includes(id) && compareIds.length >= MAX_COMPARE) {
      const school = schools.find((s) => s.id === id);
      if (school) setReplaceLimitSchool(school);
      return;
    }
    setCompareIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function toggleFavorite(id: number) {
    setFavorites((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  // If in admin view, render Database AdminPage in full screen
  if (view === "admin") {
    return (
      <Suspense
        fallback={
          <div className="min-h-screen grid place-items-center bg-[#f8f6f1] text-xs text-[#14284b]/60">
            กำลังโหลดหน้า admin…
          </div>
        }
      >
        <AdminPage onBack={goHome} />
      </Suspense>
    );
  }

  const currentNav: NavKey | null =
    view === "home" || (typeof view === "object" && view.type === "school")
      ? "home"
      : view === "calculator" || (typeof view === "object" && view.type === "calculator")
        ? "calculator"
        : view === "forum"
          ? "community"
          : view === "favorites" || view === "compare"
            ? view
            : null;

  const navBar = (
    <Navbar
      current={currentNav}
      onLogin={goLogin}
      compareCount={compareIds.length}
      favoritesCount={favorites.size}
      onFavorites={goFavorites}
      onCompare={() => goCompare(compareIds)}
      onCalculator={() => goCalculator()}
      onForum={goForum}
      onHome={goHome}
      onAdmin={goAdmin}
    />
  );

  let pageContent;
  if (view === "login") {
    // Shown with the normal navbar; #signup opens it in sign-up mode, #login / #signin in sign-in mode
    const authMode = window.location.hash.replace(/^#\/?/, "") === "signup" ? "signup" : "signin";
    pageContent = <LoginPage onNavigateHome={goHome} initialMode={authMode} />;
  } else if (view === "forum") {
    pageContent = <ForumPage />;
  } else if (view === "calculator" || (typeof view === "object" && view.type === "calculator")) {
    const initialId = typeof view === "object" && "schoolId" in view ? view.schoolId : undefined;
    pageContent = (
      <CostCalculatorPage
        initialSchoolId={initialId}
        onBack={goHome}
      />
    );
  } else if (typeof view === "object" && view.type === "school") {
    const school = schools.find((s) => s.id === view.id);
    pageContent = school ? (
      <SchoolDetailPage
        key={school.id}
        school={school}
        onBack={goHome}
        onForum={goForum}
        onOpenCalculator={() => goCalculator(school.id)}
        isCompared={compareIds.includes(school.id)}
        onToggleCompare={() => toggleCompare(school.id)}
      />
    ) : (
      // No fallback to another school: an unknown id or a failed load says so
      <div className="min-h-[60vh] flex flex-col items-center justify-center gap-3 text-sm text-slate-500">
        {schoolsState === "loading" ? (
          "กำลังโหลดข้อมูลโรงเรียน…"
        ) : (
          <>
            <span>{schoolsState === "error" ? "โหลดข้อมูลโรงเรียนไม่สำเร็จ" : "ไม่พบโรงเรียนนี้"}</span>
            <button onClick={goHome} className="font-semibold text-warm-bronze hover:underline">
              ← กลับไปหน้ารายชื่อ
            </button>
          </>
        )}
      </div>
    );
  } else if (view === "compare") {
    pageContent = (
      <ComparePage
        compareIds={compareIds}
        grade={compareGrade}
        onGradeChange={setCompareGrade}
        schools={schools}
        loadState={schoolsState}
        missingCount={missingCompare}
        onToggle={toggleCompare}
        onHome={goHome}
        onSchoolClick={goSchool}
        onOpenCalculator={goCalculator}
      />
    );
  } else if (view === "favorites") {
    pageContent = (
      <FavoritesPage
        schools={schools}
        favorites={favorites}
        compareIds={compareIds}
        onToggleFavorite={toggleFavorite}
        onToggleCompare={toggleCompare}
        onSchoolClick={goSchool}
        onOpenCalculator={goCalculator}
        onOpenCompare={(ids) => goCompare(ids?.length ? ids.slice(0, MAX_COMPARE) : compareIds)}
        onExplore={goHome}
        onClearAllFavorites={clearAllFavorites}
      />
    );
  } else {
    pageContent = (
      <HomePage
        schools={schools}
        loadState={schoolsState}
        compareIds={compareIds}
        favorites={favorites}
        onToggleCompare={toggleCompare}
        onToggleFavorite={toggleFavorite}
        onRestrictedAction={showAuth}
        onSchoolClick={goSchool}
        onOpenCalculator={() => goCalculator()}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-50">
      {navBar}
      <Suspense fallback={<div className="py-32 text-center text-sm text-warm-charcoal/50">กำลังโหลด…</div>}>
        {pageContent}
      </Suspense>

      {/* ── COMPARE BAR ───────────────────────────────────────────────────── */}
      {(view === "home" || view === "favorites") && compareIds.length > 0 && (
        <CompareBar
          compareIds={compareIds}
          schools={schools}
          onRemove={(id) => setCompareIds((p) => p.filter((x) => x !== id))}
          onClear={() => setCompareIds([])}
          onCompareClick={() => goCompare(compareIds)}
        />
      )}

      {/* ── 4TH SCHOOL LIMIT REPLACE MODAL ─────────────────────────────────── */}
      {replaceLimitSchool && (
        <CompareLimitModal
          currentSchools={schools.filter((s) => compareIds.includes(s.id))}
          newSchool={replaceLimitSchool}
          onReplace={(removeId, addId) => {
            setCompareIds((prev) => [...prev.filter((id) => id !== removeId), addId]);
            setReplaceLimitSchool(null);
          }}
          onClose={() => setReplaceLimitSchool(null)}
        />
      )}

      {/* ── AUTH MODAL ────────────────────────────────────────────────────── */}
      {authModal && <AuthModal reason={authModal} onClose={() => setAuthModal(null)} />}
    </div>
  );
}
