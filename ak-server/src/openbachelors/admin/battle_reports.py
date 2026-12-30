"""Studio S1: Battle DPS/damage report persistence and enrichment."""

from __future__ import annotations

import json
import math
from pathlib import Path
import re
import time
from typing import Any
from uuid import uuid4

from ..const.filepath import CHARACTER_TABLE, ROGUELIKE_TOPIC_TABLE, STAGE_TABLE
from ..util.const_json_loader import const_json_loader
from ..util.save_lock import player_save_lock
from .snapshots import _atomic_write_json

BATTLE_REPORTS_DIR = Path("save/studio/battle_reports")
MAX_BATTLE_REPORTS = 50
MAX_REPORT_OPERATORS = 64
MAX_TIMELINE_POINTS = 1800
MAX_SKILL_WINDOWS = 256

_SAFE_ID_RE = re.compile(r"[^A-Za-z0-9._-]")
_INDEX_FILENAME = "index.json"


def _sanitize_report_id(raw_id: str) -> str:
    stripped = (raw_id or "").strip()
    cleaned = _SAFE_ID_RE.sub("", stripped)
    if (
        not cleaned
        or cleaned in (".", "..")
        or cleaned != stripped
        or cleaned.lower() == "index"
    ):
        raise ValueError(f"Invalid report_id: {raw_id!r}")
    return cleaned[:96]


def _index_path() -> Path:
    return BATTLE_REPORTS_DIR / _INDEX_FILENAME


def _report_path(report_id: str) -> Path:
    safe_id = _sanitize_report_id(report_id)
    return BATTLE_REPORTS_DIR / f"{safe_id}.json"


def _read_index() -> list[dict[str, Any]]:
    path = _index_path()
    if not path.is_file():
        return []
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        reports = data.get("reports")
        if isinstance(reports, list):
            return [r for r in reports if isinstance(r, dict) and r.get("id")]
    except Exception:
        pass
    return []


def _write_index(entries: list[dict[str, Any]]) -> None:
    _atomic_write_json(_index_path(), {"reports": entries}, allow_nan=False)


def _finite_round(value: float, digits: int = 1, label: str = "metric") -> float:
    if not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"Non-finite battle report {label}")
    rounded = round(float(value), digits)
    if not math.isfinite(rounded):
        raise ValueError(f"Non-finite battle report {label}")
    return rounded


def _to_number(value: Any) -> float:
    try:
        num = float(value or 0.0)
        return num if math.isfinite(num) and num >= 0.0 else 0.0
    except (TypeError, ValueError):
        return 0.0


def _to_int(value: Any) -> int:
    try:
        num = int(value or 0)
        return num if num >= 0 else 0
    except (TypeError, ValueError):
        return 0


def _resolve_stage_meta(stage_id: str) -> tuple[str, str]:
    sid = (stage_id or "").strip()
    if not sid:
        return ("unknown_stage", "unknown_stage")

    try:
        stages = const_json_loader[STAGE_TABLE]["stages"]
        if sid in stages:
            obj = stages[sid]
            code = str(obj["code"] if "code" in obj and obj["code"] else sid)
            name = str(obj["name"] if "name" in obj and obj["name"] else sid)
            return (code, name)
    except Exception:
        pass

    try:
        details = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"]
        for _, detail_obj in details:
            ro_stages = detail_obj["stages"]
            if sid in ro_stages:
                obj = ro_stages[sid]
                code = str(obj["code"] if "code" in obj and obj["code"] else sid)
                name = str(obj["name"] if "name" in obj and obj["name"] else sid)
                return (code, name)
    except Exception:
        pass

    return (sid, sid)


def _resolve_char_meta(char_id: str) -> tuple[str, str]:
    cid = (char_id or "").strip()
    if not cid:
        return ("unknown_char", "UNKNOWN")

    custom_name = ""
    try:
        from .studio_chars import get_custom_char_name_map

        custom_name = str(get_custom_char_name_map().get(cid) or "").strip()
    except Exception:
        pass

    try:
        char_table = const_json_loader[CHARACTER_TABLE]
        if cid in char_table:
            obj = char_table[cid]
            name = str(obj["name"] if "name" in obj and obj["name"] else cid)
            profession = str(
                obj["profession"] if "profession" in obj and obj["profession"] else "UNKNOWN"
            )
            return (custom_name or name, profession)
    except Exception:
        pass

    return (custom_name or cid, "UNKNOWN")


