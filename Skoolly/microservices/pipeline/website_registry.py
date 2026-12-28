"""
website_registry.py
The website registry (school_data.official_website_registry), one row per school:
- the link an admin locked, which every later website run keeps (fetch_official_websites)
- what came back the last time the link was opened
The link the site shows is schools.official_website_url; a link needs no admin to go live.
"""

import re
import threading
import time
from typing import Dict, Any
from concurrent.futures import ThreadPoolExecutor, as_completed
from data_manager import load_schools, save_schools
from supabase_sync import get_current_dsn, psycopg, dict_row, db_connect, admin_edit
from fetch_official_websites import ADMIN_SOURCES, reset_verified_registry, check_link

health_lock = threading.Lock()
health_state: Dict[str, Any] = {
    "is_running": False,
    "current": 0,
    "total": 0,
    "percent": 0,
    "broken_count": 0,
    "healthy_count": 0,
    "message": "",
    "last_run_at": None,
}

def get_full_registry_status() -> Dict[str, Any]:
    """
    Every school's link: where it came from, whether an admin locked it, and its last link check.
    """
    schools = load_schools() or []
    
    # Also fetch from Supabase if connected
    dsn = get_current_dsn()
    db_schools_map = {}
    db_registry_map = {}
    if dsn and psycopg:
        try:
            with db_connect(dsn, row_factory=dict_row) as conn:
                with conn.cursor() as cur:
                    # 1. Active schools
                    cur.execute("SELECT opec_school_code, name_th, name_en, official_website_url, website_source, province, "
                                "current_published_version_id::text AS version_id FROM school_data.schools")
                    for row in cur.fetchall():
                        db_schools_map[row["opec_school_code"]] = row
                    
                    # 2. Permanent Official Website Registry
                    cur.execute("SELECT school_code, school_name_th, school_name_en, website_url, is_verified, source, verified_by, http_status, last_checked_at, is_broken, error_reason FROM school_data.official_website_registry")
                    for row in cur.fetchall():
                        db_registry_map[row["school_code"]] = row
        except Exception as e:
            print("[Website Registry] Error reading Supabase:", e)

    items = []
    locked_count = auto_count = missing_count = 0

    for s in schools:
        code = str(s.get("school_code") or s.get("opec_school_code") or "")
        db_s = db_schools_map.get(code, {})
        db_reg = db_registry_map.get(code, {})

        # Priority of URLs: what the site uses now (the website step's decision, health-checked on
        # the same run), then the registry and the local JSON
        current_url = db_s.get("official_website_url") or db_reg.get("website_url") or s.get("website") or ""
        source = db_s.get("website_source") or db_reg.get("source") or s.get("website_source") or "Not Checked"

        # Locked: the links _read_registry() keeps as admin_links. The first import's rows are is_verified too,
        # by 'Initial Seed', but no admin chose those and a run may replace them.
        is_locked = source in ADMIN_SOURCES or bool(
            db_reg.get("is_verified") and db_reg.get("verified_by") == "Admin"
            and (db_reg.get("website_url") or "").rstrip("/") == current_url.rstrip("/"))
        if not current_url:
            missing_count += 1
        elif is_locked:
            locked_count += 1
        else:
            auto_count += 1

        # Health Check data
        is_broken = bool(db_reg.get("is_broken"))
        http_status = db_reg.get("http_status")
        error_reason = db_reg.get("error_reason") or ""
        last_chk = db_reg.get("last_checked_at")
        last_chk_str = ""
        last_chk_display = ""
        if last_chk:
            try:
                last_chk_str = last_chk.isoformat()
                last_chk_display = last_chk.strftime("%d/%m/%Y %H:%M:%S")
            except Exception:
                last_chk_str = str(last_chk)
                last_chk_display = str(last_chk)

        items.append({
            "school_code": code,
            "school_name_th": s.get("school_name_th") or db_s.get("name_th") or db_reg.get("school_name_th") or "",
            "school_name_en": s.get("school_name_en") or db_s.get("name_en") or db_reg.get("school_name_en") or "",
            "province": s.get("province") or db_s.get("province") or "",
            "website": current_url,
            "website_source": source,
            "is_locked": is_locked,
            "http_status": http_status,
            "is_broken": is_broken,
            "error_reason": error_reason,
            "last_checked_at": last_chk_str,
            "last_checked_at_display": last_chk_display,
            "version_id": db_s.get("version_id"),   # the published version the page shows; sent back on save
        })

    broken_count = sum(1 for i in items if i.get("is_broken"))
    healthy_count = sum(1 for i in items if i.get("website") and not i.get("is_broken") and i.get("http_status") is not None)

    return {
        "total": len(items),
        "with_website": locked_count + auto_count,
        "locked_count": locked_count,
        "auto_count": auto_count,
        "missing_count": missing_count,
        "broken_count": broken_count,
        "healthy_count": healthy_count,
        "health_state": get_health_state(),
        "items": items,
    }

