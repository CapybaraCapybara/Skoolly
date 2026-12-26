import ipaddress
import os
import sys
import time
import uuid
import threading
from datetime import date
from typing import List, Optional
from urllib.parse import urlsplit

import requests
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel

MICROSERVICES_DIR = os.path.dirname(os.path.abspath(__file__))
BASE_DIR = os.path.dirname(MICROSERVICES_DIR)
PIPELINE_DIR = os.path.join(MICROSERVICES_DIR, "pipeline")
# The pipeline modules import each other by bare name (`from data_manager import ...`), so this
# file does too. Importing them as `pipeline.x` as well loaded every module twice, each copy with
# its own caches, locks and database connections. Editors only find these modules with
# microservices/pipeline on their search path, hence the `type: ignore` on the imports below.
if PIPELINE_DIR not in sys.path:
    sys.path.insert(0, PIPELINE_DIR)

from data_manager import (DATA_FILE, MANUAL_PIN_SOURCE, load_schools, save_schools,  # type: ignore
                          set_manual_pin, clear_manual_pin, apply_manual_pins)
from fetch_opec import fetch_opec_schools, search_international_schools  # type: ignore
from fetch_official_websites import resolve_all_official_websites, resolve_single_school_by_code  # type: ignore
from enrich_school_names_en import enrich_all_school_names_en  # type: ignore
from enrich_school_gps import enrich_all_school_gps  # type: ignore
from supabase_sync import (  # type: ignore
    test_database_connection,
    initialize_schema_on_supabase,
    execute_opec_import,
    get_current_dsn,
    fetch_supabase_schools,
    clear_supabase_data,
    update_supabase_school_gps,
    update_supabase_school_websites,
    update_supabase_school_sources,
    fetch_pending_versions,
    approve_school_version,
    reject_school_version,
    fetch_scrape_logs,
    log_school_scrape,
    db_connect,
    fetch_curriculum_review,
    confirm_school_curriculums,
    clear_curriculums_confirmation,
    mark_opec_presence,
    close_school,
    reopen_school,
    fetch_school_history,
    fetch_school_versions,
    fetch_version_compare,
    fetch_published_detail,
    restore_school_version,
    VersionConflict,
)
from website_registry import (  # type: ignore
    get_full_registry_status,
    verify_or_update_school_url,
    remember_restored_url,
    run_bulk_health_check,
    get_health_state,
    save_link_health,
)
from enrich_from_isat import run_isat_enrichment  # type: ignore
from public_queries import fetch_published_fees, fetch_school_sources  # type: ignore

app = FastAPI(
    title="Skoolly School Service",
    description="The site's API: public school data, the admin pages and the data pipeline (OPEC, ISAT, websites, GPS)"
)

# The site reaches this API through Vite's /api proxy, from its own origin. A browser sends Origin with
# every POST/PUT/DELETE, so a page on another site (one that fires clear-data at 127.0.0.1:8004 while
# you have it open) is refused here. Scripts and curl send no Origin and still work.
WEB_PORT = int(os.environ.get("WEB_PORT", 8443))


def _our_site(origin: str) -> bool:
    """The Skoolly site on this machine or the local network (the port start-dev.bat serves it on)."""
    url = urlsplit(origin)
    if url.port != WEB_PORT:
        return False
    try:
        return ipaddress.ip_address(url.hostname or "").is_private
    except ValueError:
        return url.hostname == "localhost"


@app.middleware("http")
async def refuse_other_sites(request: Request, call_next):
    origin = request.headers.get("origin")
    if request.method not in ("GET", "HEAD", "OPTIONS") and origin and not _our_site(origin):
        return JSONResponse(status_code=403, content={"detail": "คำสั่งนี้ต้องมาจากหน้าเว็บ Skoolly"})
    return await call_next(request)


app.add_middleware(GZipMiddleware)   # the school list is ~930 KB of JSON, ~100 KB compressed


@app.exception_handler(VersionConflict)
async def stale_page(request: Request, exc: VersionConflict):
    """Another admin saved this school after the page loaded it (supabase_sync.admin_edit)."""
    return JSONResponse(status_code=409, content={"detail": str(exc)})

# Scraper Service (scraper_service.py, started by start-dev.bat on port 8001). A scrape can
# wait out several Gemini rate-limit back-offs, hence the timeout.
SCRAPER_URL = os.environ.get("SCRAPER_URL", "http://127.0.0.1:8001/scrape")
SCRAPE_TIMEOUT_S = 600  # scraper may retry Playwright once with doubled timeouts

# The batch scrape goes through the Saga (microservices/saga, started by start-dev.bat):
# orchestrator -> scraper -> validator_service -> save_service, which saves the draft version.
ORCHESTRATOR_URL = os.environ.get("ORCHESTRATOR_URL", "http://127.0.0.1:8000/saga/scrape-school")
# Longer than the whole saga can take (scrape 600 s, then validate, save and two compensations at 60 s
# each), so the batch never logs a timeout for a school whose draft is still being saved
SAGA_TIMEOUT_S = SCRAPE_TIMEOUT_S + 300
SAGA_SERVICES = {
    "orchestrator (8000)": "http://127.0.0.1:8000",
    "scraper (8001)": SCRAPER_URL.rsplit("/", 1)[0],
    "validator_service (8002)": "http://127.0.0.1:8002",
    "save_service (8003)": "http://127.0.0.1:8003",
}