def _extract_mvp_from_ops(operators: list[dict[str, Any]]) -> dict[str, Any] | None:
    if not operators:
        return None
    valid_ops = [op for op in operators if isinstance(op, dict) and op.get("char_id")]
    if not valid_ops:
        return None
    top = max(
        valid_ops,
        key=lambda op: (
            _to_number(op.get("total_dmg")),
            _to_number(op.get("dps")),
            _to_number(op.get("heal")),
        ),
    )
    return {
        "char_id": str(top.get("char_id") or ""),
        "name": str(top.get("name") or top.get("char_id") or ""),
        "total_dmg": round(_to_number(top.get("total_dmg")), 1),
        "dps": round(_to_number(top.get("dps")), 1),
    }


def _extract_squad_from_ops(operators: list[dict[str, Any]], limit: int = 6) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    for op in operators:
        if not isinstance(op, dict):
            continue
        cid = str(op.get("char_id") or "").strip()
        if not cid:
            continue
        cname = str(op.get("name") or "").strip()
        prof = str(op.get("profession") or "").strip()
        if not cname or not prof or prof == "UNKNOWN":
            resolved_name, resolved_prof = _resolve_char_meta(cid)
            cname = cname or resolved_name
            if not prof or prof == "UNKNOWN":
                prof = resolved_prof
        out.append(
            {
                "char_id": cid,
                "name": cname or cid,
                "profession": prof or "UNKNOWN",
            }
        )
        if len(out) >= limit:
            break
    return out


def _sanitize_timeline(raw_timeline: Any) -> list[dict[str, Any]]:
    if raw_timeline is None:
        return []
    if not isinstance(raw_timeline, list):
        raise ValueError("timeline must be a list")
    out: list[dict[str, Any]] = []
    for item in raw_timeline:
        if not isinstance(item, dict):
            continue
        t = _finite_round(_to_number(item.get("t")), 2, "timeline.t")
        dps = _finite_round(_to_number(item.get("dps")), 1, "timeline.dps")
        dps5 = _finite_round(_to_number(item.get("dps5")), 1, "timeline.dps5")
        hps5 = _finite_round(_to_number(item.get("hps5")), 1, "timeline.hps5")
        dtps5 = _finite_round(_to_number(item.get("dtps5")), 1, "timeline.dtps5")
        raw_enemies = item.get("enemies")
        enemies = len(raw_enemies) if isinstance(raw_enemies, list) else _to_int(raw_enemies)
        raw_as = item.get("active_skills")
        if isinstance(raw_as, list):
            active_skills: Any = [str(s).strip()[:64] for s in raw_as if str(s).strip()][:16]
        else:
            active_skills = _to_int(raw_as)
        out.append(
            {
                "t": t,
                "dps": dps,
                "dps5": dps5,
                "hps5": hps5,
                "dtps5": dtps5,
                "enemies": enemies,
                "active_skills": active_skills,
            }
        )
        if len(out) >= MAX_TIMELINE_POINTS:
            break
    return out


def _sanitize_skill_windows(raw_windows: Any, duration_sec: float) -> list[dict[str, Any]]:
    if raw_windows is None:
        return []
    if not isinstance(raw_windows, list):
        raise ValueError("skill_windows must be a list")
    out: list[dict[str, Any]] = []
    for item in raw_windows:
        if not isinstance(item, dict):
            continue
        char_id = str(
            item.get("char_id") or item.get("owner_id") or item.get("source_id") or ""
        ).strip()
        source_id = str(item.get("source_id") or char_id).strip()
        if not char_id and not source_id:
            continue
        if not char_id:
            char_id = source_id
        is_token = bool(item.get("is_token", False))
        name = str(item.get("name") or "").strip()
        if not name:
            lookup_id = source_id if (is_token and source_id) else char_id
            resolved_name, _ = _resolve_char_meta(lookup_id)
            if (not resolved_name or resolved_name == lookup_id) and char_id != lookup_id:
                owner_name, _ = _resolve_char_meta(char_id)
                if owner_name and owner_name != char_id:
                    resolved_name = owner_name
            name = resolved_name or lookup_id
        start_sec = _finite_round(_to_number(item.get("start_sec")), 2, "skill_windows.start_sec")
        active = bool(item.get("active", False))
        raw_end = _to_number(item.get("end_sec"))
        if raw_end <= 0.0 and active and duration_sec > start_sec:
            raw_end = duration_sec
        end_sec = _finite_round(max(start_sec, raw_end), 2, "skill_windows.end_sec")
        dmg = _finite_round(_to_number(item.get("dmg")), 1, "skill_windows.dmg")
        out.append(
            {
                "char_id": char_id,
                "source_id": source_id,
                "name": name,
                "is_token": is_token,
                "start_sec": start_sec,
                "end_sec": end_sec,
                "dmg": dmg,
                "active": active,
            }
        )
        if len(out) >= MAX_SKILL_WINDOWS:
            break
    return out


