"""
public_queries.py
Read-only queries for the public (parent-facing) site:
- Published tuition fees per school, shaped for the Cost Calculator
- Where a school's data came from and when, with its published safety details
- Approved forum posts with comments, plus forum stats

Only published / approved rows are returned, so nothing here needs admin rights.
"""

from typing import Any

# Bare name like every other pipeline module: importing it as pipeline.supabase_sync as well
# would load supabase_sync twice.
from supabase_sync import CURRICULUM_LABELS, db_connect, dict_row, HAS_WEB_DATA, _version_safety
from grade_years import year_rows


def _num(value: Any) -> float | None:
    return float(value) if value is not None else None


def _display_name(name_en: str | None, name_th: str | None) -> str:
    name = (name_en or "").strip()
    # OPEC stores many English names in all caps; match how schoolsApi.ts shows them
    if len(name) > 4 and name == name.upper():
        name = name.title()
    return name or (name_th or "").strip()


def _extra_fee_notes(row: dict[str, Any]) -> str:
    # frequency goes out as its own field; the notes already say it in the school's words
    parts = []
    if row.get("refundable") is True:
        parts.append("refundable")
    elif row.get("refundable") is False:
        parts.append("non-refundable")
    if row.get("notes"):
        parts.append(str(row["notes"]))
    return ", ".join(parts)