# In-memory Scraper State
scraper_state = {
    "is_running": False,
    "task": "",
    "current": 0,
    "total": 0,
    "percent": 0,
    "log": "",
    "logs": [],
    "edits_schools": False,   # the running job writes school rows (not just scrape drafts)
}
state_lock = threading.Lock()

# Thread-safe in-memory master copy
_current_schools = load_schools()
_current_schools_lock = threading.Lock()
_last_mtime = os.path.getmtime(DATA_FILE) if os.path.exists(DATA_FILE) else 0

def get_current_schools():
    global _current_schools, _last_mtime
    with _current_schools_lock:
        if os.path.exists(DATA_FILE):
            mtime = os.path.getmtime(DATA_FILE)
            if mtime != _last_mtime:
                _current_schools = load_schools()
                _last_mtime = mtime
        else:
            _current_schools = []
        return list(_current_schools)

def set_current_schools(data):
    global _current_schools, _last_mtime
    with _current_schools_lock:
        _current_schools = list(data) if data else []
        if os.path.exists(DATA_FILE):
            _last_mtime = os.path.getmtime(DATA_FILE)

def update_progress(task, current, total, log=""):
    with state_lock:
        scraper_state["task"] = task
        scraper_state["current"] = current
        scraper_state["total"] = total
        scraper_state["percent"] = round((current / total * 100), 1) if total > 0 else (100 if "เสร็จ" in task else 0)
        if log:
            scraper_state["log"] = log
            scraper_state["logs"].append(f"[{time.strftime('%H:%M:%S')}] {log}")
            if len(scraper_state["logs"]) > 5000:
                scraper_state["logs"].pop(0)

# ─── background jobs ─────────────────────────────────────────────────────────
# One job at a time: every job rewrites the dataset file, and a second writer would save
# over the first one's changes.

BUSY = {"status": "already_running", "detail": "มีงานอื่นกำลังทำงานอยู่ รอให้เสร็จก่อนแล้วค่อยสั่งใหม่"}


_editing = False   # a single-school edit is saving; guarded by state_lock


def _idle_edit():
    """Single-school edits save the whole dataset too: an edit waits for a running job, and holds off a new
    job (and a second edit) until it has saved, or the later writer would save over the earlier one's file."""
    global _editing
    with state_lock:
        # the bulk health check writes every link's result when it ends, over a link changed meanwhile
        if scraper_state["is_running"] or _editing or get_health_state()["is_running"]:
            raise HTTPException(status_code=409, detail=BUSY["detail"])
        _editing = True
    try:
        yield
    finally:
        with state_lock:
            _editing = False


def _scaled_progress(prefix, lo, hi):
    """Maps one step's own 0..total onto lo..hi of a multi-step job, so the bar only moves forward."""
    def progress(task, current, total, log=""):
        frac = min(max(current / total, 0), 1) if total else 1
        update_progress(prefix + task, lo + round((hi - lo) * frac), 100, log)
    return progress


