"""Studio S3: Custom roguelike story event packs (.akstory.json) and lifecycle hooks."""

from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path
import random
import re
import threading
import time
from typing import Any

from ..const.filepath import ROGUELIKE_TOPIC_TABLE
from ..const.json_const import null
from ..util.const_json_loader import const_json_loader
from .snapshots import (
    _atomic_write_json,
    _compute_run_seed_pos_stage,
    infer_player_id,
    is_rlv2_active,
    replace_overlay_dict,
)
from .studio_roguelike import (
    _copy_mapping,
    _get_theme_relic_pool,
    _grant_relics_to_player_data,
    _mget,
    _safe_theme_id,
)

STUDIO_STORIES_DIR = Path("save/studio/story_packs")
STORY_STATE_PATH = Path("save/studio/story_state.json")

_TRANSIENT_STORY_LOCK = threading.Lock()
_TRANSIENT_STORY_OVERRIDES: dict[str, dict[str, Any]] = {}
_TRANSIENT_STORY_REVISION: int = 0


def _story_scope_key(player_data: Any) -> tuple[str, str, str]:
    pid = infer_player_id(player_data)
    run_id = ""
    try:
        cur = _mget(_mget(player_data, "rlv2"), "current")
        cur_plain = _copy_mapping(cur)
        if cur_plain:
            run_id = _compute_run_seed_pos_stage(cur_plain)[0]
    except Exception:
        run_id = ""
    return (f"{pid}:{run_id}", pid, run_id)


def _set_transient_story_overrides(
    player_data: Any,
    scene_ov: dict[str, dict[str, str]],
    choice_ov: dict[str, dict[str, str]],
    story_id: str,
    *,
    node_bound: bool = False,
) -> None:
    global _TRANSIENT_STORY_REVISION
    scope_key, pid, run_id = _story_scope_key(player_data)
    with _TRANSIENT_STORY_LOCK:
        _TRANSIENT_STORY_OVERRIDES[scope_key] = {
            "player_id": pid,
            "run_id": run_id,
            "story_id": story_id,
            "node_bound": bool(node_bound),
            "scene_overrides": deepcopy(scene_ov),
            "choice_overrides": deepcopy(choice_ov),
        }
        _TRANSIENT_STORY_REVISION += 1


def clear_transient_story_overrides(player_data: Any = None, *, player_id: str | None = None) -> bool:
    """Clear per-player/run transient story overrides when leaving a node or terminating a run."""
    global _TRANSIENT_STORY_REVISION
    removed = False
    with _TRANSIENT_STORY_LOCK:
        if player_data is not None:
            scope_key, pid, run_id = _story_scope_key(player_data)
            if scope_key in _TRANSIENT_STORY_OVERRIDES:
                _TRANSIENT_STORY_OVERRIDES.pop(scope_key, None)
                removed = True
            if not run_id:
                for k in list(_TRANSIENT_STORY_OVERRIDES.keys()):
                    if _TRANSIENT_STORY_OVERRIDES[k].get("player_id") == pid:
                        _TRANSIENT_STORY_OVERRIDES.pop(k, None)
                        removed = True
        elif player_id:
            for k in list(_TRANSIENT_STORY_OVERRIDES.keys()):
                if _TRANSIENT_STORY_OVERRIDES[k].get("player_id") == str(player_id):
                    _TRANSIENT_STORY_OVERRIDES.pop(k, None)
                    removed = True
        if removed:
            _TRANSIENT_STORY_REVISION += 1
    return removed


def get_effective_story_runtime(
    player_id: str | None = None,
    run_id: str | None = None,
) -> dict[str, Any]:
    """Return persistent global story overrides overlaid with matching transient run overrides."""
    state = get_story_state()
    scene_ov = deepcopy(state.get("runtime_scene_overrides") or {})
    choice_ov = deepcopy(state.get("runtime_choice_overrides") or {})
    with _TRANSIENT_STORY_LOCK:
        extra_rev = _TRANSIENT_STORY_REVISION
        for entry in _TRANSIENT_STORY_OVERRIDES.values():
            if player_id and entry.get("player_id") != str(player_id):
                continue
            if run_id and entry.get("run_id") != str(run_id):
                continue
            scene_ov.update(deepcopy(entry.get("scene_overrides") or {}))
            choice_ov.update(deepcopy(entry.get("choice_overrides") or {}))
    return {
        "active_story_id": str(state.get("active_story_id") or ""),
        "revision": int(state.get("revision") or 0) + extra_rev,
        "runtime_scene_overrides": scene_ov,
        "runtime_choice_overrides": choice_ov,
    }

_SLUG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")
_TEMPLATE_TOKEN_RE = re.compile(r"\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}")

TEMPLATE_KEYS: frozenset[str] = frozenset(
    {"captain", "gold", "hope", "hp", "shield", "zone", "theme"}
)

VALID_EFFECT_TYPES: frozenset[str] = frozenset(
    {
        "add_gold",
        "add_hope",
        "add_hp",
        "add_shield",
        "grant_relic",
        "grant_random_relic",
        "grant_special_op",
        "set_flag",
    }
)

BUILTIN_STORY_IDS: tuple[str, ...] = (
    "rhodes_night_archive",
    "babel_black_market",
)

DEFAULT_TEMPLATE_CTX: dict[str, Any] = {
    "captain": "博士",
    "gold": 12,
    "hope": 4,
    "hp": 10,
    "shield": 0,
    "zone": "1000",
    "theme": "rogue_5",
}


def _validate_slug(raw_id: Any, label: str = "id") -> str:
    val = str(raw_id or "").strip()
    if not val or ".." in val or not _SLUG_RE.fullmatch(val):
        raise ValueError(f"Invalid {label}: {raw_id!r}")
    return val


def render_story_template(text: str, ctx: dict[str, Any]) -> str:
    """Substitute supported {{token}} placeholders, leaving unknown tokens intact."""
    raw = str(text or "")
    if "{{" not in raw or not isinstance(ctx, dict):
        return raw

    def _replace(match: re.Match[str]) -> str:
        key = match.group(1)
        if key in TEMPLATE_KEYS and key in ctx and ctx[key] is not None:
            return str(ctx[key])
        return match.group(0)

    return _TEMPLATE_TOKEN_RE.sub(_replace, raw)


