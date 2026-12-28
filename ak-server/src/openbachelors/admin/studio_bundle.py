"""Studio S4: Bundle export/validate/import (akbundle/v1), runtime payload & summary."""

from __future__ import annotations

from copy import deepcopy
import hashlib
import json
import math
import os
from pathlib import Path
import sys
import time
from typing import Any
from uuid import uuid4

from ..const.filepath import (
    CHARACTER_TABLE,
    ENEMY_HANDBOOK_TABLE,
    ROGUELIKE_TOPIC_TABLE,
    STAGE_TABLE,
)
from ..util.const_json_loader import const_json_loader
from . import studio_chars, studio_levels, studio_roguelike, studio_stories
from .battle_reports import list_battle_reports
from .snapshots import _atomic_write_json
from .trainer_state import trainer_state_store

OPERATOR_MODS_PATH = Path("save/operator_mods.json")
MAX_BUNDLE_ITEMS = 200


def _canonicalize_for_hash(value: Any) -> Any:
    """Recursively normalize finite integer-valued floats to int for cross-language SHA256 stability."""
    if isinstance(value, bool) or value is None:
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError(f"Non-finite float not allowed in bundle: {value!r}")
        if value.is_integer():
            return int(value)  # also normalizes -0.0 -> 0
        return value
    if isinstance(value, dict):
        return {k: _canonicalize_for_hash(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_canonicalize_for_hash(item) for item in value]
    return value


def compute_bundle_sha256(payload: dict[str, Any]) -> str:
    """Compute canonical SHA256 hex digest for a bundle payload dict."""
    normalized = _canonicalize_for_hash(payload)
    canonical = json.dumps(
        normalized,
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
        allow_nan=False,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _mods_store_path() -> Path:
    if _use_mod_sandbox():
        try:
            from . import mod_sandbox

            return Path(mod_sandbox.OPERATOR_MODS_PATH)
        except Exception:
            pass
    return Path(OPERATOR_MODS_PATH)


class _FileRollbackTxn:
    """Track pre-existing and newly created target files and roll back atomically on failure."""

    def __init__(self) -> None:
        self._originals: dict[Path, bytes] = {}
        self._created: list[Path] = []
        self._tracked: set[Path] = set()

    def track(self, path: str | Path) -> None:
        target = Path(path)
        key = target.resolve() if target.is_absolute() else target
        if key in self._tracked:
            return
        self._tracked.add(key)
        if target.is_file():
            self._originals[target] = target.read_bytes()
        else:
            self._created.append(target)

    def rollback(self) -> None:
        for path in reversed(self._created):
            try:
                path.unlink(missing_ok=True)
            except OSError:
                pass
        for path, raw_bytes in self._originals.items():
            try:
                path.parent.mkdir(parents=True, exist_ok=True)
                tmp = path.parent / f".{path.name}.rb.{uuid4().hex[:6]}.tmp"
                with open(tmp, "wb") as f:
                    f.write(raw_bytes)
                    f.flush()
                    os.fsync(f.fileno())
                os.replace(tmp, path)
            except OSError:
                pass


def _use_mod_sandbox() -> bool:
    return "openbachelors.admin.mod_sandbox" in sys.modules or (
        CHARACTER_TABLE in const_json_loader
    )


def _load_mods_store() -> dict[str, Any]:
    if _use_mod_sandbox():
        try:
            from . import mod_sandbox

            return mod_sandbox.load_operator_mods()
        except Exception:
            pass
    path = Path(OPERATOR_MODS_PATH)
    if not path.is_file():
        return {"revision": 0, "mods": {}}
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, dict):
            mods = data.get("mods")
            return {
                "revision": int(data.get("revision") or 0),
                "mods": dict(mods) if isinstance(mods, dict) else {},
            }
    except Exception:
        pass
    return {"revision": 0, "mods": {}}


def _save_mods_store(store: dict[str, Any]) -> None:
    if _use_mod_sandbox():
        try:
            from . import mod_sandbox

            mod_sandbox.save_operator_mods(store)
            return
        except Exception:
            pass
    _atomic_write_json(Path(OPERATOR_MODS_PATH), store)


def export_studio_bundle(
    name: str = "ArknightsCS Studio Bundle",
    include_builtin: bool = False,
    include_mods: bool = True,
    include_tech: bool = True,
    include_rules: bool = True,
) -> dict[str, Any]:
    """Export Studio packs, stories, custom chars, mods, tech tree & rules as akbundle/v1."""
    if include_builtin:
        packs = studio_roguelike.list_packs()["packs"]
    else:
        packs = studio_roguelike.list_user_packs()
    stories = [
        s
        for s in studio_stories.list_stories()["stories"]
        if include_builtin or not s.get("builtin")
    ]
    chars = [
        c
        for c in studio_chars.list_custom_chars()["chars"]
        if include_builtin or not c.get("builtin")
    ]
    levels = [
        lv
        for lv in studio_levels.list_levels()["levels"]
        if include_builtin or not lv.get("builtin")
    ]

    payload: dict[str, Any] = {
        "roguelike_packs": packs,
        "story_packs": stories,
        "custom_chars": chars,
        "custom_levels": levels,
    }

    if include_mods:
        mods_store = _load_mods_store()
        operator_mods: dict[str, Any] = {}
        for cid, raw_mod in sorted((mods_store.get("mods") or {}).items()):
            if isinstance(raw_mod, dict):
                try:
                    operator_mods[str(cid)] = studio_chars._clamp_stats(raw_mod)
                except ValueError:
                    continue
        payload["operator_mods"] = operator_mods

    if include_tech:
        tech = studio_roguelike.get_tech_tree()
        payload["tech_tree_enabled_ids"] = sorted(
            n["id"] for n in tech["nodes"] if n.get("enabled")
        )

    if include_rules:
        payload["runtime_rules"] = studio_roguelike.get_studio_rules()

    return {
        "schema": "akbundle/v1",
        "name": str(name or "ArknightsCS Studio Bundle").strip(),
        "exported_at": int(time.time()),
        "sha256": compute_bundle_sha256(payload),
        "payload": payload,
    }


def _known_stage_ids() -> set[str] | None:
    if ROGUELIKE_TOPIC_TABLE not in const_json_loader and STAGE_TABLE not in const_json_loader:
        return None
    known: set[str] = set()
    try:
        if ROGUELIKE_TOPIC_TABLE in const_json_loader:
            details = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"]
            for _, t_obj in details:
                stages = t_obj["stages"]
                known.update(str(k) for k, _ in stages)
    except Exception:
        pass
    try:
        if STAGE_TABLE in const_json_loader:
            stages = const_json_loader[STAGE_TABLE]["stages"]
            known.update(str(k) for k, _ in stages)
    except Exception:
        pass
    return known if known else None


def _known_char_and_skill_ids() -> tuple[set[str] | None, set[str] | None]:
    known_chars: set[str] | None = None
    known_skills: set[str] | None = None
    try:
        if CHARACTER_TABLE in const_json_loader:
            ct = const_json_loader[CHARACTER_TABLE]
            known_chars = {str(cid) for cid, _ in ct if studio_chars._is_char_id(str(cid))}
    except Exception:
        pass
    try:
        if studio_chars.SKILL_TABLE in const_json_loader:
            st = const_json_loader[studio_chars.SKILL_TABLE]
            known_skills = {str(sid) for sid, _ in st}
    except Exception:
        pass
    return known_chars, known_skills


def _existing_user_pack_ids() -> set[str]:
    return studio_roguelike.list_user_pack_ids()


def _existing_user_story_ids() -> set[str]:
    return {
        str(s["id"])
        for s in studio_stories.list_stories()["stories"]
        if not s.get("builtin") and s.get("id")
    }


def _known_enemy_ids() -> set[str] | None:
    if ENEMY_HANDBOOK_TABLE not in const_json_loader:
        return None
    try:
        ed = const_json_loader[ENEMY_HANDBOOK_TABLE]["enemyData"]
        known = {str(k) for k, _ in ed}
        if known:
            return known
    except Exception:
        pass
    return None


def _existing_user_char_ids() -> set[str]:
    return {
        str(c["id"])
        for c in studio_chars.list_custom_chars()["chars"]
        if not c.get("builtin") and c.get("id")
    }


def _existing_user_level_ids() -> set[str]:
    return {
        str(lv["id"])
        for lv in studio_levels.list_levels()["levels"]
        if not lv.get("builtin") and lv.get("id")
    }


def validate_studio_bundle(bundle: dict[str, Any]) -> dict[str, Any]:
    """Audit an akbundle/v1 bundle for schema, integrity SHA256, conflicts & missing refs."""
    errors: list[str] = []
    conflicts: list[dict[str, str]] = []
    missing_refs: list[dict[str, str]] = []
    warnings: list[str] = []

    if not isinstance(bundle, dict):
        return {
            "ok": False,
            "schema_ok": False,
            "sha256_ok": False,
            "expected_sha256": "",
            "counts": {},
            "errors": ["Bundle must be a JSON object"],
            "conflicts": [],
            "missing_refs": [],
            "warnings": [],
        }

    schema_ok = str(bundle.get("schema") or "").strip() == "akbundle/v1"
    if not schema_ok:
        errors.append("Bundle schema must be 'akbundle/v1'")

    payload = bundle.get("payload")
    if not isinstance(payload, dict):
        errors.append("Bundle payload must be a JSON object")
        return {
            "ok": False,
            "schema_ok": schema_ok,
            "sha256_ok": False,
            "expected_sha256": "",
            "counts": {},
            "errors": errors,
            "conflicts": [],
            "missing_refs": [],
            "warnings": [],
        }

    try:
        computed_sha = compute_bundle_sha256(payload)
    except (TypeError, ValueError) as exc:
        errors.append(f"Bundle payload is not strictly JSON-serializable: {exc}")
        return {
            "ok": False,
            "schema_ok": schema_ok,
            "sha256_ok": False,
            "expected_sha256": "",
            "counts": {},
            "errors": errors,
            "conflicts": [],
            "missing_refs": [],
            "warnings": [],
        }
    claimed_sha = str(bundle.get("sha256") or "").strip().lower()
    sha256_ok = bool(claimed_sha) and claimed_sha == computed_sha
    if not sha256_ok:
        errors.append("Bundle sha256 mismatch")

    for section in ("roguelike_packs", "story_packs", "custom_chars", "custom_levels", "tech_tree_enabled_ids"):
        sec_val = payload.get(section)
        if isinstance(sec_val, list) and len(sec_val) > MAX_BUNDLE_ITEMS:
            errors.append(f"payload.{section} exceeds max {MAX_BUNDLE_ITEMS} items")
    mods_check = payload.get("operator_mods")
    if isinstance(mods_check, dict) and len(mods_check) > MAX_BUNDLE_ITEMS:
        errors.append(f"payload.operator_mods exceeds max {MAX_BUNDLE_ITEMS} items")

    known_stages = _known_stage_ids()
    known_chars, known_skills = _known_char_and_skill_ids()
    known_enemies = _known_enemy_ids()
    existing_packs = _existing_user_pack_ids()
    existing_stories = _existing_user_story_ids()
    existing_chars = _existing_user_char_ids()
    existing_levels = _existing_user_level_ids()
    existing_mods = set(_load_mods_store().get("mods", {}).keys())

    # 1. roguelike_packs
    packs_raw = payload.get("roguelike_packs") or []
    if not isinstance(packs_raw, list):
        errors.append("payload.roguelike_packs must be a list")
        packs_raw = []
    elif len(packs_raw) > MAX_BUNDLE_ITEMS:
        packs_raw = []
    for idx, p_raw in enumerate(packs_raw):
        try:
            norm = studio_roguelike._normalize_pack(p_raw, builtin=False)
        except Exception as exc:
            errors.append(f"roguelike_packs[{idx}]: {exc}")
            continue
        pid = norm["id"]
        if pid in studio_roguelike.BUILTIN_PACK_IDS:
            conflicts.append({"kind": "roguelike_pack", "id": pid, "reason": "builtin"})
        elif pid in existing_packs:
            conflicts.append({"kind": "roguelike_pack", "id": pid, "reason": "existing"})
        if known_stages is not None:
            for z in norm["zones"]:
                for n in z["nodes"]:
                    stage = str(n.get("stage") or "").strip()
                    if stage and stage not in known_stages:
                        missing_refs.append(
                            {"kind": "stage", "id": stage, "owner": f"pack:{pid}"}
                        )

    # 2. story_packs
    stories_raw = payload.get("story_packs") or []
    if not isinstance(stories_raw, list):
        errors.append("payload.story_packs must be a list")
        stories_raw = []
    elif len(stories_raw) > MAX_BUNDLE_ITEMS:
        stories_raw = []
    for idx, s_raw in enumerate(stories_raw):
        try:
            norm = studio_stories.validate_story_pack(s_raw)
        except Exception as exc:
            errors.append(f"story_packs[{idx}]: {exc}")
            continue
        sid = norm["id"]
        if sid in studio_stories.BUILTIN_STORY_IDS:
            conflicts.append({"kind": "story_pack", "id": sid, "reason": "builtin"})
        elif sid in existing_stories:
            conflicts.append({"kind": "story_pack", "id": sid, "reason": "existing"})
        if known_chars is not None:
            for sc in norm["scenes"]:
                for ch in sc["choices"]:
                    for eff in ch.get("effects") or []:
                        if eff.get("type") == "grant_special_op":
                            cid = str(eff.get("char_id") or "")
                            if cid and cid not in known_chars:
                                missing_refs.append(
                                    {"kind": "char", "id": cid, "owner": f"story:{sid}"}
                                )

    # 3. custom_chars
    chars_raw = payload.get("custom_chars") or []
    if not isinstance(chars_raw, list):
        errors.append("payload.custom_chars must be a list")
        chars_raw = []
    elif len(chars_raw) > MAX_BUNDLE_ITEMS:
        chars_raw = []
    for idx, c_raw in enumerate(chars_raw):
        try:
            norm = studio_chars.validate_custom_char_pack(c_raw)
        except Exception as exc:
            errors.append(f"custom_chars[{idx}]: {exc}")
            continue
        cid_prof = norm["id"]
        if cid_prof in studio_chars.BUILTIN_CHAR_IDS:
            conflicts.append({"kind": "custom_char", "id": cid_prof, "reason": "builtin"})
        elif cid_prof in existing_chars:
            conflicts.append({"kind": "custom_char", "id": cid_prof, "reason": "existing"})
        if known_chars is not None and norm["base_char_id"] not in known_chars:
            missing_refs.append(
                {
                    "kind": "char",
                    "id": norm["base_char_id"],
                    "owner": f"custom_char:{cid_prof}",
                }
            )
        if known_skills is not None:
            for sk in norm["grafted_skills"]:
                if sk not in known_skills:
                    missing_refs.append(
                        {"kind": "skill", "id": sk, "owner": f"custom_char:{cid_prof}"}
                    )
        illust = norm.get("illust_png") or ""
        if illust and "openbachelors.admin.slots_and_illusts" in sys.modules:
            from . import slots_and_illusts

            if not (slots_and_illusts.CUSTOM_ILLUSTS_DIR / illust).is_file():
                warnings.append(f"Illustration file not found locally: {illust}")

    # 3b. custom_levels (backward-compatible default [] for older bundles)
    levels_raw = payload.get("custom_levels") or []
    if not isinstance(levels_raw, list):
        errors.append("payload.custom_levels must be a list")
        levels_raw = []
    elif len(levels_raw) > MAX_BUNDLE_ITEMS:
        levels_raw = []
    for idx, lv_raw in enumerate(levels_raw):
        try:
            norm = studio_levels.validate_aklevel(lv_raw)
        except Exception as exc:
            errors.append(f"custom_levels[{idx}]: {exc}")
            continue
        lid = norm["id"]
        if lid in studio_levels.BUILTIN_LEVEL_IDS:
            conflicts.append({"kind": "custom_level", "id": lid, "reason": "builtin"})
        elif lid in existing_levels:
            conflicts.append({"kind": "custom_level", "id": lid, "reason": "existing"})
        if known_enemies is not None:
            for sp in norm["spawns"]:
                eid = str(sp.get("enemy_id") or "").strip()
                if eid and eid not in known_enemies:
                    missing_refs.append(
                        {"kind": "enemy", "id": eid, "owner": f"level:{lid}"}
                    )

    # 4. operator_mods
    mods_raw = payload.get("operator_mods")
    if mods_raw is None:
        mods_raw = {}
    if not isinstance(mods_raw, dict):
        errors.append("payload.operator_mods must be an object")
        mods_raw = {}
    elif len(mods_raw) > MAX_BUNDLE_ITEMS:
        mods_raw = {}
    for cid, raw_mod in mods_raw.items():
        if not studio_chars._is_char_id(str(cid)):
            errors.append(f"operator_mods: invalid char_id {cid!r}")
            continue
        try:
            studio_chars._clamp_stats(raw_mod)
        except Exception as exc:
            errors.append(f"operator_mods[{cid}]: {exc}")
            continue
        if str(cid) in existing_mods:
            conflicts.append({"kind": "operator_mod", "id": str(cid), "reason": "existing"})
        if known_chars is not None and str(cid) not in known_chars:
            missing_refs.append(
                {"kind": "char", "id": str(cid), "owner": "operator_mods"}
            )

    # 5. tech_tree_enabled_ids
    tech_raw = payload.get("tech_tree_enabled_ids")
    if tech_raw is not None:
        if not isinstance(tech_raw, list):
            errors.append("payload.tech_tree_enabled_ids must be a list")
        else:
            unknown_tech = [
                str(tid) for tid in tech_raw if str(tid) not in studio_roguelike.TECH_NODE_IDS
            ]
            if unknown_tech:
                errors.append(f"Unknown tech_tree_enabled_ids: {unknown_tech}")

    # 6. runtime_rules
    rules_raw = payload.get("runtime_rules")
    if rules_raw is not None:
        if not isinstance(rules_raw, dict):
            errors.append("payload.runtime_rules must be an object")
        else:
            unknown_rule_keys = [
                k for k in rules_raw.keys() if k not in studio_roguelike.DEFAULT_STUDIO_RULES
            ]
            if unknown_rule_keys:
                warnings.append(f"Ignored unknown runtime_rules keys: {sorted(unknown_rule_keys)}")

    counts = {
        "roguelike_packs": len(packs_raw),
        "story_packs": len(stories_raw),
        "custom_chars": len(chars_raw),
        "custom_levels": len(levels_raw),
        "operator_mods": len(mods_raw),
        "tech_tree_enabled_ids": len(tech_raw) if isinstance(tech_raw, list) else 0,
        "runtime_rules": len(rules_raw) if isinstance(rules_raw, dict) else 0,
    }
    ok = schema_ok and sha256_ok and not errors
    return {
        "ok": ok,
        "schema_ok": schema_ok,
        "sha256_ok": sha256_ok,
        "expected_sha256": computed_sha,
        "counts": counts,
        "errors": errors,
        "conflicts": conflicts,
        "missing_refs": missing_refs,
        "warnings": warnings,
    }


def import_studio_bundle(
    bundle: dict[str, Any],
    mode: str = "merge",
    dry_run: bool = False,
    trigger_reload: bool = True,
) -> dict[str, Any]:
    """Validate and import an akbundle/v1 bundle in merge or overwrite mode."""
    use_mode = str(mode or "merge").strip().lower()
    if use_mode not in ("merge", "overwrite"):
        raise ValueError(f"Invalid import mode: {mode!r} (expected 'merge' or 'overwrite')")

    audit = validate_studio_bundle(bundle)
    if dry_run or not audit["ok"]:
        return {
            "ok": bool(audit["ok"]),
            "dry_run": bool(dry_run),
            "mode": use_mode,
            "audit": audit,
            "imported": {},
            "skipped": {},
            "reload_queued": False,
        }

    payload = bundle["payload"]
    imported: dict[str, list[str]] = {
        "roguelike_packs": [],
        "story_packs": [],
        "custom_chars": [],
        "custom_levels": [],
        "operator_mods": [],
    }
    skipped: dict[str, list[str]] = {
        "roguelike_packs": [],
        "story_packs": [],
        "custom_chars": [],
        "custom_levels": [],
        "operator_mods": [],
    }

    txn = _FileRollbackTxn()
    tech_imported = False
    rules_imported = False
    try:
        # 1. roguelike_packs
        existing_packs = _existing_user_pack_ids()
        for p_raw in payload.get("roguelike_packs") or []:
            norm = studio_roguelike._normalize_pack(p_raw, builtin=False)
            pid = norm["id"]
            if pid in studio_roguelike.BUILTIN_PACK_IDS:
                skipped["roguelike_packs"].append(pid)
                continue
            if pid in existing_packs and use_mode == "merge":
                skipped["roguelike_packs"].append(pid)
                continue
            txn.track(studio_roguelike._pack_file(pid))
            studio_roguelike.save_pack(norm)
            existing_packs.add(pid)
            imported["roguelike_packs"].append(pid)

        # 2. story_packs
        existing_stories = _existing_user_story_ids()
        for s_raw in payload.get("story_packs") or []:
            norm = studio_stories.validate_story_pack(s_raw)
            sid = norm["id"]
            if sid in studio_stories.BUILTIN_STORY_IDS:
                skipped["story_packs"].append(sid)
                continue
            if sid in existing_stories and use_mode == "merge":
                skipped["story_packs"].append(sid)
                continue
            txn.track(studio_stories._story_file(sid))
            studio_stories.save_story(norm)
            existing_stories.add(sid)
            imported["story_packs"].append(sid)

        # 3. custom_chars
        existing_chars = _existing_user_char_ids()
        for c_raw in payload.get("custom_chars") or []:
            norm = studio_chars.validate_custom_char_pack(c_raw)
            cid_prof = norm["id"]
            if cid_prof in studio_chars.BUILTIN_CHAR_IDS:
                skipped["custom_chars"].append(cid_prof)
                continue
            if cid_prof in existing_chars and use_mode == "merge":
                skipped["custom_chars"].append(cid_prof)
                continue
            # Persist validated profile directly (save_custom_char validates refs when tables loaded)
            norm["builtin"] = False
            norm["updated_at"] = int(time.time())
            char_path = studio_chars._char_file(cid_prof)
            txn.track(char_path)
            _atomic_write_json(char_path, norm)
            existing_chars.add(cid_prof)
            imported["custom_chars"].append(cid_prof)

        # 3b. custom_levels
        existing_levels = _existing_user_level_ids()
        for lv_raw in payload.get("custom_levels") or []:
            norm = studio_levels.validate_aklevel(lv_raw)
            lid = norm["id"]
            if lid in studio_levels.BUILTIN_LEVEL_IDS:
                skipped["custom_levels"].append(lid)
                continue
            if lid in existing_levels and use_mode == "merge":
                skipped["custom_levels"].append(lid)
                continue
            txn.track(studio_levels._level_file(lid))
            studio_levels.save_level(norm)
            existing_levels.add(lid)
            imported["custom_levels"].append(lid)

        # 4. operator_mods (skip when omitted from payload)
        if "operator_mods" in payload and isinstance(payload["operator_mods"], dict):
            mods_raw = payload["operator_mods"]
            if mods_raw:
                store = _load_mods_store()
                cur_mods = dict(store.get("mods") or {})
                changed = False
                for cid, raw_mod in mods_raw.items():
                    cid_s = str(cid)
                    if cid_s in cur_mods and use_mode == "merge":
                        skipped["operator_mods"].append(cid_s)
                        continue
                    cur_mods[cid_s] = studio_chars._clamp_stats(raw_mod)
                    imported["operator_mods"].append(cid_s)
                    changed = True
                if changed:
                    txn.track(_mods_store_path())
                    store["mods"] = cur_mods
                    store["revision"] = int(store.get("revision") or 0) + 1
                    _save_mods_store(store)

        # 5. tech_tree_enabled_ids (skip when omitted from payload)
        if "tech_tree_enabled_ids" in payload and isinstance(
            payload["tech_tree_enabled_ids"], list
        ):
            tech_raw = payload["tech_tree_enabled_ids"]
            incoming_ids = {
                str(tid) for tid in tech_raw if str(tid) in studio_roguelike.TECH_NODE_IDS
            }
            txn.track(studio_roguelike.TECH_TREE_PATH)
            if use_mode == "overwrite":
                studio_roguelike.update_tech_tree(enabled_ids=sorted(incoming_ids))
            else:
                existing_ids = studio_roguelike._load_enabled_tech_ids()
                studio_roguelike.update_tech_tree(
                    enabled_ids=sorted(existing_ids | incoming_ids)
                )
            tech_imported = True

        # 6. runtime_rules (skip when omitted from payload)
        if "runtime_rules" in payload and isinstance(payload["runtime_rules"], dict):
            rules_raw = payload["runtime_rules"]
            if rules_raw:
                patch = {
                    k: v
                    for k, v in rules_raw.items()
                    if k in studio_roguelike.DEFAULT_STUDIO_RULES
                }
                if patch:
                    txn.track(studio_roguelike.STUDIO_RULES_PATH)
                    if use_mode == "overwrite":
                        full = dict(studio_roguelike.DEFAULT_STUDIO_RULES)
                        full.update(patch)
                        studio_roguelike.update_studio_rules(full)
                    else:
                        studio_roguelike.update_studio_rules(patch)
                    rules_imported = True
    except Exception:
        txn.rollback()
        raise

    reload_queued = False
    if trigger_reload:
        try:
            trainer_state_store.update_state({"command": "reload_illusts"})
            reload_queued = True
        except Exception:
            pass

    return {
        "ok": True,
        "dry_run": False,
        "mode": use_mode,
        "audit": audit,
        "imported": {
            **imported,
            "tech_tree_updated": tech_imported,
            "runtime_rules_updated": rules_imported,
        },
        "skipped": skipped,
        "reload_queued": reload_queued,
    }


def get_studio_runtime_payload() -> dict[str, Any]:
    """Build the locked /api/admin/studio/runtime payload for native DLL consumption."""
    story_state = studio_stories.get_story_state()
    return {
        "ok": True,
        "revision": int(story_state.get("revision") or 0),
        "active_story_id": str(story_state.get("active_story_id") or ""),
        "scene_overrides": deepcopy(story_state.get("runtime_scene_overrides") or {}),
        "choice_overrides": deepcopy(story_state.get("runtime_choice_overrides") or {}),
        "char_names": studio_chars.get_custom_char_name_map(),
    }


def get_studio_summary() -> dict[str, Any]:
    """Aggregate Studio S1–S4 counts, active flags, and revisions."""
    packs = studio_roguelike.list_packs()["packs"]
    stories = studio_stories.list_stories()["stories"]
    story_state = studio_stories.get_story_state()
    chars = studio_chars.list_custom_chars()["chars"]
    levels = studio_levels.list_levels()["levels"]
    level_bindings = studio_levels.list_level_bindings()["bindings"]
    reports = list_battle_reports(limit=1)
    tech = studio_roguelike.get_tech_tree()
    rules = studio_roguelike.get_studio_rules()
    mods_store = _load_mods_store()

    return {
        "ok": True,
        "packs_count": len(packs),
        "stories_count": len(stories),
        "active_story_id": str(story_state.get("active_story_id") or ""),
        "chars_count": len(chars),
        "levels_count": len(levels),
        "level_bindings_count": len(level_bindings),
        "reports_count": int(reports.get("total") or 0),
        "tech_enabled": int(tech.get("enabled_count") or 0),
        "tech_total": int(tech.get("total") or 20),
        "rules": rules,
        "mods_count": len(mods_store.get("mods") or {}),
        "mods_revision": int(mods_store.get("revision") or 0),
        "runtime_revision": int(story_state.get("revision") or 0),
    }