def _run_job(steps):
    label = steps[0][0]
    try:
        if len(steps) == 1:
            steps[0][1](update_progress)
        else:
            n = len(steps)
            for i, (label, step) in enumerate(steps):
                step(_scaled_progress(f"[ขั้น {i + 1}/{n}] ", i * 100 // n, (i + 1) * 100 // n))
            update_progress("รันครบทุกขั้นตอนแล้ว", 100, 100,
                            f"รันครบ {n} ขั้นตอน: " + " -> ".join(name for name, _ in steps))
    except Exception as e:
        print(f"[School Service] Error in {label}:", e)
        update_progress(f"เกิดข้อผิดพลาด: {label}", 100, 100, f"Error ({label}): {e}")
    finally:
        with state_lock:
            scraper_state["is_running"] = False


def _start_job(task, first_log, steps, edits_schools=True):
    """Runs `steps` ([(label, fn(progress))]) in a background thread unless a job is running.
    edits_schools=False for scrapes: they only write drafts, so approving drafts may go on meanwhile."""
    with state_lock:
        if scraper_state["is_running"] or _editing or get_health_state()["is_running"]:
            return JSONResponse(status_code=400, content=BUSY)
        scraper_state.update(is_running=True, task=task, current=0, total=100, percent=0, log=first_log,
                             logs=[f"[{time.strftime('%H:%M:%S')}] {first_log}"], edits_schools=edits_schools)
    threading.Thread(target=_run_job, args=(steps,), daemon=True).start()
    return {"status": "started"}


def _sync(progress, what, sync_fn, records):
    if not records or not get_current_dsn():
        return
    progress(f"กำลังบันทึก{what}ลง Supabase...", 100, 100, f"กำลังบันทึก{what}ลงตาราง school_data.schools...")
    changed = sync_fn(records, progress)
    progress(f"บันทึก{what}ลง Supabase แล้ว", 100, 100, f"บันทึก{what}ลง Supabase: เปลี่ยน {changed} แห่ง")


def step_fetch_opec(progress, import_to_supabase=True):
    """Refreshes OPEC's own fields; English names, websites, GPS and ISAT data are kept."""
    records = fetch_opec_schools(progress)
    set_current_schools(records)
    if not import_to_supabase:
        return
    if not get_current_dsn():
        progress("ข้ามการนำเข้า Supabase", 100, 100, "ยังไม่ได้ตั้งค่า DATABASE_URL จึงบันทึกเฉพาะไฟล์ในเครื่อง")
        return
    execute_opec_import(records=records, publish_initial=True, progress_callback=progress)
    _sync(progress, "แหล่งที่มาของข้อมูล", update_supabase_school_sources, records)
    # Only a fresh OPEC list says which schools OPEC dropped; step_import's file on disk may be old
    presence = mark_opec_presence([r.get("school_code") for r in records if not r.get("opec_missing")])
    if presence["missing_still_shown"]:
        progress("ดึงข้อมูลจาก OPEC เสร็จแล้ว", 100, 100,
                 f"มีโรงเรียนที่ไม่อยู่ในรายชื่อ OPEC แล้ว {presence['missing_still_shown']} แห่ง "
                 "ดูได้ที่รายชื่อโรงเรียน ตัวกรอง \"ไม่อยู่ในรายชื่อ OPEC แล้ว\"")


def step_import(progress):
    """Imports the dataset already on disk, without asking OPEC again."""
    records = get_current_schools()
    if not records:
        raise RuntimeError("ยังไม่มีข้อมูลโรงเรียนในเครื่อง กดดึงข้อมูล OPEC ก่อน")
    execute_opec_import(records=records, publish_initial=True, progress_callback=progress)


def step_names_en(progress):
    set_current_schools(enrich_all_school_names_en(progress))   # syncs EN names to Supabase itself


def step_isat(progress):
    run_isat_enrichment(apply_to_db=True, progress_callback=progress)
    records = load_schools()
    set_current_schools(records)
    _sync(progress, "แหล่งที่มาของข้อมูล", update_supabase_school_sources, records)


def step_websites(progress):
    records = resolve_all_official_websites(progress)
    set_current_schools(records)
    _sync(progress, "เว็บไซต์", update_supabase_school_websites, records)
    _sync(progress, "ผลตรวจลิงก์", save_link_health, records)   # the step opened every link: the health check
    _sync(progress, "แหล่งที่มาของข้อมูล", update_supabase_school_sources, records)


def step_gps(progress):
    records = enrich_all_school_gps(progress)
    set_current_schools(records)
    _sync(progress, "พิกัด GPS", update_supabase_school_gps, records)
    _sync(progress, "แหล่งที่มาของข้อมูล", update_supabase_school_sources, records)


FETCH = ("ดึงข้อมูล OPEC", step_fetch_opec)
NAMES = ("เติมชื่อ EN", step_names_en)
ISAT = ("ซิงค์ ISAT", step_isat)
WEBSITES = ("ค้นหา Website", step_websites)
# GPS goes after websites: pins the school publishes on its own site are one of its sources
GPS = ("ปักหมุด GPS", step_gps)


def _shared_websites() -> set[str]:
    """Websites that more than one open school uses (a group site): the scraper looks for the campus's own page."""
    with db_connect(get_current_dsn()) as conn:
        return {r[0] for r in conn.execute("""
            SELECT official_website_url FROM school_data.schools
            WHERE status = 'active' AND COALESCE(official_website_url, '') <> ''
            GROUP BY 1 HAVING count(*) > 1""").fetchall()}


def _school_location(school_code) -> str:
    """ "district province" of a school by OPEC code, for the scraper to tell campuses apart ("" if unknown)."""
    s = _find_school(get_current_schools(), str(school_code)) or {}
    return " ".join(p for p in (s.get("district"), s.get("province")) if p)


def _scrape_via_saga(school_id, school_name: str, website: str, run_id: str, shared_site: bool = False,
                     location: str = "") -> dict:
    """One school through the Saga (orchestrator -> scraper -> validator -> save_service, which saves the draft).

    Returns {"saved": the save_service answer} or {"error": text, "fail_status": school_scrape_log status}."""
    try:
        resp = requests.post(ORCHESTRATOR_URL, json={"school_id": str(school_id), "school_name": school_name,
                                                     "homepage_url": website, "run_id": run_id,
                                                     "shared_site": shared_site, "location": location},
                             timeout=SAGA_TIMEOUT_S)
    except requests.Timeout as ex:
        return {"error": f"Timeout: {ex}", "fail_status": "timeout"}
    except Exception as ex:
        return {"error": f"{type(ex).__name__}: {ex}", "fail_status": "error"}
    ctype = resp.headers.get("content-type", "")
    body = resp.json() if ctype.startswith("application/json") else {}
    saga = body.get("status")
    if resp.ok and saga == "saga_success":
        return {"saved": body.get("saved") or {}}
    if saga == "saga_skipped":
        # robots.txt says no: no draft, no fallback to an older result
        return {"error": body.get("error") or "robots.txt disallow", "fail_status": "blocked"}
    if saga == "saga_failed" and body.get("failed_at") == "validation":
        # a result that breaks validator_service rules saves no draft
        return {"error": "ข้อมูลที่ scrape มาไม่ผ่านการตรวจ: " + "; ".join(map(str, body.get("errors") or [])),
                "fail_status": "error"}
    if saga == "saga_failed" and body.get("failed_at") == "database":
        undone = "Saga ชดเชยแล้ว" if body.get("compensated") else "Saga ชดเชยไม่สำเร็จ อาจมีร่างค้างในคิว"
        return {"error": f"บันทึกแบบร่างไม่สำเร็จ ({undone}): {body.get('error')}", "fail_status": "error"}
    if saga == "saga_failed":
        return {"error": f"Scraper ทำไม่สำเร็จ: {body.get('error')}",
                "fail_status": "timeout" if body.get("timed_out") else "error"}
    # keep everything needed to tell why: code, type, saga status, start of body
    return {"error": f"HTTP {resp.status_code} | {ctype or 'no content-type'} | status={saga!r} | body={resp.text[:200]!r}",
            "fail_status": "error"}


def step_scrape_school(progress, school_id, school_name, website):
    """Scrapes one school's fees into a pending_review version for an admin to approve, through the Saga.

    A failed scrape saves nothing: an older result saved again would look like fresh data to the admin."""
    down = _saga_down()
    if down:
        raise RuntimeError(f"เรียก {', '.join(down)} ไม่ได้ ปิดหน้าต่าง start-dev.bat แล้วเปิดใหม่ แล้วลองอีกครั้ง")
    progress(f"กำลัง scrape ค่าเทอม: {school_name}", 15, 100, f"เริ่มสแกน {website} ({school_name})")
    t_req = time.time()
    out = _scrape_via_saga(school_id, school_name, website, str(uuid.uuid4()), website in _shared_websites(),
                           _school_location(school_id))
    if "error" in out:
        # Logged like a batch failure, so Scrape Logs shows it
        log_school_scrape(school_id=school_id, phase="extract", status=out["fail_status"], page_scraped=website,
                          elapsed_sec=round(time.time() - t_req, 2), error_message=out["error"])
        raise RuntimeError(f"ข้ามโรงเรียนนี้: {out['error']}" if out["fail_status"] == "blocked" else out["error"])
    saved = out["saved"]
    if saved.get("unchanged"):
        progress(f"ข้อมูลไม่เปลี่ยน: {school_name}", 100, 100,
                 f"ข้อมูลของ {school_name} เหมือนฉบับ {saved.get('version_number')} จึงไม่สร้างร่างใหม่")
    else:
        progress(f"บันทึกแบบร่างแล้ว: {school_name}", 100, 100,
                 f"บันทึกแบบร่าง version {saved.get('version_number')} ของ {school_name} รอแอดมินอนุมัติ")


def _alive(base_url: str) -> bool:
    """True if a FastAPI service answers on its port (FastAPI serves /docs)."""
    try:
        return requests.get(base_url + "/docs", timeout=5).ok
    except requests.RequestException:
        return False


def _saga_down() -> list[str]:
    return [name for name, url in SAGA_SERVICES.items() if not _alive(url)]


MAX_CONSECUTIVE_FAILS = 5


def step_batch_scrape_websites(progress, max_schools: Optional[int] = None):
    """Batch scrapes all schools that have an official website into draft versions and records logs.

    Reads the schools from the database: without it no draft can be saved, so the batch stops instead of
    spending Gemini calls on every school (an error here ends the job with its message)."""
    schools = fetch_supabase_schools(limit=1000).get("schools", [])
    with_websites = [
        s for s in schools
        if str(s.get("website") or s.get("official_website_url") or s.get("official_website") or "").strip()
    ]
    shared = _shared_websites()
    if max_schools and max_schools > 0:
        with_websites = with_websites[:max_schools]
    
    total = len(with_websites)
    if total == 0:
        progress("ไม่พบโรงเรียนที่มีเว็บไซต์", 100, 100, "ไม่มีโรงเรียนที่มีเว็บไซต์ทางการในระบบ OPEC")
        return

    progress(f"เริ่ม Batch Scrape ทั้งหมด {total} โรงเรียน...", 0, total, f"ตรวจพบโรงเรียนที่มีเว็บไซต์ทางการ {total} แห่ง")
    down = _saga_down()
    if down:
        progress("บริการ Saga ไม่ตอบ", 0, total,
                 f"เรียก {', '.join(down)} ไม่ได้ ปิดหน้าต่าง start-dev.bat แล้วเปิดใหม่ แล้วรันอีกครั้ง")
        return

    success_count = 0
    unchanged_count = 0
    fail_count = 0
    consecutive_fails = 0
    batch_run_id = str(uuid.uuid4())

    for idx, s in enumerate(with_websites):
        name = s.get("school_name_en") or s.get("school_name_th") or "Unknown"
        website = str(s.get("website") or s.get("official_website") or "").strip()
        school_id = s.get("school_id") or s.get("school_code")
        curr_num = idx + 1

        progress(f"กำลัง Scrape: {name} ({curr_num}/{total})", curr_num, total, f"[{curr_num}/{total}] กำลังสแกน {website}")

        t_req = time.time()
        location = " ".join(p for p in (s.get("district"), s.get("province")) if p) or _school_location(s.get("school_code"))
        out = _scrape_via_saga(school_id, name, website, batch_run_id, website in shared, location)
        saved = "saved" in out
        error_msg, fail_status = out.get("error", ""), out.get("fail_status", "error")
        elapsed = round(time.time() - t_req, 2)

        if saved:
            if out["saved"].get("unchanged"):
                unchanged_count += 1   # same data as the live version: no new draft
            else:
                success_count += 1
            consecutive_fails = 0
        else:
            fail_count += 1
            log_school_scrape(
                school_id=school_id,
                phase="extract",
                status=fail_status,
                run_id=batch_run_id,
                page_scraped=website,
                elapsed_sec=elapsed,
                error_message=error_msg or "empty response from orchestrator",
            )
            if fail_status != "blocked":  # a robots.txt refusal says nothing about the services' health
                consecutive_fails += 1
            if consecutive_fails >= MAX_CONSECUTIVE_FAILS:
                down = _saga_down()
                if not test_database_connection().get("connected"):
                    down.append("ฐานข้อมูล")
                if down:
                    progress("หยุด batch: บริการไม่ตอบ", curr_num, total,
                             f"ล้มติดกัน {consecutive_fails} โรงเรียนและ {', '.join(down)} ไม่ตอบ — หยุดไว้ก่อนเพื่อไม่ให้ล้มทั้งรอบ")
                    break

        time.sleep(1.0)

    progress(
        f"Batch Scrape เสร็จสิ้น (ร่างใหม่ {success_count}, ข้อมูลไม่เปลี่ยน {unchanged_count}, ไม่สำเร็จ {fail_count})",
        total,
        total,
        f"บันทึกแบบร่าง {success_count} โรงเรียนลง Supabase รอแอดมินอนุมัติ"
        + (f", ข้อมูลไม่เปลี่ยน {unchanged_count} โรงเรียนจึงไม่สร้างร่าง" if unchanged_count else ""),
    )


# API Routes
@app.get("/api/progress")
def get_progress():
    with state_lock:
        snapshot = {
            "is_running": scraper_state["is_running"],
            "task": scraper_state["task"],
            "current": scraper_state["current"],
            "total": scraper_state["total"],
            "percent": scraper_state["percent"],
            "log": scraper_state["log"],
            "logs": list(scraper_state["logs"])
        }
    return snapshot

@app.post("/api/clear-logs")
def clear_logs():
    with state_lock:
        scraper_state["logs"] = []
        scraper_state["log"] = ""
    return {"status": "cleared"}

@app.post("/api/enrich-names-en")
def trigger_enrich_names_en():
    return _start_job("กำลังเริ่มเติมชื่อภาษาอังกฤษ...", "เริ่มเติมชื่อภาษาอังกฤษทางการ", [NAMES])

@app.post("/api/enrich-gps")
def trigger_enrich_gps():
    return _start_job("กำลังเริ่มค้นหาพิกัด GPS...", "เริ่มตรวจพิกัด GPS แบบเทียบหลายแหล่ง", [GPS])

@app.post("/api/fetch-official-websites")
def trigger_fetch_websites():
    return _start_job("กำลังเริ่มค้นหา Official Website...", "เริ่มค้นหาและตรวจสอบเว็บไซต์ทางการ", [WEBSITES])

@app.post("/api/enrich-data")
def trigger_enrich_data():
    """Auto-Enrich: every step after the OPEC fetch."""
    return _start_job("กำลังเริ่ม Auto-Enrich...", "เริ่ม Auto-Enrich: เติมชื่อ EN -> ซิงค์ ISAT -> ค้นหา Website -> ปักหมุด GPS",
                      [NAMES, ISAT, WEBSITES, GPS])

@app.post("/api/pipeline/run-all")
def trigger_full_pipeline():
    return _start_job("กำลังเริ่มรันครบทุกขั้นตอน...",
                      "เริ่มรันครบทุกขั้นตอน: OPEC -> เติมชื่อ EN -> ซิงค์ ISAT -> ค้นหา Website -> ปักหมุด GPS",
                      [FETCH, NAMES, ISAT, WEBSITES, GPS])

# Website Registry & Audit Endpoints
@app.get("/api/websites/registry")
def api_get_website_registry():
    return get_full_registry_status()

class VerifyWebsitePayload(BaseModel):
    school_code: str
    website: str
    is_verified: Optional[bool] = True
    # The published version the page showed (current_published_version_id). A different one live now
    # means another admin saved first: 409. Omitted (scripts, curl): no check.
    expected_version_id: Optional[str] = None

@app.post("/api/websites/verify", dependencies=[Depends(_idle_edit)])
def api_verify_website(payload: VerifyWebsitePayload):
    try:
        return verify_or_update_school_url(payload.school_code, payload.website, payload.is_verified,
                                           payload.expected_version_id)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))