def _normalize_effect(raw_eff: Any, scene_id: str, choice_id: str) -> dict[str, Any]:
    if not isinstance(raw_eff, dict):
        raise ValueError(f"Effect in {scene_id}/{choice_id} must be an object")
    eff_type = str(raw_eff.get("type") or "").strip()
    if eff_type not in VALID_EFFECT_TYPES:
        raise ValueError(
            f"Unsupported effect type {eff_type!r} in {scene_id}/{choice_id}"
        )

    if eff_type in ("add_gold", "add_hope", "add_hp", "add_shield"):
        if "value" in raw_eff:
            raw_val = raw_eff["value"]
        elif "count" in raw_eff:
            raw_val = raw_eff["count"]
        else:
            raw_val = 0
        if raw_val is None or isinstance(raw_val, bool):
            raise ValueError(f"Invalid numeric effect value in {scene_id}/{choice_id}")
        if isinstance(raw_val, float) and not raw_val.is_integer():
            raise ValueError(f"Invalid numeric effect value in {scene_id}/{choice_id}")
        try:
            int_val = int(raw_val)
        except (TypeError, ValueError) as exc:
            raise ValueError(f"Invalid numeric effect value in {scene_id}/{choice_id}") from exc
        return {"type": eff_type, "value": int_val}

    if eff_type == "grant_relic":
        relic_id = str(
            raw_eff.get("relic_id")
            or raw_eff.get("id")
            or raw_eff.get("value")
            or ""
        ).strip()
        if not relic_id:
            raise ValueError(f"grant_relic requires relic_id in {scene_id}/{choice_id}")
        return {"type": "grant_relic", "relic_id": relic_id}

    if eff_type == "grant_random_relic":
        if "count" in raw_eff:
            raw_cnt = raw_eff["count"]
        elif "value" in raw_eff:
            raw_cnt = raw_eff["value"]
        else:
            raw_cnt = 1
        if raw_cnt is None or isinstance(raw_cnt, bool):
            raise ValueError(f"Invalid grant_random_relic count in {scene_id}/{choice_id}")
        if isinstance(raw_cnt, float) and not raw_cnt.is_integer():
            raise ValueError(f"Invalid grant_random_relic count in {scene_id}/{choice_id}")
        try:
            int_cnt = int(raw_cnt)
        except (TypeError, ValueError) as exc:
            raise ValueError(f"Invalid grant_random_relic count in {scene_id}/{choice_id}") from exc
        count = max(1, min(10, int_cnt))
        return {"type": "grant_random_relic", "count": count}

    if eff_type == "grant_special_op":
        char_id = str(
            raw_eff.get("char_id")
            or raw_eff.get("id")
            or raw_eff.get("value")
            or ""
        ).strip()
        if not char_id or not char_id.startswith("char_"):
            raise ValueError(
                f"grant_special_op requires valid char_id in {scene_id}/{choice_id}"
            )
        return {"type": "grant_special_op", "char_id": char_id}

    # set_flag
    flag = str(raw_eff.get("flag") or raw_eff.get("key") or "").strip()
    if not flag:
        # Convenience form: {"type": "set_flag", "value": "opened_vault"}
        val_str = str(raw_eff.get("value") or "").strip()
        if not val_str:
            raise ValueError(f"set_flag requires flag name in {scene_id}/{choice_id}")
        return {"type": "set_flag", "flag": val_str, "value": True}
    flag_val = raw_eff.get("value", True)
    return {"type": "set_flag", "flag": flag, "value": flag_val}


def _normalize_cond(raw_cond: Any, scene_id: str, choice_id: str) -> dict[str, Any]:
    if not raw_cond:
        return {}
    if not isinstance(raw_cond, dict):
        raise ValueError(f"Condition in {scene_id}/{choice_id} must be an object")
    out: dict[str, Any] = {}
    for key in ("min_gold", "min_hope", "min_hp"):
        if key in raw_cond and raw_cond[key] is not None:
            val = raw_cond[key]
            if isinstance(val, bool) or (isinstance(val, float) and not val.is_integer()):
                raise ValueError(f"Invalid {key} in {scene_id}/{choice_id}")
            try:
                out[key] = max(0, int(val))
            except (TypeError, ValueError) as exc:
                raise ValueError(f"Invalid {key} in {scene_id}/{choice_id}") from exc
    if "require_flag" in raw_cond and raw_cond["require_flag"]:
        flag = str(raw_cond["require_flag"]).strip()
        if flag:
            out["require_flag"] = flag
    return out