def fetch_published_fees(dsn: str | None = None) -> list[dict[str, Any]]:
    """Tuition and extra fees from each school's currently published version."""
    schools: dict[str, dict[str, Any]] = {}

    with db_connect(dsn, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute("""
                SELECT s.school_id::text AS school_id, s.opec_school_code, s.name_en, s.name_th,
                       s.official_website_url, s.curriculums, v.scraped_page_url,
                       COALESCE((v.data_snapshot->'web_origin'->>'collected_at')::timestamptz, v.submitted_at) AS collected_at,
                       f.grade_label, f.level_code, f.annual_thb, f.semester_thb,
                       f.academic_year, f.notes,
                       -- where the row sits on the school's own page, which lists grades youngest first
                       (SELECT min(e.i) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v.data_snapshot->'tuition_by_grade') = 'array'
                                                                       THEN v.data_snapshot->'tuition_by_grade' ELSE '[]' END)
                                             WITH ORDINALITY e(item, i)
                         WHERE e.item->>'grade_level' = f.grade_label) AS page_pos
                FROM school_data.version_fees f
                JOIN school_data.schools s ON s.current_published_version_id = f.version_id
                JOIN school_data.school_versions v ON v.version_id = f.version_id
                WHERE s.status <> 'archived' AND f.annual_thb > 0   -- same rows as the site's range (_read_model)
                ORDER BY s.name_en NULLS LAST, s.name_th, page_pos
            """)
            for row in cur.fetchall():
                school = schools.setdefault(row["school_id"], {
                    "school_id": row["school_id"],
                    "school_code": row["opec_school_code"],
                    "school_name": _display_name(row["name_en"], row["name_th"]),
                    "homepage_url": row["official_website_url"] or "",
                    "page_scraped": row["scraped_page_url"] or "",
                    "curriculum": ", ".join(CURRICULUM_LABELS.get(c, c) for c in row["curriculums"] or []),
                    "curriculum_codes": row["curriculums"] or [],
                    "status": "ok",
                    "tuition_found": True,
                    "tuition_by_grade": [],
                    "hidden_costs": [],
                    "fee_academic_year": row["academic_year"],   # one year for the whole table (save_scraped_draft_version)
                    "collected_at": _iso(row["collected_at"]),
                })
                school["tuition_by_grade"].append({
                    "grade_level": row["grade_label"],
                    "display_name": row["grade_label"],
                    "level_code": row["level_code"],
                    "annual_thb": _num(row["annual_thb"]),
                    "semester_thb": _num(row["semester_thb"]),
                    "notes": row["notes"] or "",
                    "page_pos": row["page_pos"],
                })

            if schools:
                cur.execute("""
                    SELECT s.school_id::text AS school_id, e.name, e.amount_thb, e.frequency,
                           e.refundable, e.notes
                    FROM school_data.version_extra_fees e
                    JOIN school_data.schools s ON s.current_published_version_id = e.version_id
                    WHERE s.school_id::text = ANY(%s) AND e.amount_thb IS NOT NULL
                """, (list(schools.keys()),))
                for row in cur.fetchall():
                    schools[row["school_id"]]["hidden_costs"].append({
                        "name": row["name"],
                        "amount_thb": _num(row["amount_thb"]),
                        "frequency": row["frequency"],
                        "notes": _extra_fee_notes(row),
                    })

    result = list(schools.values())
    for school in result:
        # The calculator counts one row as one school year
        school["tuition_by_grade"] = [{k: v for k, v in g.items() if k != "page_pos"}
                                      for g in year_rows(school["tuition_by_grade"], school.pop("curriculum_codes"))]
        amounts = [g["annual_thb"] for g in school["tuition_by_grade"] if g["annual_thb"]]
        school["tuition_min_thb"] = min(amounts) if amounts else None
        school["tuition_max_thb"] = max(amounts) if amounts else None
    return result


def _iso(value: Any) -> str | None:
    return value.isoformat() if value is not None else None


def fetch_school_sources(opec_code: str, dsn: str | None = None) -> dict[str, Any] | None:
    """Where one school's published data came from and when, plus its published safety details.

    - opec: when the OPEC record was fetched (kept in the first import snapshot)
    - data_sources: source, link and time for each part of the record (OPEC, ISAT, website, location)
    - website: set only when the published version holds data scraped from the school's site and approved:
      its own (source_type scraper), or carried forward by a later version (web_origin, see db/schema.sql)
    - safety: from the published version only; versions still awaiting review are not shown
    - signature_programs / facilities: from the published scraped version; None when that version
      was scraped before the field existed (unknown), [] when the site mentions none
    """
    with db_connect(dsn, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(f"""
                SELECT s.school_id, s.current_published_version_id, s.opec_profile_url,
                       to_jsonb(s) -> 'data_sources' AS data_sources,   -- null, not an error, before the column exists
                       {HAS_WEB_DATA} AS has_web_data, v.scraped_page_url,
                       COALESCE((v.data_snapshot->'web_origin'->>'collected_at')::timestamptz, v.submitted_at) AS collected_at,
                       COALESCE((v.data_snapshot->'web_origin'->>'approved_at')::timestamptz, v.reviewed_at) AS approved_at,
                       v.data_snapshot->'signature_programs' AS signature_programs,
                       v.data_snapshot->'facilities' AS facilities,
                       v.data_snapshot->'parent_info' AS parent_info,
                       (SELECT max(f.academic_year) FROM school_data.version_fees f WHERE f.version_id = v.version_id) AS fee_academic_year,
                       -- a site that gives per-term fees and never says how many terms (Lamai): no yearly price to show
                       (SELECT jsonb_agg(jsonb_build_object('grade', f.grade_label, 'per_term', f.semester_thb) ORDER BY f.semester_thb, f.grade_label)
                        FROM school_data.version_fees f WHERE f.version_id = v.version_id AND f.semester_thb > 0
                          AND NOT EXISTS (SELECT 1 FROM school_data.version_fees a
                                          WHERE a.version_id = v.version_id AND a.annual_thb > 0)) AS per_term_fees,
                       o.data_snapshot->>'fetched_at' AS opec_fetched_at, o.created_at AS opec_imported_at
                FROM school_data.schools s
                LEFT JOIN school_data.school_versions v ON v.version_id = s.current_published_version_id
                LEFT JOIN LATERAL (
                    SELECT data_snapshot, created_at FROM school_data.school_versions
                    WHERE school_id = s.school_id AND source_type = 'opec_import'
                    ORDER BY version_number LIMIT 1
                ) o ON TRUE
                WHERE s.opec_school_code = %s AND s.status <> 'archived'
            """, (opec_code,))
            row = cur.fetchone()
            if not row:
                return None

            vid = row["current_published_version_id"]
            safety = _version_safety(cur, [vid]).get(str(vid)) if vid else None

    website = None
    signature_programs = None
    facilities = None
    parent_info = None
    if row["has_web_data"]:
        website = {
            "page_url": row["scraped_page_url"],
            "collected_at": _iso(row["collected_at"]),
            "approved_at": _iso(row["approved_at"]),
            "fee_academic_year": row["fee_academic_year"],
            "per_term_fees": [{"grade": f["grade"], "per_term": _num(f["per_term"])} for f in row["per_term_fees"] or []],
        }
        if isinstance(row["signature_programs"], list):
            signature_programs = [
                {k: p.get(k) for k in ("name", "category", "description", "evidence")}
                for p in row["signature_programs"]
                if isinstance(p, dict) and p.get("name")
            ]
        if isinstance(row["facilities"], list):
            facilities = [f for f in row["facilities"] if isinstance(f, str) and f.strip()]
        parent_info = _parent_info(row["parent_info"])

    return {
        "opec": {
            # Local time string from the OPEC fetch, e.g. "2026-09-13 17:48:31"
            "fetched_at": row["opec_fetched_at"],
            "imported_at": _iso(row["opec_imported_at"]),
            "url": row["opec_profile_url"],   # the school's page on school.opec.go.th
        },
        "website": website,
        # where each part of the school's record came from (data_manager.data_sources)
        "data_sources": row["data_sources"] or {},
        "safety": dict(safety, highlights=list(safety["highlights"] or [])) if safety else None,
        "signature_programs": signature_programs,
        "facilities": facilities,
        "parent_info": parent_info,
    }


def _parent_info(raw: Any) -> dict[str, Any] | None:
    """The scraped parent_info fields that say something: text, or lists of names. A class size with no number
    ("classes are kept small") is dropped: it tells a parent nothing they can compare."""
    if not isinstance(raw, dict):
        return None
    out: dict[str, Any] = {}
    for key, value in raw.items():
        if isinstance(value, str) and value.strip():
            out[key] = value.strip()
        elif isinstance(value, list) and (items := [v.strip() for v in value if isinstance(v, str) and v.strip()]):
            out[key] = items
    if not any(ch.isdigit() for ch in str(out.get("class_size") or "")):
        out.pop("class_size", None)
    return out or None