@app.post("/api/websites/health-check")
def api_start_health_check():
    # both write link health: a job's website step must not run alongside it (_start_job checks the other way)
    with state_lock:
        if scraper_state["is_running"] or _editing:
            raise HTTPException(status_code=409, detail=BUSY["detail"])
    threading.Thread(target=run_bulk_health_check, daemon=True).start()
    return {"status": "started"}

@app.get("/api/websites/health-check/status")
def api_get_health_check_status():
    return get_health_state()

class SyncSupabasePayload(BaseModel):
    fetch_fresh: bool = True
    publish_initial: bool = True

@app.get("/api/supabase/status")
def get_supabase_status():
    return test_database_connection()

@app.post("/api/supabase/init-schema", dependencies=[Depends(_idle_edit)])
def run_init_schema():
    try:
        res = initialize_schema_on_supabase()
        return res
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/sync-to-supabase")
def trigger_sync_to_supabase(payload: Optional[SyncSupabasePayload] = None):
    payload = payload or SyncSupabasePayload()
    if payload.fetch_fresh:
        step = (FETCH[0], step_fetch_opec)
    else:
        step = ("นำเข้า Supabase", step_import)
    return _start_job("กำลังเตรียมนำเข้าข้อมูลสู่ Supabase...", "เริ่มดึงข้อมูลและนำเข้า Supabase", [step])