def validate_story_pack(data: dict[str, Any]) -> dict[str, Any]:
    """Validate and normalize an akstory/v1 story pack dictionary."""
    if not isinstance(data, dict):
        raise ValueError("Story pack payload must be a JSON object")
    if str(data.get("schema") or "").strip() != "akstory/v1":
        raise ValueError("Story pack schema must be 'akstory/v1'")

    story_id = _validate_slug(data.get("id"), "story id")
    name = str(data.get("name") or "").strip()
    if not name:
        raise ValueError("Story name is required")
    theme = str(data.get("theme") or "rogue_5").strip() or "rogue_5"
    description = str(data.get("description") or "").strip()
    carrier_scene_id = str(data.get("carrier_scene_id") or "").strip()

    scenes_raw = data.get("scenes")
    if not isinstance(scenes_raw, list) or not scenes_raw:
        raise ValueError("Story pack must contain at least one scene")

    norm_scenes: list[dict[str, Any]] = []
    seen_scene_ids: set[str] = set()
    for s_raw in scenes_raw:
        if not isinstance(s_raw, dict):
            raise ValueError("Each scene must be a JSON object")
        scene_id = _validate_slug(s_raw.get("scene_id"), "scene_id")
        if scene_id in seen_scene_ids:
            raise ValueError(f"Duplicate scene_id: {scene_id}")
        seen_scene_ids.add(scene_id)

        title = str(s_raw.get("title") or scene_id).strip()
        body = str(s_raw.get("body") or "").strip()
        s_carrier = str(s_raw.get("carrier_scene_id") or "").strip()

        choices_raw = s_raw.get("choices")
        if not isinstance(choices_raw, list) or not choices_raw:
            raise ValueError(f"Scene {scene_id!r} must contain at least one choice")

        norm_choices: list[dict[str, Any]] = []
        seen_choice_ids: set[str] = set()
        for c_raw in choices_raw:
            if not isinstance(c_raw, dict):
                raise ValueError(f"Choice in scene {scene_id!r} must be a JSON object")
            choice_id = _validate_slug(c_raw.get("choice_id"), "choice_id")
            if choice_id in seen_choice_ids:
                raise ValueError(f"Duplicate choice_id {choice_id!r} in scene {scene_id!r}")
            seen_choice_ids.add(choice_id)

            label = str(c_raw.get("label") or c_raw.get("title") or "").strip()
            if not label:
                raise ValueError(f"Choice {choice_id!r} in scene {scene_id!r} requires a label")
            desc = str(c_raw.get("desc") or c_raw.get("description") or "").strip()
            hint = str(c_raw.get("hint") or "").strip()
            next_sid = str(c_raw.get("next_scene_id") or "").strip() or None
            cond = _normalize_cond(c_raw.get("cond"), scene_id, choice_id)

            effects_raw = c_raw.get("effects") or []
            if not isinstance(effects_raw, list):
                raise ValueError(f"effects in {scene_id}/{choice_id} must be a list")
            norm_effects = [
                _normalize_effect(e, scene_id, choice_id) for e in effects_raw
            ]

            choice_entry: dict[str, Any] = {
                "choice_id": choice_id,
                "label": label,
                "desc": desc,
                "hint": hint,
                "next_scene_id": next_sid,
                "cond": cond,
                "effects": norm_effects,
            }
            norm_choices.append(choice_entry)

        scene_entry: dict[str, Any] = {
            "scene_id": scene_id,
            "title": title,
            "body": body,
            "choices": norm_choices,
        }
        if s_carrier:
            scene_entry["carrier_scene_id"] = s_carrier
        norm_scenes.append(scene_entry)

    # Validate scene cross-references
    entry_scene_id = str(data.get("entry_scene_id") or "").strip()
    if not entry_scene_id:
        entry_scene_id = norm_scenes[0]["scene_id"]
    elif entry_scene_id not in seen_scene_ids:
        raise ValueError(f"entry_scene_id {entry_scene_id!r} not found in scenes")

    for scene in norm_scenes:
        for ch in scene["choices"]:
            nxt = ch.get("next_scene_id")
            if nxt and nxt not in seen_scene_ids:
                raise ValueError(
                    f"Choice {ch['choice_id']!r} references missing next_scene_id {nxt!r}"
                )

    result: dict[str, Any] = {
        "schema": "akstory/v1",
        "id": story_id,
        "name": name,
        "description": description,
        "theme": theme,
        "entry_scene_id": entry_scene_id,
        "builtin": bool(data.get("builtin", False)),
        "scenes": norm_scenes,
        "updated_at": int(data.get("updated_at") or int(time.time())),
    }
    if carrier_scene_id:
        result["carrier_scene_id"] = carrier_scene_id
    return result


# ---------------------------------------------------------------------------
# Built-in Starter Stories
# ---------------------------------------------------------------------------


_BUILTIN_STORIES_CACHE: dict[str, dict[str, Any]] | None = None


def _build_builtin_stories() -> dict[str, dict[str, Any]]:
    global _BUILTIN_STORIES_CACHE
    if _BUILTIN_STORIES_CACHE is not None:
        return _BUILTIN_STORIES_CACHE

    raw_builtins: list[dict[str, Any]] = [
        {
            "schema": "akstory/v1",
            "id": "rhodes_night_archive",
            "name": "罗德岛午夜档案室",
            "description": "包含条件检定、旗标联动与藏品奖励的两段式午夜密室事件。",
            "theme": "rogue_5",
            "entry_scene_id": "scene_entry",
            "builtin": True,
            "scenes": [
                {
                    "scene_id": "scene_entry",
                    "title": "罗德岛午夜档案室",
                    "body": (
                        "{{captain}}，第 {{zone}} 层的阅读灯仍然亮着。"
                        "你手头有 {{gold}} 源石锭与 {{hope}} 点希望，"
                        "面前的加密档案柜等待你的决定。"
                    ),
                    "choices": [
                        {
                            "choice_id": "c_unlock_vault",
                            "label": "投入 10 源石锭解锁密室",
                            "desc": "需要至少 10 源石锭，解锁后续密室分支。",
                            "cond": {"min_gold": 10},
                            "effects": [
                                {"type": "add_gold", "value": -10},
                                {"type": "set_flag", "flag": "opened_vault", "value": True},
                            ],
                            "next_scene_id": "scene_vault",
                        },
                        {
                            "choice_id": "c_read_notes",
                            "label": "快速抄录值班笔记",
                            "desc": "无消耗获得希望与护盾。",
                            "cond": {},
                            "effects": [
                                {"type": "add_hope", "value": 2},
                                {"type": "add_shield", "value": 2},
                            ],
                            "next_scene_id": None,
                        },
                    ],
                },
                {
                    "scene_id": "scene_vault",
                    "title": "密室遗藏",
                    "body": (
                        "门锁弹开，旧时代的封存箱出现在{{captain}}面前。"
                        "当前处于 {{zone}} 层（希望 {{hope}}）。"
                    ),
                    "choices": [
                        {
                            "choice_id": "c_take_relic",
                            "label": "开启封存箱取得随机藏品",
                            "desc": "需要 opened_vault 旗标。",
                            "cond": {"require_flag": "opened_vault"},
                            "effects": [
                                {"type": "grant_random_relic", "count": 1},
                                {"type": "add_hope", "value": 2},
                            ],
                            "next_scene_id": None,
                        },
                        {
                            "choice_id": "c_fortify",
                            "label": "加固防线并撤离",
                            "desc": "获得 4 点护盾。",
                            "cond": {},
                            "effects": [{"type": "add_shield", "value": 4}],
                            "next_scene_id": None,
                        },
                    ],
                },
            ],
        },
        {
            "schema": "akstory/v1",
            "id": "babel_black_market",
            "name": "巴别塔地下黑市",
            "description": "高风险生命/源石锭交易，并可签收特殊干员“暴躁铁皮”或 Touch。",
            "theme": "rogue_5",
            "entry_scene_id": "scene_market",
            "builtin": True,
            "scenes": [
                {
                    "scene_id": "scene_market",
                    "title": "巴别塔地下黑市",
                    "body": (
                        "霓虹熄灭后的通道里，中间人抬眼看向{{captain}}"
                        "（生命 {{hp}} / 源石锭 {{gold}} / 区域 {{zone}}）。"
                    ),
                    "choices": [
                        {
                            "choice_id": "c_blood_pact",
                            "label": "付出 1 点生命换取贵宾通行证与 20 源石锭",
                            "desc": "高风险交易，开启黑市里间。",
                            "cond": {"min_hp": 2},
                            "effects": [
                                {"type": "add_hp", "value": -1},
                                {"type": "add_gold", "value": 20},
                                {"type": "set_flag", "flag": "black_market_vip", "value": True},
                            ],
                            "next_scene_id": "scene_vip",
                        },
                        {
                            "choice_id": "c_leave_market",
                            "label": "拿走匿名封口费离开",
                            "desc": "安全获得 8 源石锭。",
                            "cond": {},
                            "effects": [{"type": "add_gold", "value": 8}],
                            "next_scene_id": None,
                        },
                    ],
                },
                {
                    "scene_id": "scene_vip",
                    "title": "黑市里间",
                    "body": (
                        "两份未登记的绝密支援契约摆在桌上，请{{captain}}择一签收（{{zone}} 层）。"
                    ),
                    "choices": [
                        {
                            "choice_id": "c_hire_acrbot",
                            "label": "签收“暴躁铁皮”支援",
                            "desc": "将 char_618_acrbot 加入当前肉鸽队伍。",
                            "cond": {"require_flag": "black_market_vip"},
                            "effects": [
                                {"type": "grant_special_op", "char_id": "char_618_acrbot"}
                            ],
                            "next_scene_id": None,
                        },
                        {
                            "choice_id": "c_hire_touch",
                            "label": "签收 Touch 医疗支援",
                            "desc": "将 char_613_acmedc 加入当前肉鸽队伍。",
                            "cond": {"require_flag": "black_market_vip"},
                            "effects": [
                                {"type": "grant_special_op", "char_id": "char_613_acmedc"}
                            ],
                            "next_scene_id": None,
                        },
                    ],
                },
            ],
        },
    ]

    _BUILTIN_STORIES_CACHE = {
        s["id"]: validate_story_pack(s) for s in raw_builtins
    }
    return _BUILTIN_STORIES_CACHE


