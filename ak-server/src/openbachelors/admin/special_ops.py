"""Catalog of all 30 isNotObtainable special/elite/reserve operators."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from ..const.filepath import CHARACTER_TABLE, SKIN_TABLE
from ..util.const_json_loader import const_json_loader


def is_char_id(char_id: str) -> bool:
    return char_id.startswith("char_")

SPECIAL_NPC_IDS: frozenset[str] = frozenset(
    {
        "char_618_acrbot",  # “暴躁铁皮”
        "char_617_sharp2",  # 领主·Sharp
        "char_616_pithst",  # 盟约·辅助干员
    }
)

RARITY_STARS: dict[str, int] = {
    "TIER_1": 1,
    "TIER_2": 2,
    "TIER_3": 3,
    "TIER_4": 4,
    "TIER_5": 5,
    "TIER_6": 6,
}

PROFESSION_CN: dict[str, str] = {
    "PIONEER": "先锋",
    "WARRIOR": "近卫",
    "TANK": "重装",
    "SNIPER": "狙击",
    "CASTER": "术师",
    "MEDIC": "医疗",
    "SUPPORT": "辅助",
    "SPECIAL": "特种",
}


def _load_illust_fallback_overrides() -> set[str]:
    """Load assets/custom_illusts/illust_fallback.json override keys if present."""
    repo_root = Path(__file__).resolve().parents[4]
    candidates = [
        repo_root / "assets" / "custom_illusts" / "illust_fallback.json",
        Path("../assets/custom_illusts/illust_fallback.json"),
        repo_root / "patches" / "illust_fallback.json",
        Path("../patches/illust_fallback.json"),
    ]
    for path in candidates:
        if path.is_file():
            try:
                with open(path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                overrides = data.get("overrides")
                if isinstance(overrides, dict):
                    return set(overrides.keys())
            except Exception:
                pass
    return set()


def _classify_special_op(char_id: str, rarity: str) -> str:
    if char_id in SPECIAL_NPC_IDS:
        return "special_npc"
    if rarity == "TIER_6":
        return "elite_6star"
    if rarity == "TIER_5":
        return "elite_5star"
    return "reserve"


def get_special_ops_catalog() -> dict[str, Any]:
    character_table = const_json_loader[CHARACTER_TABLE]
    skin_table = const_json_loader[SKIN_TABLE]
    buildin_evolve_map = skin_table["buildinEvolveMap"]
    fallback_overrides = _load_illust_fallback_overrides()

    groups: dict[str, list[dict[str, Any]]] = {
        "elite_6star": [],
        "elite_5star": [],
        "special_npc": [],
        "reserve": [],
    }
    all_items: list[dict[str, Any]] = []

    for char_id, char_obj in character_table:
        if not is_char_id(char_id):
            continue
        if not ("isNotObtainable" in char_obj and char_obj["isNotObtainable"]):
            continue

        rarity = str(char_obj["rarity"]) if "rarity" in char_obj else "TIER_3"
        profession = str(char_obj["profession"]) if "profession" in char_obj else ""
        phases = char_obj["phases"].copy() if "phases" in char_obj else []
        skills = char_obj["skills"].copy() if "skills" in char_obj else []
        max_evolve = max(0, len(phases) - 1)
        max_level = int(phases[-1]["maxLevel"]) if phases else 1

        has_e2_skin = False
        if char_id in buildin_evolve_map:
            evolve_skins = buildin_evolve_map[char_id].copy()
            has_e2_skin = "2" in evolve_skins

        e2_illust_key = f"illust_{char_id}_2"
        has_missing_e2_art = (
            max_evolve >= 2 and (not has_e2_skin or e2_illust_key in fallback_overrides)
        )

        group_key = _classify_special_op(char_id, rarity)
        entry = {
            "char_id": char_id,
            "name": str(char_obj["name"]) if "name" in char_obj else char_id,
            "appellation": (
                str(char_obj["appellation"]) if "appellation" in char_obj else ""
            ),
            "rarity": rarity,
            "stars": RARITY_STARS.get(rarity, 3),
            "profession": profession,
            "profession_cn": PROFESSION_CN.get(profession, profession),
            "skills_count": len(skills),
            "max_evolve": max_evolve,
            "max_level": max_level,
            "has_missing_e2_art": has_missing_e2_art,
            "group": group_key,
        }
        groups[group_key].append(entry)
        all_items.append(entry)

    for key in groups:
        groups[key].sort(key=lambda x: (-x["stars"], x["char_id"]))
    all_items.sort(
        key=lambda x: (
            ["elite_6star", "elite_5star", "special_npc", "reserve"].index(x["group"]),
            -x["stars"],
            x["char_id"],
        )
    )

    return {
        "ok": True,
        "total": len(all_items),
        "groups": groups,
        "items": all_items,
    }