# The admin-confirmed URL of one school; every later website run keeps it (fetch_official_websites)
_REGISTRY_UPSERT = """
    INSERT INTO school_data.official_website_registry
        (school_code, school_name_th, school_name_en, website_url, is_verified, source, verified_at, verified_by, updated_at)
    VALUES
        (%(code)s, %(name_th)s, %(name_en)s, %(web)s, %(is_verified)s, %(src)s,
         CASE WHEN %(is_verified)s THEN NOW() ELSE NULL END, 'Admin', NOW())
    ON CONFLICT (school_code) DO UPDATE
    SET
        website_url = EXCLUDED.website_url,
        is_verified = EXCLUDED.is_verified,
        source = EXCLUDED.source,
        verified_at = CASE WHEN EXCLUDED.is_verified THEN NOW() ELSE school_data.official_website_registry.verified_at END,
        verified_by = 'Admin',
        updated_at = NOW()
    RETURNING verified_at
"""


def _keep_local_copies(school_code: str, website: str, source: str) -> None:
    """The local dataset follows the link the database now holds, and the website step drops its cached
    registry so its next run does not put the old URL back."""
    schools = load_schools()
    for s in schools:
        if s.get("school_code") == school_code:
            s["website"] = website
            s["website_source"] = source
            s["last_updated"] = time.strftime("%Y-%m-%d %H:%M:%S")
            save_schools(schools)
            break
    reset_verified_registry()


def verify_or_update_school_url(school_code: str, website: str, is_verified: bool = True,
                                expected_version_id: str | None = None) -> Dict[str, Any]:
    """An admin's link for one school. The URL registry and schools change in one transaction, which makes an
    'admin' version (admin_edit; VersionConflict when the page showed an older published version), then the
    local copies follow."""
    school_code = str(school_code).strip()
    website = (website or "").strip().rstrip('/')
    if website and not re.match(r"https?://", website, re.IGNORECASE):
        website = "https://" + website   # without it, a link on the page opens inside our own site
    source = "Verified Official Registry" if is_verified else "Manual Edit"

    with admin_edit(school_code, "edit_website", expected_version_id) as (cur, school):
        verified_at = cur.execute(_REGISTRY_UPSERT, {
            "code": school_code, "name_th": school["name_th"], "name_en": school["name_en"] or "",
            "web": website, "is_verified": is_verified, "src": source,
        }).fetchone()["verified_at"]
        version_id = cur.execute(
            """
            UPDATE school_data.schools
            SET official_website_url = %(web)s,
                website_source = %(src)s,
                website_confirmed_at = CASE WHEN %(is_verified)s THEN NOW() ELSE website_confirmed_at END,
                updated_at = NOW()
            WHERE school_id = %(id)s
            RETURNING current_published_version_id::text AS version_id
            """,
            {"web": website, "src": source, "id": school["school_id"], "is_verified": is_verified},
        ).fetchone()["version_id"]
    _keep_local_copies(school_code, website, source)

    return {
        "status": "success",
        "school_code": school_code,
        "website": website,
        "website_source": source,
        "is_verified": is_verified,
        "verified_at": verified_at.isoformat() if verified_at else "",
        "verified_at_display": verified_at.strftime("%d/%m/%Y %H:%M:%S") if verified_at else "",
        "verified_by": "Admin",
        "version_id": version_id,
    }