# ---------------------------------------------------------------------------
# Carrier Scene Auto-Binding
# ---------------------------------------------------------------------------


def _matching_choices_for_scene(
    scene_id: str,
    choices_map: dict[str, Any],
) -> list[str]:
    if not scene_id.startswith("scene_"):
        return []
    scene_prefix = scene_id[len("scene_") :]
    if scene_prefix.endswith("_enter"):
        scene_prefix = scene_prefix[: -len("_enter")]
    choice_prefix = f"choice_{scene_prefix}"

    matched: list[str] = []
    for cid, cobj in sorted(choices_map.items()):
        if not str(cid).startswith(choice_prefix):
            continue
        if isinstance(cobj, dict) and cobj.get("nextSceneId") == scene_id:
            continue
        matched.append(str(cid))
    return matched


def _bind_carrier(
    theme: str,
    choice_count: int,
    explicit_carrier_scene_id: str = "",
    scene_index: int = 0,
) -> tuple[str, list[str]]:
    needed = max(1, int(choice_count or 1))
    explicit = str(explicit_carrier_scene_id or "").strip()

    try:
        if ROGUELIKE_TOPIC_TABLE in const_json_loader:
            details = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"]
            resolved_theme = theme if theme in details else ("rogue_5" if "rogue_5" in details else "")
            if resolved_theme:
                t_obj = details[resolved_theme]
                cs = _copy_mapping(_mget(t_obj, "choiceScenes"))
                ch = _copy_mapping(_mget(t_obj, "choices"))

                if explicit and explicit in cs:
                    cids = _matching_choices_for_scene(explicit, ch)
                    if len(cids) < needed:
                        extras = [
                            str(cid)
                            for cid in sorted(ch.keys())
                            if str(cid) not in cids and str(cid) != "choice_leave"
                        ]
                        cids.extend(extras[: max(0, needed - len(cids))])
                    if len(cids) >= needed:
                        return explicit, cids[:needed]

                candidates: list[tuple[str, list[str]]] = []
                for sid in sorted(cs.keys()):
                    sid_low = str(sid).lower()
                    if not (sid.startswith("scene_") and sid.endswith("_enter")):
                        continue
                    if "final" in sid_low or "fin" in sid_low:
                        continue
                    cids = _matching_choices_for_scene(str(sid), ch)
                    if len(cids) >= needed:
                        candidates.append((str(sid), cids[:needed]))
                if candidates:
                    return candidates[scene_index % len(candidates)]
    except Exception:
        pass

    mock_scene = explicit or f"scene_ro5_mock_{scene_index}_enter"
    mock_choices = [f"choice_ro5_mock_{scene_index}_{j}" for j in range(needed)]
    return mock_scene, mock_choices


# ---------------------------------------------------------------------------
# Persistence & CRUD
# ---------------------------------------------------------------------------


def _story_file(story_id: str) -> Path:
    safe_id = _validate_slug(story_id, "story id")
    return STUDIO_STORIES_DIR / f"{safe_id}.akstory.json"


def _default_story_state() -> dict[str, Any]:
    return {
        "revision": 0,
        "active_story_id": "",
        "runtime_scene_overrides": {},
        "runtime_choice_overrides": {},
    }


def get_story_state() -> dict[str, Any]:
    """Read current persisted story activation state and runtime overrides."""
    state = _default_story_state()
    if not STORY_STATE_PATH.is_file():
        return state
    try:
        with open(STORY_STATE_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, dict):
            state["revision"] = max(0, int(data.get("revision") or 0))
            state["active_story_id"] = str(data.get("active_story_id") or "").strip()
            s_ov = data.get("runtime_scene_overrides")
            c_ov = data.get("runtime_choice_overrides")
            state["runtime_scene_overrides"] = dict(s_ov) if isinstance(s_ov, dict) else {}
            state["runtime_choice_overrides"] = dict(c_ov) if isinstance(c_ov, dict) else {}
    except Exception:
        pass
    return state


def _save_story_state(state: dict[str, Any]) -> dict[str, Any]:
    out = {
        "revision": max(0, int(state.get("revision") or 0)),
        "active_story_id": str(state.get("active_story_id") or "").strip(),
        "runtime_scene_overrides": dict(state.get("runtime_scene_overrides") or {}),
        "runtime_choice_overrides": dict(state.get("runtime_choice_overrides") or {}),
    }
    _atomic_write_json(STORY_STATE_PATH, out)
    return out