@app.get("/api/public/fees")
def get_public_fees():
    """Published tuition / extra fees per school for the Cost Calculator."""
    try:
        return fetch_published_fees()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.get("/api/public/schools/{school_code}/sources")
def get_public_school_sources(school_code: str):
    """Where a school's data came from and when, plus its published safety details."""
    try:
        data = fetch_school_sources(school_code.strip())
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    if data is None:
        raise HTTPException(status_code=404, detail="ไม่พบโรงเรียนนี้")
    return data

# In the list for the admin page only: people's names, and a block the public site reads per school instead
ADMIN_ONLY_FIELDS = ("licensee_name", "director_name", "manager_name", "data_sources")

@app.get("/api/supabase/schools")
def get_supabase_schools_endpoint(
    search: Optional[str] = None,
    province: Optional[str] = None,
    curriculum: Optional[str] = None,
    level: Optional[str] = None,
    limit: int = 1000,
    offset: int = 0,
    include_closed: bool = False,   # admin school list only; the public site never sets it
):
    try:
        data = fetch_supabase_schools(
            search=search,
            province=province,
            curriculum=curriculum,
            level=level,
            limit=limit,
            offset=offset,
            include_closed=include_closed,
        )
        if not include_closed:
            for school in data["schools"]:
                for field in ADMIN_ONLY_FIELDS:
                    school.pop(field, None)
        return data
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/supabase/clear-data", dependencies=[Depends(_idle_edit)])
def post_clear_supabase_data():
    try:
        return clear_supabase_data()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.get("/api/supabase/pending-versions")
