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


def _summarize_report(report: dict[str, Any]) -> dict[str, Any]:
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
        "operator_count": len(report.get("operators") or []),
        "total_damage": report["total_damage"],
        "total_heal": report["total_heal"],
        "total_taken": report["total_taken"],
        "total_dps": report["total_dps"],
    }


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

    now_ms = int(time.time() * 1000)
    created_at = int(now_ms // 1000)
    report_id = _sanitize_report_id(f"br_{now_ms}_{uuid4().hex[:6]}")
    stage_code, stage_name = _resolve_stage_meta(stage_id)

    denom = max(duration_sec, 0.1)
    operators: list[dict[str, Any]] = []
    total_damage = 0.0
    total_heal = 0.0
    total_taken = 0.0

    for item in raw_ops:
        if not isinstance(item, dict):
            continue
        char_id = str(item.get("char_id") or "").strip()
        if not char_id:
            continue
        phys_dmg = round(_to_number(item.get("phys_dmg")), 1)
        arts_dmg = round(_to_number(item.get("arts_dmg")), 1)
        true_dmg = round(_to_number(item.get("true_dmg")), 1)
        elem_dmg = round(_to_number(item.get("elem_dmg")), 1)
        heal = round(_to_number(item.get("heal")), 1)
        dmg_taken = round(_to_number(item.get("dmg_taken")), 1)
        hits = _to_int(item.get("hits"))

        total_dmg = _finite_round(
            phys_dmg + arts_dmg + true_dmg + elem_dmg, 1, "operator total_dmg"
        )
        dps = _finite_round(total_dmg / denom, 1, "operator dps")
        char_name, profession = _resolve_char_meta(char_id)

        total_damage = _finite_round(total_damage + total_dmg, 1, "total_damage")
        total_heal = _finite_round(total_heal + heal, 1, "total_heal")
        total_taken = _finite_round(total_taken + dmg_taken, 1, "total_taken")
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
            }
        )

    operators.sort(key=lambda op: (op["total_dmg"] + op["heal"]), reverse=True)

    total_damage = _finite_round(total_damage, 1, "total_damage")
    total_heal = _finite_round(total_heal, 1, "total_heal")
    total_taken = _finite_round(total_taken, 1, "total_taken")
    total_dps = _finite_round(total_damage / denom, 1, "total_dps")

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
    entries = _read_index()
    return {
        "ok": True,
        "total": len(entries),
        "reports": entries[:safe_limit],
    }


def get_battle_report(report_id: str) -> dict[str, Any]:
    """Load a full battle report by ID."""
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
    return data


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