def list_stories() -> dict[str, Any]:
    """List built-in starter stories followed by saved user story packs."""
    builtins = [deepcopy(s) for s in _build_builtin_stories().values()]
    customs: list[dict[str, Any]] = []
    if STUDIO_STORIES_DIR.is_dir():
        for fp in sorted(STUDIO_STORIES_DIR.glob("*.akstory.json")):
            try:
                with open(fp, "r", encoding="utf-8") as f:
                    data = json.load(f)
                if isinstance(data, dict) and data.get("id") not in BUILTIN_STORY_IDS:
                    data["builtin"] = False
                    customs.append(data)
            except Exception:
                continue
    state = get_story_state()
    return {
        "ok": True,
        "active_story_id": state["active_story_id"],
        "revision": state["revision"],
        "stories": builtins + customs,
    }


def get_story(story_id: str) -> dict[str, Any]:
    """Fetch a single built-in or custom story pack by ID."""
    safe_id = _validate_slug(story_id, "story id")
    builtins = _build_builtin_stories()
    if safe_id in builtins:
        return deepcopy(builtins[safe_id])
    fp = _story_file(safe_id)
    if not fp.is_file():
        raise KeyError(f"Story not found: {safe_id}")
    with open(fp, "r", encoding="utf-8") as f:
        data = json.load(f)
    data["builtin"] = False
    return data


def save_story(story_data: dict[str, Any]) -> dict[str, Any]:
    """Validate and save a custom story pack (rejecting built-in overwrites)."""
    if not isinstance(story_data, dict):
        raise ValueError("Story pack payload must be a JSON object")
    raw_id = str(story_data.get("id") or "").strip()
    if raw_id:
        safe_check = _validate_slug(raw_id, "story id")
        if safe_check in BUILTIN_STORY_IDS:
            raise ValueError(f"Cannot overwrite built-in story: {safe_check}")

    payload = dict(story_data)
    payload.setdefault("schema", "akstory/v1")
    normalized = validate_story_pack(payload)
    if normalized["id"] in BUILTIN_STORY_IDS:
        raise ValueError(f"Cannot overwrite built-in story: {normalized['id']}")
    normalized["builtin"] = False
    normalized["updated_at"] = int(time.time())
    _atomic_write_json(_story_file(normalized["id"]), normalized)
    return normalized


def delete_story(story_id: str) -> dict[str, Any]:
    """Delete a custom story pack (rejecting built-in deletion)."""
    safe_id = _validate_slug(story_id, "story id")
    if safe_id in BUILTIN_STORY_IDS:
        raise ValueError(f"Cannot delete built-in story: {safe_id}")
    fp = _story_file(safe_id)
    if not fp.is_file():
        raise KeyError(f"Story not found: {safe_id}")
    fp.unlink(missing_ok=True)

    state = get_story_state()
    if state["active_story_id"] == safe_id:
        state["active_story_id"] = ""
        state["runtime_scene_overrides"] = {}
        state["runtime_choice_overrides"] = {}
        state["revision"] += 1
        _save_story_state(state)

    return {"ok": True, "deleted": safe_id}


def _build_template_ctx(player_data: Any = None, theme: str = "rogue_5") -> dict[str, Any]:
    ctx = dict(DEFAULT_TEMPLATE_CTX)
    ctx["theme"] = str(theme or "rogue_5")
    if player_data is None:
        return ctx

    try:
        status = _mget(player_data, "status")
        nick = _mget(status, "nickName")
        if nick:
            ctx["captain"] = str(nick)
    except Exception:
        pass

    try:
        cur = _mget(_mget(player_data, "rlv2"), "current")
        player = _mget(cur, "player")
        prop = _mget(player, "property")
        hp = _mget(prop, "hp")
        pop = _mget(prop, "population")
        cursor = _mget(player, "cursor")
        if prop is not None:
            ctx["gold"] = int(_mget(prop, "gold", 0) or 0)
            ctx["shield"] = int(_mget(prop, "shield", 0) or 0)
        if hp is not None:
            ctx["hp"] = int(_mget(hp, "current", 0) or 0)
        if pop is not None:
            ctx["hope"] = max(
                0,
                int(_mget(pop, "max", 0) or 0) - int(_mget(pop, "cost", 0) or 0),
            )
        if cursor is not None and _mget(cursor, "zone") is not None:
            ctx["zone"] = str(_mget(cursor, "zone"))
        ctx["theme"] = _safe_theme_id(player_data, theme or None)
    except Exception:
        pass
    return ctx


def _eval_choice_cond(cond: dict[str, Any], ctx: dict[str, Any], flags: dict[str, Any]) -> int:
    if not isinstance(cond, dict):
        return 1
    if "min_gold" in cond and int(ctx.get("gold", 0) or 0) < int(cond["min_gold"]):
        return 0
    if "min_hope" in cond and int(ctx.get("hope", 0) or 0) < int(cond["min_hope"]):
        return 0
    if "min_hp" in cond and int(ctx.get("hp", 0) or 0) < int(cond["min_hp"]):
        return 0
    req_flag = str(cond.get("require_flag") or "").strip()
    if req_flag and not bool(flags.get(req_flag)):
        return 0
    return 1