def _summarize_report(report: dict[str, Any]) -> dict[str, Any]:
    ops = report.get("operators") or []
    mvp = report.get("mvp") if isinstance(report.get("mvp"), dict) else _extract_mvp_from_ops(ops)
    total_dps = round(_to_number(report.get("total_dps")), 1)
    peak_raw = report.get("peak_dps")
    peak_dps = round(_to_number(peak_raw), 1) if peak_raw is not None else total_dps
    return {
        "id": report["id"],
        "created_at": report["created_at"],
        "player_id": report.get("player_id") or "",
        "run_id": report.get("run_id") or "",
        "stage_id": report["stage_id"],
        "stage_code": report["stage_code"],
        "stage_name": report["stage_name"],
        "mode": report["mode"],
        "duration_sec": report["duration_sec"],
        "victory": report["victory"],
        "source": report["source"],
        "note": report["note"],
        "operator_count": len(ops),
        "total_damage": report["total_damage"],
        "total_heal": report["total_heal"],
        "total_taken": report["total_taken"],
        "total_dps": total_dps,
        "peak_dps": peak_dps,
        "mvp_name": str((mvp or {}).get("name") or ""),
        "mvp_char_id": str((mvp or {}).get("char_id") or ""),
        "squad": _extract_squad_from_ops(ops, limit=6),
        "has_timeline": bool(report.get("timeline")),
    }


def _normalize_index_entry(entry: dict[str, Any]) -> dict[str, Any]:
    """Ensure legacy index.json entries include 2B summary fields on read."""
    out = dict(entry)
    rid = str(out.get("id") or "").strip()
    total_dps = round(_to_number(out.get("total_dps")), 1)
    out["total_dps"] = total_dps
    out["total_damage"] = round(_to_number(out.get("total_damage")), 1)
    out["duration_sec"] = round(_to_number(out.get("duration_sec")), 2)
    out["victory"] = bool(out.get("victory", True))
    out["created_at"] = _to_int(out.get("created_at"))
    stage_id = str(out.get("stage_id") or "unknown_stage").strip() or "unknown_stage"
    out["stage_id"] = stage_id
    out["stage_code"] = str(out.get("stage_code") or stage_id)
    out["stage_name"] = str(out.get("stage_name") or stage_id)

    needs_backfill = (
        "squad" not in out
        or "mvp_name" not in out
        or "peak_dps" not in out
        or "has_timeline" not in out
    )
    legacy_full: dict[str, Any] | None = None
    if needs_backfill and rid:
        try:
            p = _report_path(rid)
            if p.is_file():
                with open(p, "r", encoding="utf-8") as f:
                    loaded = json.load(f)
                if isinstance(loaded, dict):
                    legacy_full = loaded
        except Exception:
            legacy_full = None

    if legacy_full is not None:
        ops = legacy_full.get("operators") or []
        mvp = (
            legacy_full.get("mvp")
            if isinstance(legacy_full.get("mvp"), dict)
            else _extract_mvp_from_ops(ops)
        )
        tl = legacy_full.get("timeline")
        if "peak_dps" not in out or out.get("peak_dps") is None:
            if legacy_full.get("peak_dps") is not None:
                out["peak_dps"] = round(_to_number(legacy_full.get("peak_dps")), 1)
            elif isinstance(tl, list) and tl:
                out["peak_dps"] = round(
                    max(
                        (
                            max(_to_number(pt.get("dps5")), _to_number(pt.get("dps")))
                            for pt in tl
                            if isinstance(pt, dict)
                        ),
                        default=total_dps,
                    ),
                    1,
                )
            else:
                out["peak_dps"] = total_dps
        if "mvp_name" not in out:
            out["mvp_name"] = str((mvp or {}).get("name") or "")
        if "mvp_char_id" not in out:
            out["mvp_char_id"] = str((mvp or {}).get("char_id") or "")
        if "squad" not in out or not isinstance(out.get("squad"), list):
            out["squad"] = _extract_squad_from_ops(ops, limit=6)
        if "has_timeline" not in out:
            out["has_timeline"] = bool(tl)
    else:
        out["peak_dps"] = (
            round(_to_number(out.get("peak_dps")), 1)
            if out.get("peak_dps") is not None
            else total_dps
        )
        out["mvp_name"] = str(out.get("mvp_name") or "")
        out["mvp_char_id"] = str(out.get("mvp_char_id") or "")
        raw_sq = out.get("squad")
        if isinstance(raw_sq, list):
            out["squad"] = [
                {
                    "char_id": str(s.get("char_id") or ""),
                    "name": str(s.get("name") or s.get("char_id") or ""),
                    "profession": str(s.get("profession") or "UNKNOWN"),
                }
                for s in raw_sq[:6]
                if isinstance(s, dict) and s.get("char_id")
            ]
        else:
            out["squad"] = []
        out["has_timeline"] = bool(out.get("has_timeline", False))
    return out