def get_pending_versions_endpoint():
    try:
        return fetch_pending_versions({str(s.get("school_code")).strip(): s.get("curriculums") for s in get_current_schools()})
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

class RejectVersionPayload(BaseModel):
    reason: Optional[str] = "ไม่ผ่านเกณฑ์การตรวจสอบของแอดมิน"

class ApproveVersionPayload(BaseModel):
    keep_live: List[str] = []   # parts turned down ("fees", "safety", "info"): they keep the live data

@app.post("/api/supabase/versions/{version_id}/approve")
def post_approve_version_endpoint(version_id: str, payload: Optional[ApproveVersionPayload] = None):
    # An OPEC import (or another school-writing job) writes curriculums from what it read when it started:
    # approving meanwhile would be undone when the job reaches this school
    with state_lock:
        if scraper_state["is_running"] and scraper_state["edits_schools"]:
            raise HTTPException(status_code=409, detail=BUSY["detail"])
    try:
        opec = {str(s.get("school_code")).strip(): s.get("curriculums") for s in get_current_schools()}
        return approve_school_version(version_id, payload.keep_live if payload else None, opec)
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))

@app.post("/api/supabase/versions/{version_id}/reject")
def post_reject_version_endpoint(version_id: str, payload: Optional[RejectVersionPayload] = None):
    try:
        reason = payload.reason if payload else None
        return reject_school_version(version_id, reason=reason)
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))

class ScrapeSchoolPayload(BaseModel):
    school_id: str   # schools.school_id (uuid) or the OPEC school code
    school_name: str
    website: str