def _render_story_overrides(
    story: dict[str, Any],
    ctx: dict[str, Any],
    flags: dict[str, Any] | None = None,
) -> tuple[dict[str, dict[str, str]], dict[str, dict[str, str]], list[dict[str, Any]]]:
    use_flags = flags or {}
    scene_overrides: dict[str, dict[str, str]] = {}
    choice_overrides: dict[str, dict[str, str]] = {}
    rendered_scenes: list[dict[str, Any]] = []

    pack_carrier = str(story.get("carrier_scene_id") or "").strip()
    for idx, scene in enumerate(story.get("scenes") or []):
        explicit = str(scene.get("carrier_scene_id") or "").strip() or (
            pack_carrier if idx == 0 else ""
        )
        carrier_sid, carrier_cids = _bind_carrier(
            story.get("theme", "rogue_5"),
            len(scene.get("choices") or []),
            explicit_carrier_scene_id=explicit,
            scene_index=idx,
        )
        r_title = render_story_template(scene.get("title", ""), ctx)
        r_body = render_story_template(scene.get("body", ""), ctx)
        scene_overrides[carrier_sid] = {"title": r_title, "description": r_body}

        rendered_choices: list[dict[str, Any]] = []
        for cid_carrier, ch in zip(carrier_cids, scene.get("choices") or []):
            r_label = render_story_template(ch.get("label", ""), ctx)
            r_desc = render_story_template(ch.get("desc", ""), ctx)
            r_hint = render_story_template(ch.get("hint", ""), ctx)
            choice_overrides[cid_carrier] = {"title": r_label, "description": r_desc}
            rendered_choices.append(
                {
                    "choice_id": ch["choice_id"],
                    "carrier_choice_id": cid_carrier,
                    "label": r_label,
                    "desc": r_desc,
                    "hint": r_hint,
                    "cond": ch.get("cond") or {},
                    "state": _eval_choice_cond(ch.get("cond") or {}, ctx, use_flags),
                    "effects": ch.get("effects") or [],
                    "next_scene_id": ch.get("next_scene_id"),
                }
            )

        rendered_scenes.append(
            {
                "scene_id": scene["scene_id"],
                "carrier_scene_id": carrier_sid,
                "title": r_title,
                "body": r_body,
                "choices": rendered_choices,
            }
        )

    return scene_overrides, choice_overrides, rendered_scenes


def activate_story(story_id: str | None) -> dict[str, Any]:
    """Activate a story pack (or deactivate on None/''/'__none__') and persist overrides."""
    state = get_story_state()
    raw = "" if story_id is None else str(story_id).strip()
    if raw in ("", "__none__"):
        state["active_story_id"] = ""
        state["runtime_scene_overrides"] = {}
        state["runtime_choice_overrides"] = {}
        state["revision"] += 1
        saved = _save_story_state(state)
        return {"ok": True, **saved}

    story = get_story(raw)
    ctx = _build_template_ctx(player_data=None, theme=story.get("theme", "rogue_5"))
    scene_ov, choice_ov, _ = _render_story_overrides(story, ctx, flags={})
    state["active_story_id"] = story["id"]
    state["runtime_scene_overrides"] = scene_ov
    state["runtime_choice_overrides"] = choice_ov
    state["revision"] += 1
    saved = _save_story_state(state)
    return {"ok": True, **saved}


def preview_story(story_id: str, player_data: Any = None) -> dict[str, Any]:
    """Render a story pack against player_data (or default context) without mutating saves."""
    story = get_story(story_id)
    ctx = _build_template_ctx(player_data=player_data, theme=story.get("theme", "rogue_5"))
    scene_ov, choice_ov, rendered_scenes = _render_story_overrides(story, ctx, flags={})
    return {
        "ok": True,
        "story_id": story["id"],
        "name": story["name"],
        "theme": story["theme"],
        "entry_scene_id": story["entry_scene_id"],
        "context": ctx,
        "scenes": rendered_scenes,
        "scene_overrides": scene_ov,
        "choice_overrides": choice_ov,
    }


# ---------------------------------------------------------------------------
# Lifecycle Hooks (Strictly No-Op when active_story_id == "")
# ---------------------------------------------------------------------------


def is_story_hook_active() -> bool:
    """Fast check returning False when no custom story is active."""
    if not STORY_STATE_PATH.is_file():
        return False
    return bool(get_story_state().get("active_story_id"))


def _get_scene_by_id(story: dict[str, Any], scene_id: str) -> tuple[int, dict[str, Any]]:
    scenes = story.get("scenes") or []
    for idx, s in enumerate(scenes):
        if s.get("scene_id") == scene_id:
            return idx, s
    return 0, scenes[0]


def _build_bound_pending_scene(
    story: dict[str, Any],
    scene_index: int,
    scene: dict[str, Any],
    ctx: dict[str, Any],
    flags: dict[str, Any],
    pending_index: str = "e_story_0",
) -> tuple[dict[str, Any], str, dict[str, str], dict[str, dict[str, str]], dict[str, dict[str, str]]]:
    explicit = str(scene.get("carrier_scene_id") or "").strip() or (
        str(story.get("carrier_scene_id") or "").strip() if scene_index == 0 else ""
    )
    carrier_sid, carrier_cids = _bind_carrier(
        story.get("theme", "rogue_5"),
        len(scene.get("choices") or []),
        explicit_carrier_scene_id=explicit,
        scene_index=scene_index,
    )
    r_title = render_story_template(scene.get("title", ""), ctx)
    r_body = render_story_template(scene.get("body", ""), ctx)

    choices_dict: dict[str, int] = {}
    choice_additional: dict[str, dict[str, list[Any]]] = {}
    choice_map: dict[str, str] = {}
    choice_overrides: dict[str, dict[str, str]] = {}

    for carrier_cid, custom_ch in zip(carrier_cids, scene.get("choices") or []):
        choices_dict[carrier_cid] = _eval_choice_cond(custom_ch.get("cond") or {}, ctx, flags)
        choice_additional[carrier_cid] = {"rewards": [], "costs": []}
        choice_map[carrier_cid] = custom_ch["choice_id"]
        choice_overrides[carrier_cid] = {
            "title": render_story_template(custom_ch.get("label", ""), ctx),
            "description": render_story_template(custom_ch.get("desc", ""), ctx),
        }

    pending_obj: dict[str, Any] = {
        "index": pending_index,
        "type": "SCENE",
        "content": {
            "scene": {
                "id": carrier_sid,
                "choices": choices_dict,
                "choiceAdditional": choice_additional,
            }
        },
    }
    scene_overrides = {carrier_sid: {"title": r_title, "description": r_body}}
    return pending_obj, carrier_sid, choice_map, scene_overrides, choice_overrides


def _pending_has_scene(player: Any) -> tuple[bool, str | None, str]:
    raw_pending = _mget(player, "pending")
    pending_plain = raw_pending.copy() if hasattr(raw_pending, "copy") else (raw_pending or [])
    if not isinstance(pending_plain, list):
        return False, None, ""
    for p_obj in pending_plain:
        if isinstance(p_obj, dict) and p_obj.get("type") == "SCENE":
            scene_obj = _copy_mapping(_mget(_mget(p_obj, "content"), "scene"))
            scene_id = str(scene_obj.get("id") or "")
            return True, str(p_obj.get("index") or "e_31"), scene_id
    return False, None, ""