def save_battle_report(payload: dict[str, Any]) -> dict[str, Any]:
    """Enrich and persist a battle report, enforcing the rolling cap."""
    if not isinstance(payload, dict):
        raise ValueError("Report payload must be a JSON object")

    stage_id = str(payload.get("stage_id") or "").strip() or "unknown_stage"
    player_id = str(payload.get("player_id") or "").strip()
    run_id = str(payload.get("run_id") or "").strip()
    mode = str(payload.get("mode") or "NORMAL").strip() or "NORMAL"
    duration_sec = round(_to_number(payload.get("duration_sec")), 2)
    victory = bool(payload.get("victory", True))
    source = str(payload.get("source") or "manual").strip() or "manual"
    note = str(payload.get("note") or "").strip()
    raw_ops = payload.get("operators") or []
    if not isinstance(raw_ops, list):
        raise ValueError("operators must be a list")
    if len(raw_ops) > MAX_REPORT_OPERATORS:
        raise ValueError(f"operators supports at most {MAX_REPORT_OPERATORS} entries")

    timeline = _sanitize_timeline(payload.get("timeline"))
    skill_windows = _sanitize_skill_windows(payload.get("skill_windows"), duration_sec)

    now_ms = int(time.time() * 1000)
    created_at = int(now_ms // 1000)
    report_id = _sanitize_report_id(f"br_{now_ms}_{uuid4().hex[:6]}")
    stage_code, stage_name = _resolve_stage_meta(stage_id)

    denom = max(duration_sec, 0.1)
    operators: list[dict[str, Any]] = []
    total_damage = 0.0
    total_heal = 0.0
    total_taken = 0.0
    team_phys = 0.0
    team_arts = 0.0
    team_true = 0.0
    team_elem = 0.0
    total_eff_dmg = 0.0
    total_overkill = 0.0
    total_skill_dmg = 0.0

    for item in raw_ops:
        if not isinstance(item, dict):
            continue
        char_id = str(item.get("char_id") or item.get("owner_id") or "").strip()
        if not char_id:
            continue
        phys_raw = item.get("phys_dmg") if item.get("phys_dmg") is not None else item.get("phys")
        arts_raw = item.get("arts_dmg") if item.get("arts_dmg") is not None else item.get("arts")
        elem_raw = item.get("elem_dmg") if item.get("elem_dmg") is not None else item.get("elem")
        taken_raw = item.get("dmg_taken") if item.get("dmg_taken") is not None else item.get("taken")

        phys_dmg = _finite_round(_to_number(phys_raw), 1, "operator phys_dmg")
        arts_dmg = _finite_round(_to_number(arts_raw), 1, "operator arts_dmg")
        true_dmg = _finite_round(_to_number(item.get("true_dmg")), 1, "operator true_dmg")
        elem_dmg = _finite_round(_to_number(elem_raw), 1, "operator elem_dmg")
        heal = _finite_round(_to_number(item.get("heal")), 1, "operator heal")
        dmg_taken = _finite_round(_to_number(taken_raw), 1, "operator dmg_taken")
        hits = _to_int(item.get("hits"))
        skill_dmg = _finite_round(_to_number(item.get("skill_dmg")), 1, "operator skill_dmg")
        skill_sec = _finite_round(_to_number(item.get("skill_sec")), 1, "operator skill_sec")
        eff_dmg = _finite_round(_to_number(item.get("eff_dmg")), 1, "operator eff_dmg")
        overkill = _finite_round(_to_number(item.get("overkill")), 1, "operator overkill")

        total_dmg = _finite_round(
            phys_dmg + arts_dmg + true_dmg + elem_dmg, 1, "operator total_dmg"
        )
        dps = _finite_round(total_dmg / denom, 1, "operator dps")
        char_name, profession = _resolve_char_meta(char_id)

        team_phys = _finite_round(team_phys + phys_dmg, 1, "team_phys")
        team_arts = _finite_round(team_arts + arts_dmg, 1, "team_arts")
        team_true = _finite_round(team_true + true_dmg, 1, "team_true")
        team_elem = _finite_round(team_elem + elem_dmg, 1, "team_elem")
        total_damage = _finite_round(total_damage + total_dmg, 1, "total_damage")
        total_heal = _finite_round(total_heal + heal, 1, "total_heal")
        total_taken = _finite_round(total_taken + dmg_taken, 1, "total_taken")
        total_eff_dmg = _finite_round(total_eff_dmg + eff_dmg, 1, "total_eff_dmg")
        total_overkill = _finite_round(total_overkill + overkill, 1, "total_overkill")
        total_skill_dmg = _finite_round(total_skill_dmg + skill_dmg, 1, "total_skill_dmg")
        _finite_round(total_dmg + heal, 1, "operator total_dmg+heal")

        operators.append(
            {
                "char_id": char_id,
                "name": char_name,
                "profession": profession,
                "phys_dmg": phys_dmg,
                "arts_dmg": arts_dmg,
                "true_dmg": true_dmg,
                "elem_dmg": elem_dmg,
                "total_dmg": total_dmg,
                "dps": dps,
                "heal": heal,
                "dmg_taken": dmg_taken,
                "hits": hits,
                "skill_dmg": skill_dmg,
                "skill_sec": skill_sec,
                "eff_dmg": eff_dmg,
                "overkill": overkill,
            }
        )

    operators.sort(key=lambda op: (op["total_dmg"] + op["heal"]), reverse=True)

    total_damage = _finite_round(total_damage, 1, "total_damage")
    total_heal = _finite_round(total_heal, 1, "total_heal")
    total_taken = _finite_round(total_taken, 1, "total_taken")
    total_dps = _finite_round(total_damage / denom, 1, "total_dps")
    damage_breakdown = {
        "phys_dmg": team_phys,
        "arts_dmg": team_arts,
        "true_dmg": team_true,
        "elem_dmg": team_elem,
    }
    if timeline:
        peak_dps = _finite_round(
            max(max(pt["dps5"], pt["dps"]) for pt in timeline),
            1,
            "peak_dps",
        )
    else:
        peak_dps = total_dps
    mvp = _extract_mvp_from_ops(operators)

    report: dict[str, Any] = {
        "id": report_id,
        "created_at": created_at,
        "player_id": player_id,
        "run_id": run_id,
        "stage_id": stage_id,
        "stage_code": stage_code,
        "stage_name": stage_name,
        "mode": mode,
        "duration_sec": duration_sec,
        "victory": victory,
        "source": source,
        "note": note,
        "operators": operators,
        "total_damage": total_damage,
        "total_heal": total_heal,
        "total_taken": total_taken,
        "total_dps": total_dps,
        "total_eff_dmg": total_eff_dmg,
        "total_overkill": total_overkill,
        "total_skill_dmg": total_skill_dmg,
        "damage_breakdown": damage_breakdown,
        "peak_dps": peak_dps,
        "mvp": mvp,
        "timeline": timeline,
        "skill_windows": skill_windows,
    }

    with player_save_lock("studio_battle_reports"):
        _atomic_write_json(_report_path(report_id), report, allow_nan=False)

        entries = [_summarize_report(report)] + [
            e for e in _read_index() if e.get("id") != report_id
        ]
        pruned = entries[MAX_BATTLE_REPORTS:]
        kept = entries[:MAX_BATTLE_REPORTS]
        # Commit index before deleting unreferenced pruned files
        _write_index(kept)
        for old in pruned:
            old_id = str(old.get("id") or "")
            if not old_id:
                continue
            try:
                _report_path(old_id).unlink(missing_ok=True)
            except Exception:
                pass
    return report


def list_battle_reports(limit: int = 50) -> dict[str, Any]:
    """List saved battle report summaries newest-first."""
    safe_limit = max(1, int(limit or 50))
    entries = [_normalize_index_entry(e) for e in _read_index()]
    return {
        "ok": True,
        "total": len(entries),
        "reports": entries[:safe_limit],
    }


def get_battle_report(report_id: str) -> dict[str, Any]:
    """Load a full battle report by ID, backfilling 2B defaults on legacy files."""
    path = _report_path(report_id)
    if not path.is_file():
        raise KeyError(f"Battle report not found: {report_id}")
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
    except (json.JSONDecodeError, OSError) as exc:
        raise ValueError(f"Corrupt battle report JSON for {report_id}: {exc}") from exc
    if not isinstance(data, dict):
        raise ValueError(f"Corrupt battle report payload for {report_id}")

    ops = data.get("operators")
    if isinstance(ops, list):
        for op in ops:
            if isinstance(op, dict):
                op.setdefault("skill_dmg", 0.0)
                op.setdefault("skill_sec", 0.0)
                op.setdefault("eff_dmg", 0.0)
                op.setdefault("overkill", 0.0)
    else:
        ops = []
        data["operators"] = ops

    if not isinstance(data.get("timeline"), list):
        data["timeline"] = []
    if not isinstance(data.get("skill_windows"), list):
        data["skill_windows"] = []
    if not isinstance(data.get("damage_breakdown"), dict):
        data["damage_breakdown"] = {
            "phys_dmg": round(sum(_to_number(o.get("phys_dmg")) for o in ops if isinstance(o, dict)), 1),
            "arts_dmg": round(sum(_to_number(o.get("arts_dmg")) for o in ops if isinstance(o, dict)), 1),
            "true_dmg": round(sum(_to_number(o.get("true_dmg")) for o in ops if isinstance(o, dict)), 1),
            "elem_dmg": round(sum(_to_number(o.get("elem_dmg")) for o in ops if isinstance(o, dict)), 1),
        }
    total_dps = round(_to_number(data.get("total_dps")), 1)
    if data.get("peak_dps") is None:
        tl = data["timeline"]
        if tl:
            data["peak_dps"] = round(
                max(
                    (
                        max(_to_number(pt.get("dps5")), _to_number(pt.get("dps")))
                        for pt in tl
                        if isinstance(pt, dict)
                    ),
                    default=total_dps,
                ),
                1,
            )
        else:
            data["peak_dps"] = total_dps
    if "mvp" not in data:
        data["mvp"] = _extract_mvp_from_ops(ops)
    return data


def get_stage_leaderboard(
    stage_id: str = "",
    victory_only: bool = False,
    limit: int = 20,
) -> dict[str, Any]:
    """Build distinct stage catalog and ranked runs leaderboard across saved battle reports."""
    want_stage = str(stage_id or "").strip()
    safe_limit = max(1, min(200, int(limit or 20)))
    all_entries = [_normalize_index_entry(e) for e in _read_index()]

    # Build distinct stages summary across saved reports for stage filter dropdown
    stage_buckets: dict[str, dict[str, Any]] = {}
    for entry in all_entries:
        if victory_only and not entry["victory"]:
            continue
        sid = entry["stage_id"]
        dps_val = _to_number(entry.get("total_dps"))
        dur_val = _to_number(entry.get("duration_sec"))
        bucket = stage_buckets.get(sid)
        if bucket is None:
            bucket = {
                "stage_id": sid,
                "stage_code": entry["stage_code"],
                "stage_name": entry["stage_name"],
                "run_count": 0,
                "best_dps": 0.0,
                "fastest_sec": None,
                "fastest_win_sec": None,
            }
            stage_buckets[sid] = bucket
        bucket["run_count"] += 1
        if dps_val > bucket["best_dps"]:
            bucket["best_dps"] = round(dps_val, 1)
        if bucket["fastest_sec"] is None or dur_val < bucket["fastest_sec"]:
            bucket["fastest_sec"] = round(dur_val, 2)
        if entry["victory"]:
            if bucket["fastest_win_sec"] is None or dur_val < bucket["fastest_win_sec"]:
                bucket["fastest_win_sec"] = round(dur_val, 2)

    stages: list[dict[str, Any]] = []
    for bucket in stage_buckets.values():
        fastest = (
            bucket["fastest_win_sec"]
            if bucket["fastest_win_sec"] is not None
            else (bucket["fastest_sec"] if bucket["fastest_sec"] is not None else 0.0)
        )
        stages.append(
            {
                "stage_id": bucket["stage_id"],
                "stage_code": bucket["stage_code"],
                "stage_name": bucket["stage_name"],
                "run_count": bucket["run_count"],
                "best_dps": round(float(bucket["best_dps"]), 1),
                "fastest_sec": round(float(fastest), 2),
            }
        )
    stages.sort(key=lambda s: (-s["run_count"], -s["best_dps"], s["stage_id"]))

    filtered = [
        e
        for e in all_entries
        if (not victory_only or e["victory"])
        and (not want_stage or e["stage_id"] == want_stage)
    ]
    filtered.sort(
        key=lambda e: (
            -_to_number(e.get("total_dps")),
            _to_number(e.get("duration_sec")),
            -_to_number(e.get("total_damage")),
            -_to_int(e.get("created_at")),
        )
    )

    ranked_entries: list[dict[str, Any]] = []
    for idx, e in enumerate(filtered[:safe_limit], start=1):
        ranked_entries.append(
            {
                "rank": idx,
                "id": str(e["id"]),
                "created_at": _to_int(e.get("created_at")),
                "stage_id": e["stage_id"],
                "stage_code": e["stage_code"],
                "stage_name": e["stage_name"],
                "victory": bool(e["victory"]),
                "duration_sec": round(_to_number(e.get("duration_sec")), 2),
                "total_damage": round(_to_number(e.get("total_damage")), 1),
                "total_dps": round(_to_number(e.get("total_dps")), 1),
                "peak_dps": round(_to_number(e.get("peak_dps")), 1),
                "mvp_name": str(e.get("mvp_name") or ""),
                "mvp_char_id": str(e.get("mvp_char_id") or ""),
                "squad": list(e.get("squad") or []),
                "has_timeline": bool(e.get("has_timeline", False)),
            }
        )

    return {
        "ok": True,
        "stage_id": want_stage,
        "victory_only": bool(victory_only),
        "stages": stages,
        "entries": ranked_entries,
    }


def delete_battle_report(report_id: str) -> dict[str, Any]:
    """Delete a battle report and update index.json."""
    safe_id = _sanitize_report_id(report_id)
    path = _report_path(safe_id)
    with player_save_lock("studio_battle_reports"):
        entries = _read_index()
        new_entries = [e for e in entries if e.get("id") != safe_id]
        existed = path.is_file() or (len(new_entries) != len(entries))
        if not existed:
            raise KeyError(f"Battle report not found: {safe_id}")

        _write_index(new_entries)
        path.unlink(missing_ok=True)
    return {"ok": True, "deleted": safe_id}


def clear_battle_reports() -> dict[str, Any]:
    """Delete all stored battle reports and reset index.json."""
    removed = 0
    with player_save_lock("studio_battle_reports"):
        _write_index([])
        if BATTLE_REPORTS_DIR.is_dir():
            for p in BATTLE_REPORTS_DIR.glob("*.json"):
                if p.name == _INDEX_FILENAME:
                    continue
                try:
                    p.unlink(missing_ok=True)
                    removed += 1
                except Exception:
                    pass
    return {"ok": True, "cleared": removed}


def aggregate_reports_for_run(
    start_ts: int = 0,
    end_ts: int = 0,
    stage_ids: list[str] | None = None,
    limit: int = 30,
    *,
    player_id: str = "",
    run_id: str = "",
) -> dict[str, Any]:
    """Aggregate saved battle reports matching player_id, run_id, time window, and stage IDs."""
    safe_limit = max(1, int(limit or 30))
    start_bound = max(0, int(start_ts or 0))
    end_bound = max(0, int(end_ts or 0))
    stage_filter = {str(s).strip() for s in (stage_ids or []) if str(s).strip()}
    want_pid = str(player_id or "").strip()
    want_rid = str(run_id or "").strip()

    entries = _read_index()
    matched_reports: list[dict[str, Any]] = []
    for entry in entries:
        rid = str(entry.get("id") or "").strip()
        if not rid:
            continue
        if want_pid:
            entry_pid = str(entry.get("player_id") or "").strip()
            if entry_pid != want_pid:
                continue
        if want_rid:
            entry_rid = str(entry.get("run_id") or "").strip()
            if entry_rid != want_rid:
                continue
        created_at = _to_int(entry.get("created_at"))
        if start_bound > 0 and created_at < start_bound:
            continue
        if end_bound > 0 and created_at > end_bound:
            continue
        stage_id = str(entry.get("stage_id") or "").strip()
        if stage_filter and stage_id not in stage_filter:
            continue
        try:
            full = get_battle_report(rid)
        except (KeyError, ValueError):
            continue
        if want_pid and str(full.get("player_id") or "").strip() != want_pid:
            continue
        if want_rid and str(full.get("run_id") or "").strip() != want_rid:
            continue
        matched_reports.append(full)
        if len(matched_reports) >= safe_limit:
            break

    matched_reports.sort(key=lambda r: _to_int(r.get("created_at")))

    total_damage = 0.0
    total_heal = 0.0
    total_taken = 0.0
    total_duration_sec = 0.0
    op_acc: dict[str, dict[str, Any]] = {}
    zone_battles: list[dict[str, Any]] = []

    for rep in matched_reports:
        rep_dmg = _to_number(rep.get("total_damage"))
        rep_heal = _to_number(rep.get("total_heal"))
        rep_taken = _to_number(rep.get("total_taken"))
        rep_dur = _to_number(rep.get("duration_sec"))
        total_damage += rep_dmg
        total_heal += rep_heal
        total_taken += rep_taken
        total_duration_sec += rep_dur

        zone_battles.append(
            {
                "id": str(rep.get("id") or ""),
                "stage_id": str(rep.get("stage_id") or ""),
                "stage_code": str(rep.get("stage_code") or rep.get("stage_id") or ""),
                "stage_name": str(rep.get("stage_name") or rep.get("stage_id") or ""),
                "total_damage": round(rep_dmg, 1),
                "duration_sec": round(rep_dur, 2),
                "victory": bool(rep.get("victory", True)),
                "created_at": _to_int(rep.get("created_at")),
            }
        )

        for op in rep.get("operators") or []:
            if not isinstance(op, dict):
                continue
            cid = str(op.get("char_id") or "").strip()
            if not cid:
                continue
            op_dmg = _to_number(op.get("total_dmg"))
            op_dps = _to_number(op.get("dps"))
            bucket = op_acc.get(cid)
            if bucket is None:
                cname = str(op.get("name") or "").strip()
                prof = str(op.get("profession") or "").strip()
                if not cname or not prof or prof == "UNKNOWN":
                    resolved_name, resolved_prof = _resolve_char_meta(cid)
                    cname = cname or resolved_name
                    if not prof or prof == "UNKNOWN":
                        prof = resolved_prof
                bucket = {
                    "char_id": cid,
                    "char_name": cname or cid,
                    "profession": prof or "UNKNOWN",
                    "phys_dmg": 0.0,
                    "arts_dmg": 0.0,
                    "true_dmg": 0.0,
                    "elem_dmg": 0.0,
                    "heal": 0.0,
                    "dmg_taken": 0.0,
                    "total_damage": 0.0,
                    "dps_sum": 0.0,
                    "battles": 0,
                }
                op_acc[cid] = bucket
            bucket["phys_dmg"] += _to_number(op.get("phys_dmg"))
            bucket["arts_dmg"] += _to_number(op.get("arts_dmg"))
            bucket["true_dmg"] += _to_number(op.get("true_dmg"))
            bucket["elem_dmg"] += _to_number(op.get("elem_dmg"))
            bucket["heal"] += _to_number(op.get("heal"))
            bucket["dmg_taken"] += _to_number(op.get("dmg_taken"))
            bucket["total_damage"] += op_dmg
            bucket["dps_sum"] += op_dps
            bucket["battles"] += 1

    operators: list[dict[str, Any]] = []
    for bucket in op_acc.values():
        battles = max(1, int(bucket["battles"]))
        operators.append(
            {
                "char_id": bucket["char_id"],
                "char_name": bucket["char_name"],
                "profession": bucket["profession"],
                "phys_dmg": round(bucket["phys_dmg"], 1),
                "arts_dmg": round(bucket["arts_dmg"], 1),
                "true_dmg": round(bucket["true_dmg"], 1),
                "elem_dmg": round(bucket["elem_dmg"], 1),
                "heal": round(bucket["heal"], 1),
                "dmg_taken": round(bucket["dmg_taken"], 1),
                "total_damage": round(bucket["total_damage"], 1),
                "avg_dps": round(bucket["dps_sum"] / battles, 1),
                "battles": int(bucket["battles"]),
            }
        )

    operators.sort(key=lambda o: (o["total_damage"], o["avg_dps"]), reverse=True)
    mvp_char = dict(operators[0]) if operators else None
    total_dps = round(total_damage / max(total_duration_sec, 0.1), 1) if matched_reports else 0.0

    return {
        "battles_count": len(matched_reports),
        "total_damage": round(total_damage, 1),
        "total_heal": round(total_heal, 1),
        "total_taken": round(total_taken, 1),
        "total_dps": total_dps,
        "total_duration_sec": round(total_duration_sec, 2),
        "mvp_char": mvp_char,
        "operators": operators,
        "zone_battles": zone_battles,
    }