def remember_restored_url(school_code: str, website: str, source: str) -> None:
    """After a rollback brought back an older link: the registry and the local copies follow it, as they do
    for a link an admin typed, so the next website run does not undo the rollback."""
    with db_connect(get_current_dsn(), row_factory=dict_row) as conn:
        names = conn.execute("SELECT name_th, name_en FROM school_data.schools WHERE opec_school_code = %s",
                             (school_code,)).fetchone() or {}
        conn.execute(_REGISTRY_UPSERT, {"code": school_code, "name_th": names.get("name_th") or "",
                                        "name_en": names.get("name_en") or "", "web": website or "",
                                        "is_verified": True, "src": "Verified Official Registry"})
        conn.commit()
    _keep_local_copies(school_code, website or "", source or "Verified Official Registry")

def get_health_state() -> Dict[str, Any]:
    """Returns the current state of the health check background task."""
    return dict(health_state)

# check_link state -> (is_broken, reason shown in the admin link check)
HEALTH = {
    "ok": (False, "OK"),
    "blocked": (False, "Protected (Bot Shield)"),
    "chain": (False, "Incomplete Certificate Chain (browsers open it)"),
    "busy": (True, "Timeout / Server Error"),
    "cert": (True, "SSL Certificate Error"),
    "dead": (True, "Dead Link"),
    "": (False, "No URL"),   # the website step left this school without a link
}


def check_single_url_health(url: str, name_en: str = "") -> tuple[int, bool, str]:
    """
    Opens a school URL like a visitor would (GET, certificate checked; HEAD misreported pages that load),
    the same way the website step does: with the school's name, a "coming soon" page that names it is fine.
    Returns: (http_status, is_broken, reason)
    """
    if not url or not url.strip():
        return (0, False, "No URL")
    page = check_link(url, name_en)
    return (page.get("code") or 0, *HEALTH[page["state"]])


def save_link_health(schools, progress=None) -> int:
    """Stores what the website step saw when it opened each school's link (website_check) in the registry.
    An empty check on a school that still has a link means its lookup failed: its old result stays."""
    rows = [(s["school_code"], s.get("website_http_status") or 0, *HEALTH[s["website_check"]])
            for s in schools if s.get("website_check") in HEALTH and (s["website_check"] or not s.get("website"))]
    dsn = get_current_dsn()
    if not rows or not dsn or not psycopg:
        return 0
    try:
        return _write_health(dsn, rows)
    except Exception as e:   # like the other sync steps: report it, don't stop the steps after this one
        print("[Health Check] Error saving link checks:", e)
        if progress:
            progress("เกิดข้อผิดพลาดในการบันทึกผลตรวจลิงก์", 100, 100, f"Supabase error: {e}")
        return 0


def _write_health(dsn, rows) -> int:
    with db_connect(dsn) as conn:
        with conn.cursor() as cur:
            changed = 0
            for code, status_code, is_broken, reason in rows:
                # A school no admin has verified yet has no registry row: create it (unverified) so its check is kept
                cur.execute("""
                    INSERT INTO school_data.official_website_registry
                        (school_code, school_name_th, school_name_en, website_url, is_verified, source,
                         http_status, is_broken, error_reason, last_checked_at)
                    SELECT opec_school_code, name_th, name_en, COALESCE(official_website_url, ''), false, 'Website Step',
                           %(status)s, %(broken)s, %(reason)s, NOW()
                    FROM school_data.schools WHERE opec_school_code = %(code)s
                    ON CONFLICT (school_code) DO UPDATE
                    SET http_status = EXCLUDED.http_status,
                        is_broken = EXCLUDED.is_broken,
                        error_reason = EXCLUDED.error_reason,
                        last_checked_at = NOW()
                """, {"status": status_code, "broken": is_broken, "reason": reason, "code": code})
                changed += cur.rowcount
        conn.commit()
    return changed