def _get_cursor_node_obj(cur: Any) -> dict[str, Any] | None:
    try:
        player = _mget(cur, "player")
        cursor = _mget(player, "cursor")
        zone_idx = _mget(cursor, "zone")
        pos = _copy_mapping(_mget(cursor, "position"))
        if zone_idx is None or "x" not in pos or "y" not in pos:
            return None
        x, y = int(pos["x"]), int(pos["y"])
        nid = f"{y}" if x == 0 else f"{x}0{y}"
        zones = _copy_mapping(_mget(_mget(cur, "map"), "zones"))
        zone_obj = _copy_mapping(zones.get(str(zone_idx)))
        nodes = _copy_mapping(zone_obj.get("nodes"))
        node_obj = _copy_mapping(nodes.get(nid))
        if node_obj:
            return node_obj
        for cand in nodes.values():
            cand_dict = _copy_mapping(cand)
            cand_pos = _copy_mapping(cand_dict.get("pos"))
            if cand_pos.get("x") == x and cand_pos.get("y") == y:
                return cand_dict
        return None
    except Exception:
        return None


def get_cursor_node_story_id(player_data: Any) -> str:
    """Return node-bound `_studio_story_id` on the current cursor node, or empty string."""
    try:
        cur = _mget(_mget(player_data, "rlv2"), "current")
        if not is_rlv2_active(_copy_mapping(cur)):
            return ""
        node_obj = _get_cursor_node_obj(cur)
        if not node_obj:
            return ""
        return str(node_obj.get("_studio_story_id") or "").strip()
    except Exception:
        return ""


def _get_cursor_node_type(cur: Any) -> int | None:
    try:
        node_obj = _get_cursor_node_obj(cur)
        if not node_obj or node_obj.get("type") is None:
            return None
        return int(node_obj["type"])
    except Exception:
        return None


def _is_cursor_encounter_node(cur: Any) -> bool:
    return _get_cursor_node_type(cur) == 32


def _preview_effects_state(
    ctx: dict[str, Any],
    flags: dict[str, Any],
    effects: list[dict[str, Any]],
) -> tuple[dict[str, Any], dict[str, Any]]:
    sim_ctx = dict(ctx)
    sim_flags = dict(flags)
    for eff in effects or []:
        eff_type = eff.get("type")
        if eff_type == "add_gold":
            sim_ctx["gold"] = max(0, int(sim_ctx.get("gold", 0) or 0) + int(eff.get("value") or 0))
        elif eff_type == "add_hope":
            sim_ctx["hope"] = max(0, int(sim_ctx.get("hope", 0) or 0) + int(eff.get("value") or 0))
        elif eff_type == "add_hp":
            sim_ctx["hp"] = max(1, int(sim_ctx.get("hp", 0) or 0) + int(eff.get("value") or 0))
        elif eff_type == "add_shield":
            sim_ctx["shield"] = max(0, int(sim_ctx.get("shield", 0) or 0) + int(eff.get("value") or 0))
        elif eff_type == "set_flag":
            flag_name = str(eff.get("flag") or "").strip()
            if flag_name:
                sim_flags[flag_name] = eff.get("value", True)
    return sim_ctx, sim_flags


def _inject_special_op_into_rlv2(player_data: Any, char_id: str) -> str | None:
    try:
        cur = player_data["rlv2"]["current"]
        troop = cur["troop"]
        chars_dict = deepcopy(_copy_mapping(_mget(troop, "chars")))
        inst_num = 1
        while str(inst_num) in chars_dict:
            inst_num += 1
        inst_id = str(inst_num)

        from ..bp.bp_rlv2 import build_special_rlv2_char_obj

        char_obj = build_special_rlv2_char_obj(player_data, char_id, inst_id, free=True)
        chars_dict[inst_id] = char_obj
        replace_overlay_dict(troop, "chars", chars_dict)
        return inst_id
    except Exception:
        return None


def _apply_story_effects(
    player_data: Any,
    effects: list[dict[str, Any]],
    flags: dict[str, Any],
    theme_id: str,
) -> None:
    cur = player_data["rlv2"]["current"]
    prop = cur["player"]["property"]

    for eff in effects or []:
        eff_type = eff.get("type")
        if eff_type == "add_gold":
            prop["gold"] = max(0, int(_mget(prop, "gold", 0) or 0) + int(eff.get("value") or 0))
        elif eff_type == "add_hope":
            pop = prop["population"]
            pop["max"] = max(0, int(_mget(pop, "max", 0) or 0) + int(eff.get("value") or 0))
        elif eff_type == "add_hp":
            delta = int(eff.get("value") or 0)
            hp = prop["hp"]
            new_cur = max(1, int(_mget(hp, "current", 0) or 0) + delta)
            cur_max = int(_mget(hp, "max", 0) or 0)
            hp["max"] = max(cur_max, new_cur) if delta > 0 else cur_max
            hp["current"] = new_cur
        elif eff_type == "add_shield":
            prop["shield"] = max(
                0, int(_mget(prop, "shield", 0) or 0) + int(eff.get("value") or 0)
            )
        elif eff_type == "grant_relic":
            rid = str(eff.get("relic_id") or "").strip()
            if rid:
                _grant_relics_to_player_data(player_data, [rid])
        elif eff_type == "grant_random_relic":
            count = max(1, int(eff.get("count") or 1))
            pool = _get_theme_relic_pool(theme_id)
            if pool:
                picked = [random.choice(pool) for _ in range(count)]
                _grant_relics_to_player_data(player_data, picked)
        elif eff_type == "grant_special_op":
            cid = str(eff.get("char_id") or "").strip()
            if cid:
                _inject_special_op_into_rlv2(player_data, cid)
        elif eff_type == "set_flag":
            flag_name = str(eff.get("flag") or "").strip()
            if flag_name:
                flags[flag_name] = eff.get("value", True)