@app.post("/api/supabase/scrape-school")
def post_scrape_school_endpoint(payload: ScrapeSchoolPayload):
    return _start_job(f"กำลัง scrape ค่าเทอม: {payload.school_name}", f"เริ่ม scrape ค่าเทอมของ {payload.school_name}",
                      [("scrape ค่าเทอม", lambda p: step_scrape_school(p, payload.school_id, payload.school_name,
                                                                       payload.website))], edits_schools=False)

@app.get("/api/supabase/scrape-logs")
def get_supabase_scrape_logs_endpoint(limit: int = 150, offset: int = 0):
    try:
        return fetch_scrape_logs(limit=limit, offset=offset)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

class BatchScrapePayload(BaseModel):
    max_schools: Optional[int] = None

@app.post("/api/scraper/batch-run")
def trigger_batch_scrape(payload: Optional[BatchScrapePayload] = None):
    max_count = payload.max_schools if payload else None
    return _start_job(
        "กำลังรัน Batch Scrape โรงเรียนที่มีเว็บไซต์...",
        "เริ่มกระบวนการ Scrape ข้อมูลโรงเรียนนานาชาติทั้งหมดที่มีลิงก์ทางการใน Database",
        [("Batch Scrape Websites", lambda p: step_batch_scrape_websites(p, max_count))],
        edits_schools=False,
    )

class UpdateSchoolPayload(BaseModel):
    website: Optional[str] = None
    official_website: Optional[str] = None
    website_source: Optional[str] = "Manual Edit"
    expected_version_id: Optional[str] = None   # as in VerifyWebsitePayload

@app.put("/api/school/{school_code}", dependencies=[Depends(_idle_edit)])
def update_school(school_code: str, payload: UpdateSchoolPayload):
    if not any(s.get("school_code") == school_code for s in get_current_schools()):
        raise HTTPException(status_code=404, detail="School not found")
    # A link typed by an admin is an admin decision: recorded in the registry like the verify button, so every
    # later website run keeps it (a 'Manual Edit' label alone was protected for one run only)
    try:
        saved = verify_or_update_school_url(school_code, payload.website or payload.official_website or "", True,
                                            payload.expected_version_id)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    set_current_schools(load_schools())
    return {"status": "updated", "version_id": saved["version_id"]}

def _find_school(schools, school_code):
    for s in schools:
        if s.get("school_code") == school_code:
            return s
    return None

@app.get("/api/curriculums/review")
def get_curriculum_review():
    """Schools whose OPEC curriculum and website curriculum disagree, and those an admin has decided."""
    try:
        return fetch_curriculum_review(get_current_schools())
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


class ConfirmCurriculumsPayload(BaseModel):
    curriculums: List[str]
    confirmed_by: Optional[str] = ""
    expected_version_id: Optional[str] = None   # as in VerifyWebsitePayload


@app.put("/api/school/{school_code}/curriculums", dependencies=[Depends(_idle_edit)])
def confirm_curriculums(school_code: str, payload: ConfirmCurriculumsPayload):
    """An admin's choice of curriculums; later OPEC imports keep it."""
    # a running import would write over the choice
    try:
        return confirm_school_curriculums(school_code, payload.curriculums, payload.confirmed_by,
                                          payload.expected_version_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.delete("/api/school/{school_code}/curriculums", dependencies=[Depends(_idle_edit)])
def clear_curriculums(school_code: str, expected_version_id: Optional[str] = None):
    """Drops an admin's choice; the school follows OPEC (or its website when OPEC names none) again."""
    school = _find_school(get_current_schools(), school_code) or {}
    try:
        return clear_curriculums_confirmation(school_code, school.get("curriculums"), expected_version_id)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


@app.post("/api/schools/check-opec", dependencies=[Depends(_idle_edit)])
def post_check_opec_presence():
    """Compares our schools with OPEC's current list and dates the ones OPEC dropped. Unlike the full
    OPEC fetch it imports nothing, so curriculums, pins and other fields stay as they are."""
    try:
        opec = search_international_schools()
    except requests.RequestException as e:
        raise HTTPException(status_code=502, detail=f"ติดต่อ OPEC ไม่สำเร็จ: {e}")
    try:
        return mark_opec_presence([s.get("schoolCode") for s in opec])
    except ValueError as e:
        raise HTTPException(status_code=502, detail=str(e))


@app.post("/api/school/{school_code}/close")
def post_close_school(school_code: str):
    """Hides a closed school from parents; the data stays and can be reopened."""
    try:
        return close_school(school_code)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/school/{school_code}/reopen")
def post_reopen_school(school_code: str):
    try:
        return reopen_school(school_code)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


@app.get("/api/school/{school_code}/history")
def get_school_history(school_code: str):
    """Every change to the school's data, newest first (admin page)."""
    try:
        return {"history": fetch_school_history(school_code)}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"อ่านประวัติการแก้ไขไม่สำเร็จ: {e}")