def run_bulk_health_check() -> Dict[str, Any]:
    """
    Scans all registered school URLs in parallel using ThreadPoolExecutor,
    detecting dead links, 404s, timeouts, and updates Supabase.
    """
    with health_lock:
        if health_state["is_running"]:
            return {"status": "already_running"}
        health_state["is_running"] = True
    try:
        return _bulk_health_check()
    finally:
        health_state["is_running"] = False


def _bulk_health_check() -> Dict[str, Any]:
    dsn = get_current_dsn()
    if not dsn or not psycopg:
        return {"status": "error", "message": "Supabase not connected"}

    targets = []
    try:
        with db_connect(dsn, row_factory=dict_row) as conn:
            with conn.cursor() as cur:
                cur.execute("""
                    SELECT r.school_code, s.name_en,
                           -- the link the site shows, which the website step may have replaced
                           COALESCE(NULLIF(s.official_website_url, ''), r.website_url) AS website_url
                    FROM school_data.official_website_registry r
                    LEFT JOIN school_data.schools s ON s.opec_school_code = r.school_code
                    WHERE COALESCE(NULLIF(s.official_website_url, ''), r.website_url, '') != ''
                """)
                targets = cur.fetchall()
    except Exception as e:
        print("[Health Check] Error fetching targets:", e)
        return {"status": "error", "message": str(e)}

    total = len(targets)
    if total == 0:
        return {"status": "empty", "message": "No websites in registry to check"}

    health_state["current"] = 0
    health_state["total"] = total
    health_state["percent"] = 0
    health_state["broken_count"] = 0
    health_state["healthy_count"] = 0
    health_state["message"] = f"เริ่มต้นตรวจสุขภาพ {total} เว็บไซต์..."

    results = []
    def worker(item):
        code = item["school_code"]
        url = item["website_url"]
        status_code, is_broken, reason = check_single_url_health(url, item.get("name_en") or "")
        return code, status_code, is_broken, reason

    try:
        with ThreadPoolExecutor(max_workers=20) as executor:
            future_to_code = {executor.submit(worker, t): t["school_code"] for t in targets}
            for future in as_completed(future_to_code):
                try:
                    code, status_code, is_broken, reason = future.result()
                except Exception as e:
                    # one link that breaks the checker must not throw away the rest of the run
                    print(f"[Health Check] {future_to_code[future]}: {e}")
                    continue
                results.append((code, status_code, is_broken, reason))
                health_state["current"] = len(results)
                health_state["percent"] = int((len(results) / total) * 100)
                if is_broken:
                    health_state["broken_count"] += 1
                else:
                    health_state["healthy_count"] += 1
                health_state["message"] = f"ตรวจแล้ว {len(results)}/{total} แห่ง (พบปัญหา: {health_state['broken_count']} แห่ง)"

        _write_health(dsn, results)

        health_state["message"] = f"ตรวจเสร็จสมบูรณ์ {total} แห่ง! ปกติ {health_state['healthy_count']} แห่ง, มีปัญหา {health_state['broken_count']} แห่ง"
        health_state["last_run_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
    except Exception as e:
        print("[Health Check] Error during bulk check:", e)
        health_state["message"] = f"เกิดข้อผิดพลาด: {e}"

    return {
        "status": "completed",
        "total": total,
        "healthy_count": health_state["healthy_count"],
        "broken_count": health_state["broken_count"],
    }