def on_rlv2_move_to_story(player_data: Any) -> bool:
    """Replace an ENCOUNTER/SCENE or node-bound custom story node with a custom story."""
    cur = _mget(_mget(player_data, "rlv2"), "current")
    if not is_rlv2_active(_copy_mapping(cur)):
        return False

    live_theme = _safe_theme_id(player_data)
    player = cur["player"]
    has_scene, existing_idx, existing_scene_id = _pending_has_scene(player)
    node_obj = _get_cursor_node_obj(cur)
    node_type = (
        int(node_obj["type"])
        if node_obj and node_obj.get("type") is not None
        else None
    )

    story: dict[str, Any] | None = None
    node_bound = False
    node_story_id = str(node_obj.get("_studio_story_id") or "").strip() if node_obj else ""
    if node_story_id:
        try:
            story = get_story(node_story_id)
            node_bound = True
        except (KeyError, ValueError):
            story = None

    state = get_story_state()
    if story is None:
        if not is_story_hook_active():
            return False
        active_id = str(state.get("active_story_id") or "").strip()
        if not active_id:
            return False
        try:
            story = get_story(active_id)
        except (KeyError, ValueError):
            return False

        story_theme = str(story.get("theme") or "").strip()
        if story_theme and live_theme and story_theme != live_theme:
            return False

        if node_type is not None:
            # Global active story only hijacks ENCOUNTER (32); skip REST/WISH/SACRIFICE/BOSS.
            if node_type != 32:
                return False
        else:
            if not has_scene:
                return False
            sid_low = existing_scene_id.lower()
            if any(tok in sid_low for tok in ("final", "_fin", "rest_", "wish_", "sacrifice_")):
                return False
    else:
        # Node-bound `_studio_story_id`: allow INCIDENT/SCENE/custom non-battle event nodes seamlessly
        if node_type in (1, 2, 4) and not has_scene:
            return False

    flags: dict[str, Any] = {}
    effective_theme = live_theme or str(story.get("theme") or "rogue_5")
    ctx = _build_template_ctx(player_data=player_data, theme=effective_theme)
    story_for_run = {**story, "theme": effective_theme}
    scene_idx, entry_scene = _get_scene_by_id(story_for_run, story_for_run["entry_scene_id"])
    pending_obj, carrier_sid, choice_map, s_ov, c_ov = _build_bound_pending_scene(
        story_for_run,
        scene_idx,
        entry_scene,
        ctx,
        flags,
        pending_index=existing_idx or "e_31",
    )

    player["pending"] = [pending_obj]
    player["state"] = "PENDING"
    replace_overlay_dict(
        cur["game"],
        "_studio_story_ctx",
        {
            "story_id": story["id"],
            "scene_id": entry_scene["scene_id"],
            "carrier_scene_id": carrier_sid,
            "choice_map": choice_map,
            "flags": flags,
            "node_bound": node_bound,
            "theme": effective_theme,
        },
    )

    # Scope rendered overrides per player/run instead of polluting shared global story_state.json
    _set_transient_story_overrides(
        player_data, s_ov, c_ov, story["id"], node_bound=node_bound
    )
    return True


def on_rlv2_select_choice_story(
    player_data: Any,
    choice_id: str,
    rlv2_manager: Any = None,
) -> bool:
    """Resolve a custom story choice if active; return False to fall back to stock logic."""
    cur = _mget(_mget(player_data, "rlv2"), "current")
    if not is_rlv2_active(_copy_mapping(cur)):
        return False
    game = _mget(cur, "game")

    story_ctx = _copy_mapping(_mget(game, "_studio_story_ctx"))
    if not story_ctx:
        return False

    choice_map = story_ctx.get("choice_map") or {}
    if not isinstance(choice_map, dict) or str(choice_id) not in choice_map:
        return False

    story_id = str(story_ctx.get("story_id") or "").strip()
    scene_id = str(story_ctx.get("scene_id") or "").strip()
    try:
        story = get_story(story_id)
    except (KeyError, ValueError):
        return False

    _, scene = _get_scene_by_id(story, scene_id)
    custom_choice_id = str(choice_map[str(choice_id)])
    chosen = next(
        (c for c in (scene.get("choices") or []) if c.get("choice_id") == custom_choice_id),
        None,
    )
    if chosen is None:
        return False

    flags = dict(story_ctx.get("flags") or {})
    # Always resolve relics and template context against the live run's theme
    live_theme = _safe_theme_id(player_data)
    theme_id = live_theme or str(story.get("theme") or "rogue_5")
    ctx_before = _build_template_ctx(player_data=player_data, theme=theme_id)
    if not _eval_choice_cond(chosen.get("cond") or {}, ctx_before, flags):
        return True

    effects = chosen.get("effects") or []
    next_scene_id = str(chosen.get("next_scene_id") or "").strip()
    next_payload: tuple[dict[str, Any], str, dict[str, str], dict[str, dict[str, str]], dict[str, dict[str, str]]] | None = None
    if next_scene_id:
        story_for_run = {**story, "theme": theme_id}
        next_idx, next_scene = _get_scene_by_id(story_for_run, next_scene_id)
        if next_scene.get("scene_id") == next_scene_id:
            sim_ctx, sim_flags = _preview_effects_state(ctx_before, flags, effects)
            next_payload = _build_bound_pending_scene(
                story_for_run,
                next_idx,
                next_scene,
                sim_ctx,
                sim_flags,
                pending_index="e_32",
            )

    _apply_story_effects(player_data, effects, flags, theme_id)

    # Effects already mutated player_data: never return False from here onward.
    player = cur["player"]
    if next_payload is not None:
        try:
            pending_obj, carrier_sid, next_choice_map, s_ov, c_ov = next_payload
            player["pending"] = [pending_obj]
            player["state"] = "PENDING"
            replace_overlay_dict(
                game,
                "_studio_story_ctx",
                {
                    "story_id": story["id"],
                    "scene_id": next_scene_id,
                    "carrier_scene_id": carrier_sid,
                    "choice_map": next_choice_map,
                    "flags": flags,
                    "node_bound": bool(story_ctx.get("node_bound")),
                    "theme": theme_id,
                },
            )
            _set_transient_story_overrides(
                player_data,
                s_ov,
                c_ov,
                story["id"],
                node_bound=bool(story_ctx.get("node_bound")),
            )
        except Exception:
            pass
        return True

    # Terminal choice: clear pending, story context & scoped transient overrides, advance node
    try:
        player["pending"] = []
        player["state"] = "WAIT_MOVE"
        try:
            if "_studio_story_ctx" in game:
                del game["_studio_story_ctx"]
        except Exception:
            game["_studio_story_ctx"] = null
        clear_transient_story_overrides(player_data)

        cursor_pos = _mget(_mget(player, "cursor"), "position")
        if cursor_pos is not None and rlv2_manager is not None and hasattr(rlv2_manager, "leave_node"):
            rlv2_manager.leave_node()
    except Exception:
        pass
    return True