@app.get("/api/schools/history")
def get_all_schools_history(limit: int = 300, q: str | None = None,
                            date_from: date | None = None, date_to: date | None = None):
    """The latest changes across every school (admin page, tab ประวัติการแก้ไข); q narrows them to schools
    whose name or code contains it, date_from/date_to (YYYY-MM-DD, Thai time, both included) to a period."""
    if date_from and date_to and date_from > date_to:
        raise HTTPException(status_code=400, detail="วันที่เริ่มต้องไม่อยู่หลังวันที่สิ้นสุด")
    try:
        return {"history": fetch_school_history(None, limit=min(max(limit, 1), 1000), search=q,
                                                date_from=date_from, date_to=date_to)}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"อ่านประวัติการแก้ไขไม่สำเร็จ: {e}")


@app.get("/api/school/{school_code}/published")
def get_published_detail(school_code: str):
    """The data the site shows now for one school (its published version), for the admin's school page."""
    try:
        data = fetch_published_detail(school_code.strip())
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    if data is None:
        raise HTTPException(status_code=404, detail="ไม่พบโรงเรียนนี้")
    return data

@app.get("/api/school/{school_code}/versions")
def get_school_versions(school_code: str):
    """Every version of the school, latest first, with the one published now (admin page)."""
    try:
        return fetch_school_versions(school_code)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"อ่านประวัติเวอร์ชันไม่สำเร็จ: {e}")


@app.get("/api/school/{school_code}/versions/{version_id}/compare")
def get_version_compare(school_code: str, version_id: uuid.UUID):
    """A version next to the published one: what restoring it would change (admin page)."""
    try:
        data = fetch_version_compare(school_code, str(version_id))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"อ่านข้อมูลฉบับนี้ไม่สำเร็จ: {e}")
    if data is None:
        raise HTTPException(status_code=404, detail="ไม่พบฉบับนี้ของโรงเรียนนี้")
    return data


class RestoreVersionPayload(BaseModel):
    expected_version_id: Optional[str] = None   # as in VerifyWebsitePayload


def _follow_restored_version(school_code: str, restored: dict) -> None:
    """A rollback changed the link or the pin in the database. The URL registry, the pin locks and the local
    dataset follow it, or the next website or GPS run would put the newer values back."""
    values, fields = restored["school"], restored["fields"]
    if "official_website_url" in fields:
        remember_restored_url(school_code, values.get("official_website_url"), values.get("website_source"))
    if not {"latitude", "longitude", "gps_precision", "gps_source"} & fields.keys():
        return
    source = values.get("gps_source") or ""
    manual = source.startswith(MANUAL_PIN_SOURCE) and values.get("latitude") is not None
    if manual:
        set_manual_pin(school_code, values["latitude"], values["longitude"], source[len(MANUAL_PIN_SOURCE):],
                       f"ย้อนกลับไปใช้ฉบับ {restored['restored_from']}")
    else:
        clear_manual_pin(school_code)
    schools = get_current_schools()
    school = _find_school(schools, school_code)
    if school:
        school.update({k: values.get(k) for k in ("latitude", "longitude", "gps_precision", "gps_source")})
        if not manual and school.pop("gps_locked", False):
            # like a removed pin: the next GPS run decides this school again
            school["gps_method"] = "manual-unlocked"
            school.pop("gps_manual", None)
        apply_manual_pins(schools)
        set_current_schools(schools)
        save_schools(schools)


@app.post("/api/school/{school_code}/versions/{version_id}/restore", dependencies=[Depends(_idle_edit)])
def post_restore_school_version(school_code: str, version_id: uuid.UUID,
                                payload: Optional[RestoreVersionPayload] = None):
    """Rollback: a new published version with the values of an older one; history stays as it is."""
    # a running job would write the link or pin back
    try:
        restored = restore_school_version(school_code, str(version_id),
                                          payload.expected_version_id if payload else None)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    _follow_restored_version(school_code, restored)
    return restored


@app.post("/api/school/{school_code}/resolve", dependencies=[Depends(_idle_edit)])
def resolve_one_school(school_code: str):
    updated = resolve_single_school_by_code(school_code)
    if updated:
        updated["last_updated"] = time.strftime("%Y-%m-%d %H:%M:%S")
        schools = get_current_schools()
        for idx, s in enumerate(schools):
            if s.get("school_code") == school_code:
                schools[idx] = updated
                break
        set_current_schools(schools)
        save_schools(schools)
        # what step_websites writes, for this one school: link (incl. an admin's "no website"), check, sources
        update_supabase_school_websites([updated])
        save_link_health([updated])
        update_supabase_school_sources([updated])
        return updated
    raise HTTPException(status_code=404, detail="School not found or website unresolved")

@app.post("/api/enrich/isat")
def enrich_isat():
    return _start_job("กำลังเริ่มซิงค์ข้อมูลสมาคม ISAT...", "เริ่มซิงค์ข้อมูลสมาคม ISAT", [ISAT])

if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PORT", 8004))
    uvicorn.run(app, host="127.0.0.1", port=port)
