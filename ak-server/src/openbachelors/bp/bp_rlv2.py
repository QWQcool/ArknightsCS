from contextlib import contextmanager
from enum import Enum
from copy import deepcopy
import math
import random
import re
import time
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request, Response

from ..const.json_const import true, false, null
from ..const.filepath import (
    CONFIG_JSON,
    VERSION_JSON,
    ROGUELIKE_TOPIC_TABLE,
    CHARACTER_TABLE,
    RLV2_DATA,
)
from ..util.const_json_loader import const_json_loader, ConstJson
from ..util.player_data import player_data_decorator, char_id_lst, DeltaJsonDeleteOp
from ..util.helper import (
    get_char_num_id,
)
from ..util.battle_log_logger import log_battle_log_if_necessary
from ..util.assist_ext import profession_lst
from .r_deep_templates import DEEP_ZONE_TEMPLATES
from .r6_official_topology import R6_OFFICIAL_ZONES
from .r6_constructions import R6_CONSTRUCTIONS
from .r2_official_topology import R2_OFFICIAL_ZONES
from .r3_official_topology import R3_OFFICIAL_ZONES
from .r4_official_topology import R4_OFFICIAL_ZONES
from .r1_official_topology import R1_OFFICIAL_ZONES

# 主题→官方拓扑资产（capture_new 官服深跑提取；mixin 共用，必须按主题取用）
THEME_OFFICIAL_ZONES = {
    "rogue_1": R1_OFFICIAL_ZONES,
    "rogue_2": R2_OFFICIAL_ZONES,
    "rogue_3": R3_OFFICIAL_ZONES,
    "rogue_4": R4_OFFICIAL_ZONES,
}

router = APIRouter()


def _parse_strict_int(val, field_name: str = "value") -> int:
    if isinstance(val, bool) or not isinstance(val, int):
        raise ValueError(f"{field_name} must be an integer")
    return val


def _split_template_content(content):
    """Normalize template content markers into (base_content, is_zone_end)."""
    if content is None:
        return None, False
    if content in ("EXIT", "SKY_EXIT"):
        return "FINAL", True
    if content == "PORTAL":
        return "PORTAL", True
    if content == "FINAL":
        return "FINAL", False
    if isinstance(content, str) and content.endswith("_EXIT"):
        base = content[: -len("_EXIT")]
        return (base or None), True
    return content, False


def _extract_request_seed(request_json: dict) -> tuple[bool, str]:
    """Distinguish missing seed from numeric 0 ('0') and explicit empty string ('')."""
    if not isinstance(request_json, dict):
        return False, ""
    if "seed" in request_json and request_json["seed"] is not None:
        raw = request_json["seed"]
        if isinstance(raw, bool):
            return False, ""
        return True, str(raw).strip()
    if "seedStr" in request_json and request_json["seedStr"] is not None:
        raw = request_json["seedStr"]
        if isinstance(raw, bool):
            return False, ""
        return True, str(raw).strip()
    return False, ""


def _cleanup_transient_run_overrides(player_data) -> None:
    """Clear per-player/run transient level and story overrides cleanly."""
    try:
        from ..admin import studio_director, studio_stories

        studio_director.clear_node_custom_level(player_data)
        studio_stories.clear_transient_story_overrides(player_data)
    except Exception:
        pass


def _find_persisted_zone_and_node(player_data, zone_idx, node_idx, pos=None):
    """Safely look up (zone_plain, node_plain) from persisted OverlayJson without .get()."""
    try:
        zones_ov = player_data["rlv2"]["current"]["map"]["zones"]
        zones_plain = zones_ov.copy() if hasattr(zones_ov, "copy") else zones_ov
        if not isinstance(zones_plain, dict):
            return None, None
        z_plain = zones_plain.get(str(zone_idx))
        if not isinstance(z_plain, dict):
            return None, None
        nodes_plain = z_plain.get("nodes") or {}
        if not isinstance(nodes_plain, dict):
            return z_plain, None
        nd = nodes_plain.get(str(node_idx))
        if isinstance(nd, dict):
            return z_plain, nd
        if isinstance(pos, dict) and "x" in pos and "y" in pos:
            px, py = pos["x"], pos["y"]
            for cand in nodes_plain.values():
                if isinstance(cand, dict):
                    cpos = cand.get("pos")
                    if isinstance(cpos, dict) and cpos.get("x") == px and cpos.get("y") == py:
                        return z_plain, cand
        return z_plain, None
    except Exception:
        return None, None


def _record_fought_stage(player_data, stage_id: str) -> None:
    sid = str(stage_id or "").strip()
    if not sid:
        return
    try:
        game = player_data["rlv2"]["current"]["game"]
        if game is None:
            return
        raw = game["_studio_fought_stages"] if "_studio_fought_stages" in game else []
        lst = list(raw.copy() if hasattr(raw, "copy") else (raw or []))
        if sid not in lst:
            lst.append(sid)
            game["_studio_fought_stages"] = lst
    except Exception:
        pass


def _is_active_rlv2_run(player_data) -> bool:
    try:
        from ..admin.snapshots import is_rlv2_active

        cur = player_data["rlv2"]["current"]
        cur_plain = cur.copy() if hasattr(cur, "copy") else cur
        return is_rlv2_active(cur_plain)
    except Exception:
        return False


def _replace_rlv2_current(player_data, new_current: dict) -> None:
    from ..admin.snapshots import replace_overlay_dict

    replace_overlay_dict(player_data["rlv2"], "current", new_current)


@contextmanager
def _seeded_zone_rng(player_data, zone_num):
    seed_val = ""
    try:
        game = player_data["rlv2"]["current"]["game"]
        if game is not None:
            if "_studio_seed" in game and game["_studio_seed"]:
                seed_val = str(game["_studio_seed"]).strip()
            elif "seed" in game and game["seed"]:
                seed_val = str(game["seed"]).strip()
    except Exception:
        seed_val = ""
    if not seed_val:
        yield
        return
    saved_state = random.getstate()
    try:
        random.seed(f"{seed_val}:zone:{zone_num}")
        yield
    finally:
        random.setstate(saved_state)


def _find_troop_char_by_char_id(player_data, char_id: str) -> dict | None:
    """Locate an operator entry in player_data['troop']['chars'] by charId."""
    chars = player_data["troop"]["chars"]
    try:
        fast_key = str(get_char_num_id(char_id))
    except Exception:
        fast_key = ""
    if fast_key and fast_key in chars:
        cand = chars[fast_key].copy()
        if isinstance(cand, dict) and str(cand.get("charId") or "") == char_id:
            return cand
    chars_copy = chars.copy()
    if isinstance(chars_copy, dict):
        for cobj in chars_copy.values():
            if isinstance(cobj, dict) and str(cobj.get("charId") or "") == char_id:
                return cobj
    return None


def build_profession_char_id_lst_dict(player_data=None):
    profession_char_id_lst_dict = {}

    for i, profession in profession_lst:
        profession_char_id_lst_dict[profession] = []

    character_table = const_json_loader[CHARACTER_TABLE]

    owned_char_ids = None
    if player_data is not None:
        troop_chars = player_data["troop"]["chars"].copy()
        if isinstance(troop_chars, dict):
            owned_char_ids = {
                str(cobj["charId"])
                for cobj in troop_chars.values()
                if isinstance(cobj, dict) and cobj.get("charId")
            }
        else:
            owned_char_ids = set()

    for i, char_id in char_id_lst:
        if owned_char_ids is not None and char_id not in owned_char_ids:
            continue
        profession = character_table[char_id]["profession"]

        profession_char_id_lst_dict[profession].append(char_id)

    return ConstJson(profession_char_id_lst_dict)


profession_char_id_lst_dict = build_profession_char_id_lst_dict()


class Rlv2BasicManager:
    def __init__(self, player_data, theme_id, request_json, response):
        self.player_data = player_data
        self.theme_id = theme_id
        self.request_json = request_json
        self.response = response

    def rlv2_createGame(self):
        mode = self.request_json["mode"]
        mode_grade = _parse_strict_int(self.request_json["modeGrade"], "modeGrade")

        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]

        init_idx = 0
        for i, init_obj in roguelike_topic_table["details"][self.theme_id]["init"]:
            if init_obj["modeId"] == mode and init_obj["modeGrade"] == mode_grade:
                init_idx = i
                break

        init_obj = roguelike_topic_table["details"][self.theme_id]["init"][init_idx]

        init_band_relic_lst = init_obj["initialBandRelic"].copy()
        init_band_relic_dict = {}

        for i, init_band_relic in enumerate(init_band_relic_lst):
            init_band_relic_dict[str(i)] = {"id": init_band_relic, "count": 1}

        init_recruit_group_lst = init_obj["initialRecruitGroup"].copy()

        try:
            level_table = roguelike_topic_table["details"][self.theme_id][
                "detailConst"
            ]["playerLevelTable"]
            max_level = max(int(k) for k, v in level_table)
        except (KeyError, ValueError):
            max_level = 10

        # 结局多样化：随机选本局目标结局（原版固定第一个）
        ending_id = random.choice(
            [k for k, v in roguelike_topic_table["details"][self.theme_id]["endings"]]
        )

        # Studio D2: 初始化本局确定性随机种子（优先玩家专属种子，再回退全局 Studio 规则，最后随机生成）
        run_seed = ""
        player_seed_used = False
        try:
            extra_save = getattr(self.player_data, "extra_save", None)
            extra_obj = getattr(extra_save, "save_obj", None) if extra_save is not None else None
            if isinstance(extra_obj, dict):
                raw_pseed = extra_obj.get("_rlv2_player_seed")
                if raw_pseed is not None and str(raw_pseed).strip() != "":
                    run_seed = str(raw_pseed).strip()
                    player_seed_used = True
        except Exception:
            pass
        if not run_seed:
            try:
                from ..admin import studio_director, studio_roguelike

                raw_rule_seed = studio_roguelike.get_studio_rules().get("custom_seed")
                if raw_rule_seed is not None and str(raw_rule_seed).strip() != "":
                    run_seed = str(raw_rule_seed).strip()
                else:
                    run_seed = studio_director.generate_run_seed()
            except Exception:
                run_seed = f"AK-{random.randint(0, 0xFFFF):04X}-{random.randint(0, 0xFFFF):04X}"

        _cleanup_transient_run_overrides(self.player_data)
        run_uuid = str(uuid4())

        rlv2_obj = {
            "player": {
                "state": "INIT",
                "property": {
                    "exp": 0,
                    "level": 1,
                    "maxLevel": max_level,
                    "hp": {
                        "current": init_obj["initialHp"],
                        "max": init_obj["initialMaxHp"],
                    },
                    "gold": init_obj["initialGold"],
                    "shield": init_obj["initialShield"],
                    "capacity": init_obj["initialSquadCapacity"],
                    "population": {"cost": 0, "max": init_obj["initialPopulation"]},
                    "conPerfectBattle": 0,
                    "hpShowState": "NORMAL",
                },
                "cursor": {"zone": 0, "position": null},
                "trace": [],
                "pending": [
                    {
                        "index": "e_0",
                        "type": "GAME_INIT_RELIC",
                        "content": {
                            "initRelic": {
                                "step": [1, 3],
                                "items": init_band_relic_dict,
                            }
                        },
                    },
                    {
                        "index": "e_1",
                        "type": "GAME_INIT_RECRUIT_SET",
                        "content": {
                            "initRecruitSet": {
                                "step": [2, 3],
                                "option": init_recruit_group_lst,
                            }
                        },
                    },
                    {
                        "index": "e_2",
                        "type": "GAME_INIT_RECRUIT",
                        "content": {
                            "initRecruit": {
                                "step": [3, 3],
                                "tickets": [],
                                "showChar": [],
                                "team": null,
                            }
                        },
                    },
                ],
                "status": {"bankPut": 0},
                "toEnding": ending_id,
                "chgEnding": false,
            },
            "map": {"zones": {}},
            "troop": {
                "chars": {},
                "expedition": [],
                "expeditionDetails": {},
                "expeditionReturn": null,
                "hasExpeditionReturn": false,
            },
            "inventory": {
                "relic": {},
                "recruit": {},
                "trap": null,
                "consumable": {},
                "exploreTool": {},
            },
            "game": {
                "theme": self.theme_id,
                "mode": mode,
                "predefined": null,
                "outer": {"support": false},
                "start": 1700000000,
                "_studio_run_id": run_uuid,
                "_studio_start_ts": int(time.time()),
                "_studio_seed": run_seed,
                "_studio_player_seed": player_seed_used,
                "seed": run_seed,
                "modeGrade": mode_grade,
                "equivalentGrade": mode_grade,
            },
            "buff": {"tmpHP": 0, "capsule": null, "squadBuff": []},
            "record": {"brief": null},
            "module": {},
        }

        _replace_rlv2_current(self.player_data, rlv2_obj)
        try:
            extra_save = getattr(self.player_data, "extra_save", None)
            if extra_save is not None and isinstance(extra_save.save_obj, dict):
                extra_save.save_obj.pop("_rlv2_last_settled_brief", None)
        except Exception:
            pass

    def rlv2_giveUpGame(self):
        _cleanup_transient_run_overrides(self.player_data)
        _replace_rlv2_current(
            self.player_data,
            {
                "player": null,
                "map": null,
                "troop": null,
                "inventory": null,
                "game": null,
                "buff": null,
                "module": null,
                "record": null,
            },
        )

    def rlv2_setSeed(self):
        present, seed = _extract_request_seed(self.request_json)
        if not present:
            seed = ""
        try:
            extra_save = getattr(self.player_data, "extra_save", None)
            if extra_save is not None and isinstance(extra_save.save_obj, dict):
                extra_save.save_obj["_rlv2_player_seed"] = seed
        except Exception:
            pass
        if _is_active_rlv2_run(self.player_data):
            cur = self.player_data["rlv2"]["current"]
            cur["game"]["_studio_seed"] = seed
            cur["game"]["seed"] = seed
            cur["game"]["_studio_player_seed"] = bool(seed)
            cur["game"]["_studio_seed_cleared"] = (present and seed == "")
        self.response["seed"] = seed

    def rlv2_chooseInitialRelic(self):
        init_band_relic_idx = self.request_json["select"]

        pending_lst = self.player_data["rlv2"]["current"]["player"]["pending"].copy()
        init_band_relic = pending_lst[0]["content"]["initRelic"]["items"][
            init_band_relic_idx
        ]["id"]
        inventory = self.player_data["rlv2"]["current"]["inventory"].copy()
        relic_inv = dict(inventory.get("relic") or {})
        relic_inv["r_0"] = {
            "index": "r_0",
            "id": init_band_relic,
            "count": 1,
            "ts": 1700000000,
        }
        inventory["relic"] = relic_inv
        self.player_data["rlv2"]["current"]["inventory"] = inventory
        self.apply_relic_immediate_rewards(init_band_relic)

        pending_lst.pop(0)
        self.player_data["rlv2"]["current"]["player"]["pending"] = pending_lst

    def get_init_ticket_item_ids(self, group_id):
        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]
        tickets = roguelike_topic_table["details"][self.theme_id]["recruitTickets"]

        theme_num_id = self.get_theme_num_id()

        def ticket_for_profession(profession):
            ticket_item_id = (
                f"rogue_{theme_num_id}_recruit_ticket_{profession.lower()}"
            )
            if ticket_item_id in tickets:
                return ticket_item_id
            for candidate_id, candidate_obj in tickets:
                if candidate_obj.get("profession") == profession:
                    return candidate_id
            return null

        # 招募组 -> 职业券，映射自游戏内各招募组的描述文本
        group_profession_dict = {
            "1": ["PIONEER", "SNIPER", "SPECIAL"],
            "2": ["TANK", "CASTER", "SNIPER"],
            "3": ["WARRIOR", "SUPPORT", "MEDIC"],
            "4": ["PIONEER", "SUPPORT", "SPECIAL"],
            "5": ["TANK", "CASTER", "MEDIC"],
        }

        group_num = str(group_id).rpartition("_")[-1]
        if group_num in group_profession_dict:
            ticket_item_id_lst = [
                ticket_for_profession(profession)
                for profession in group_profession_dict[group_num]
            ]
            ticket_item_id_lst = [
                ticket_item_id
                for ticket_item_id in ticket_item_id_lst
                if ticket_item_id is not null
            ]
            if ticket_item_id_lst:
                return ticket_item_id_lst

        candidate_lst = [
            candidate_id
            for candidate_id, candidate_obj in tickets
            if isinstance(candidate_obj.get("profession"), str)
        ]
        random.shuffle(candidate_lst)
        return candidate_lst[:3]

    def rlv2_chooseInitialRecruitSet(self):
        init_recruit_group = self.request_json["select"]

        ticket_item_id_lst = self.get_init_ticket_item_ids(init_recruit_group)

        pending_lst = self.player_data["rlv2"]["current"]["player"]["pending"].copy()

        pending_lst.pop(0)
        self.player_data["rlv2"]["current"]["player"]["pending"] = pending_lst

        init_recruit_pending = None
        for pending_obj in pending_lst:
            if pending_obj["type"] == "GAME_INIT_RECRUIT":
                init_recruit_pending = pending_obj
                break

        if init_recruit_pending is None:
            return

        ticket_id_lst = []
        for ticket_item_id in ticket_item_id_lst:
            ticket_id = self.get_next_ticket_id()
            ticket_id_lst.append(ticket_id)

            ticket_char_obj_lst = self.get_ticket_char_obj_lst(ticket_item_id)

            self.player_data["rlv2"]["current"]["inventory"]["recruit"][
                ticket_id
            ] = {
                "index": ticket_id,
                "id": ticket_item_id,
                "state": 1,
                "list": ticket_char_obj_lst,
                "result": null,
                "ts": 1700000000,
                "from": "initial",
                "mustExtra": 0,
                "needAssist": false,
            }

        init_recruit_pending["content"]["initRecruit"]["tickets"] = ticket_id_lst

    class NodeType(Enum):
        BATTLE = 1
        ELITE_BATTLE = 2
        BOSS_BATTLE = 4
        SHOP = 8
        DUEL = 262144

    # 节点类型整数来自客户端全局枚举 RoguelikeEventType（dump 实证）：
    # 作战=1 紧急=2 Boss=4 商店=8 休整=16 事端=32 宝藏=64 演出=128
    # 许愿=512 献祭=1024 远征=2048 战斗商店=4096 传送门=8192 月度任务=16384
    # 剧情=32768 隐藏剧情=65536
    GLOBAL_EVENT_TYPE_DICT = {
        "BATTLE_NORMAL": 1,
        "BATTLE_ELITE": 2,
        "BATTLE_BOSS": 4,
        "SHOP": 8,
        "REST": 16,
        "INCIDENT": 32,
        "TREASURE": 64,
        "ENTERTAINMENT": 128,
        "UNKNOWN": 256,
        "WISH": 512,
        "SACRIFICE": 1024,
        "EXPEDITION": 2048,
        "BATTLE_SHOP": 4096,
        "PORTAL": 8192,
        "MISSION": 16384,
        "STORY": 32768,
        "STORY_HIDDEN": 65536,
    }

    # 主题新增类型不在全局枚举里，按 nodeTypeData 顺序从 2^17 顺位扩展
    # （rogue_4/5 DUEL=2^18=262144 与原实现实测值吻合，rogue_6 DUEL=2^17）
    _theme_node_type_cache = {}

    NODE_TYPE_NAME_DICT = {
        NodeType.BATTLE: ["BATTLE_NORMAL"],
        NodeType.ELITE_BATTLE: ["BATTLE_ELITE"],
        NodeType.BOSS_BATTLE: ["BATTLE_BOSS"],
        NodeType.SHOP: ["BATTLE_SHOP", "SHOP"],
        NodeType.DUEL: ["DUEL"],
    }

    @classmethod
    def get_theme_node_type_mapping(cls, theme_id):
        if theme_id in cls._theme_node_type_cache:
            return cls._theme_node_type_cache[theme_id]

        mapping = {}
        next_ext_bit = 17
        for type_name, type_obj in const_json_loader[ROGUELIKE_TOPIC_TABLE][
            "details"
        ][theme_id]["nodeTypeData"]:
            if type_name in cls.GLOBAL_EVENT_TYPE_DICT:
                mapping[type_name] = cls.GLOBAL_EVENT_TYPE_DICT[type_name]
            else:
                mapping[type_name] = 1 << next_ext_bit
                next_ext_bit += 1

        cls._theme_node_type_cache[theme_id] = mapping
        return mapping

    def get_node_type_int(self, theme_id, node_type):
        mapping = self.get_theme_node_type_mapping(theme_id)

        for type_name in self.NODE_TYPE_NAME_DICT[node_type]:
            if type_name in mapping:
                return mapping[type_name]

        return -1

    MAX_NODE_POS_X = 10
    MAX_NODE_POS_Y = 4

    def get_zone_idx(self, zone_num_idx):
        return 1000 + zone_num_idx

    def get_node_idx(self, node_pos_x, node_pos_y):
        if not node_pos_x:
            return f"{node_pos_y}"
        return f"{node_pos_x}0{node_pos_y}"

    def create_simple_zone_obj(self, zone_num_idx):
        zone_obj = {
            "id": f"zone_{zone_num_idx + 1}",
            "index": self.get_zone_idx(zone_num_idx),
            "nodes": {},
            "variation": [],
        }

        node_type_int = self.get_node_type_int(self.theme_id, self.NodeType.SHOP)

        first_node_pos_x, first_node_pos_y = 0, 0
        first_node_idx = self.get_node_idx(first_node_pos_x, first_node_pos_y)
        first_node_obj = {
            "index": first_node_idx,
            "pos": {"x": first_node_pos_x, "y": first_node_pos_y},
            "next": [],
            "type": node_type_int,
        }
        zone_obj["nodes"][first_node_idx] = first_node_obj

        node_pos_x, node_pos_y = 1, 0
        node_idx = self.get_node_idx(node_pos_x, node_pos_y)
        node_obj = {
            "index": node_idx,
            "pos": {"x": node_pos_x, "y": node_pos_y},
            "next": [],
            "type": node_type_int,
        }
        zone_obj["nodes"][node_idx] = node_obj

        zone_obj["nodes"][first_node_idx]["next"].append(
            {"x": node_pos_x, "y": node_pos_y}
        )

        return zone_obj

    def add_zone_obj_last_node(self, zone_obj, last_node_pos_x):
        node_type_int = self.get_node_type_int(self.theme_id, self.NodeType.SHOP)

        last_node_pos_y = 0
        last_node_idx = self.get_node_idx(last_node_pos_x, last_node_pos_y)
        last_node_obj = {
            "index": last_node_idx,
            "pos": {"x": last_node_pos_x, "y": last_node_pos_y},
            "next": [],
            "type": node_type_int,
            "zone_end": true,
        }
        zone_obj["nodes"][last_node_idx] = last_node_obj

        first_node_pos_x, first_node_pos_y = 0, 0
        first_node_idx = self.get_node_idx(first_node_pos_x, first_node_pos_y)
        zone_obj["nodes"][first_node_idx]["next"].append(
            {"x": last_node_pos_x, "y": last_node_pos_y}
        )

    def create_simple_map(self):
        zone_dict = {}

        first_node_pos_x, first_node_pos_y = 0, 0
        first_node_idx = self.get_node_idx(first_node_pos_x, first_node_pos_y)

        zone_num_idx = 0
        zone_idx = self.get_zone_idx(zone_num_idx)
        zone_obj = self.create_simple_zone_obj(zone_num_idx)

        node_pos_x, node_pos_y = 1, 1

        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]

        for stage_id, stage_obj in roguelike_topic_table["details"][self.theme_id][
            "stages"
        ]:
            if node_pos_y >= self.MAX_NODE_POS_Y:
                node_pos_y = 0
                node_pos_x += 1
            if node_pos_x >= self.MAX_NODE_POS_X - 1:
                self.add_zone_obj_last_node(zone_obj, node_pos_x)
                zone_dict[str(zone_idx)] = zone_obj

                zone_num_idx += 1
                zone_idx = self.get_zone_idx(zone_num_idx)
                zone_obj = self.create_simple_zone_obj(zone_num_idx)

                node_pos_x, node_pos_y = 1, 1

            node_type = self.NodeType.BATTLE
            if stage_obj["isElite"]:
                node_type = self.NodeType.ELITE_BATTLE
            if stage_obj["isBoss"]:
                node_type = self.NodeType.BOSS_BATTLE
            if "_duel_" in stage_id:
                node_type = self.NodeType.DUEL

            node_type_int = self.get_node_type_int(self.theme_id, node_type)

            node_idx = self.get_node_idx(node_pos_x, node_pos_y)
            node_obj = {
                "index": node_idx,
                "pos": {"x": node_pos_x, "y": node_pos_y},
                "next": [],
                "type": node_type_int,
                "stage": stage_id,
            }
            zone_obj["nodes"][node_idx] = node_obj

            zone_obj["nodes"][first_node_idx]["next"].append(
                {"x": node_pos_x, "y": node_pos_y}
            )

            node_pos_y += 1

        self.add_zone_obj_last_node(zone_obj, node_pos_x + 1)
        zone_dict[str(zone_idx)] = zone_obj

        return zone_dict

    def rlv2_finishEvent(self):
        player = self.player_data["rlv2"]["current"]["player"]
        player["state"] = "WAIT_MOVE"
        player["pending"] = []

        # 官方行为：地图仅在开局生成一次，此后持久存在
        if not self.player_data["rlv2"]["current"]["map"]["zones"]:
            self.player_data["rlv2"]["current"]["map"]["zones"] = self.create_simple_map()
            player["cursor"]["zone"] = self.get_zone_idx(0)

    def get_good_lst(self):
        good_lst = []
        good_idx = 0

        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]

        gold_id = roguelike_topic_table["details"][self.theme_id]["gameConst"][
            "goldItemId"
        ]

        for i, profession in profession_lst:
            profession = profession.lower()

            item_id_lst = [
                f"{self.theme_id}_recruit_ticket_{profession}",
                f"{self.theme_id}_recruit_ticket_{profession}_sp",
            ]

            for item_id in item_id_lst:
                good_lst.append(
                    {
                        "index": str(good_idx),
                        "itemId": item_id,
                        "count": 1,
                        "priceId": gold_id,
                        "priceCount": self.get_good_price_count(
                            "RECRUIT_TICKET", null
                        ),
                        "origCost": 0,
                        "displayPriceChg": false,
                        "_retainDiscount": 1,
                    }
                )

                good_idx += 1

        for item_id, item_obj in roguelike_topic_table["details"][self.theme_id][
            "items"
        ]:
            item_type = item_obj["type"]
            if item_type != "RELIC" and item_type != "ACTIVE_TOOL":
                continue

            good_lst.append(
                {
                    "index": str(good_idx),
                    "itemId": item_id,
                    "count": 1,
                    "priceId": gold_id,
                    "priceCount": self.get_good_price_count(
                        item_type, item_obj["rarity"]
                    ),
                    "origCost": 0,
                    "displayPriceChg": false,
                    "_retainDiscount": 1,
                }
            )

            good_idx += 1

        return good_lst

    def get_good_price_count(self, item_type, rarity):
        # 官方商店价格无公开数据源，这里按物品类型/稀有度设定合理价格
        if item_type == "RECRUIT_TICKET":
            price = 4
        elif item_type == "RELIC":
            price = 8
        else:
            price = 2

        # 持有收藏品的 shop_discount_item 效果（官服结构：type/rarity/ratio）
        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]
        relics_table = roguelike_topic_table["details"][self.theme_id]["relics"]
        inventory = self.player_data["rlv2"]["current"]["inventory"].copy()
        for k, ro in (inventory.get("relic") or {}).items():
            rid = ro["id"]
            if rid not in relics_table:
                continue
            relic_buffs = relics_table[rid]["buffs"].copy() if "buffs" in relics_table[rid] else []
            for buff in relic_buffs:
                if buff["key"] != "shop_discount_item":
                    continue
                bb_type = null
                bb_rarity = null
                ratio = 1.0
                for bb in buff.get("blackboard") or []:
                    if bb["key"] == "type":
                        bb_type = bb["valueStr"]
                    elif bb["key"] == "rarity":
                        bb_rarity = bb["valueStr"]
                    elif bb["key"] == "ratio":
                        ratio = float(bb["value"] or 1.0)
                if bb_type is not null and bb_type != item_type:
                    continue
                if bb_rarity is not null and rarity is not null:
                    rarity_lst = str(bb_rarity).split(",")
                    if rarity not in rarity_lst:
                        continue
                price = max(1, int(price * ratio))

        return price


    # ================= 事件/收藏品效果系统 =================

    def relic_owned_by_name(self, name):
        """按名称判断收藏品是否已持有（名称索引在 items 表，relics 表只有效果）"""
        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]
        detail_obj = roguelike_topic_table["details"][self.theme_id]

        target_ids = set()
        for item_id, item_obj in detail_obj["items"]:
            if "name" in item_obj and item_obj["name"] == name:
                target_ids.add(item_id)
        for relic_id, relic_obj in detail_obj["relics"]:
            if "name" in relic_obj and relic_obj["name"] == name:
                target_ids.add(relic_id)

        if not target_ids:
            return false

        inventory = self.player_data["rlv2"]["current"]["inventory"].copy()
        for k, ro in (inventory.get("relic") or {}).items():
            if ro["id"] in target_ids:
                return true
        return false

    def compose_choice_additional(self, choice_id, choice_obj):
        """官方数据流：选项效果合成进 choiceAdditional（抓包实证格式
        rewards/costs: [{"id":..., "type":"ITEM", "count":N}]）"""
        choice_additional = {"rewards": [], "costs": []}

        effects = self.parse_choice_effects(choice_id)
        for verb, kind, amount in effects:
            if kind == "battle":
                continue  # 战斗触发走状态推进，不走物品
            item_id = self.effect_kind_to_item_id(kind)
            if item_id:
                entry = {"id": item_id, "type": "ITEM", "count": amount}
                if verb == "get":
                    choice_additional["rewards"].append(entry)
                else:
                    choice_additional["costs"].append(entry)

        # 官服：LEAVE 选项强制空效果
        choice_type = choice_obj["type"] if "type" in choice_obj else ""
        if choice_type == "LEAVE":
            choice_additional = {"rewards": [], "costs": []}
        return choice_additional

    def effect_kind_to_item_id(self, kind):
        game_const = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"][
            self.theme_id
        ]["gameConst"]
        m = {
            "gold": "goldItemId",
            "hp": "hpItemId",
            "shield": "shieldItemId",
            "hope": "populationItemId",
        }
        if kind in m:
            key = m[kind]
            return game_const[key] if key in game_const else None
        if kind == "relic":
            return None  # 随机收藏品在结算时现抽
        if kind == "ticket":
            return f"{self.theme_id}_recruit_ticket_special"
        return None

    def evaluate_choice_state(self, choice_id, choice_obj):
        """选项可用性：持有条件不满足 → 0（官服 final1_2=0 实证），否则 1"""
        desc = choice_obj["description"] if "description" in choice_obj else ""
        if not isinstance(desc, str) or not desc:
            return 1
        names = re.findall(r"持有【([^】]+)】", desc)
        for m in re.finditer(r"持有<@ro\d\.get>([^<]+)</>", desc):
            names.append(m.group(1))
        for name in names:
            if not self.relic_owned_by_name(name):
                return 0
        return 1

    def apply_event_battle(self):
        """事件触发战斗：官服格式 {"battle": {"state": 0}}（rogue_3 抓包实证）"""
        player = self.player_data["rlv2"]["current"]["player"]
        player["pending"] = [
            {
                "index": "e_32",
                "type": "BATTLE",
                "content": {"battle": {"state": 0}},
            }
        ]
        player["state"] = "PENDING"

    def apply_fragment_gain(self, count):
        """rogue_4 构想 → 碎片系统"""
        module = self.player_data["rlv2"]["current"]["module"].copy()
        fragment = dict(module.get("fragment") or {})
        fragments = dict(fragment.get("fragments") or {})

        idx = len(fragments) + 1
        for i in range(count):
            key = f"f_{idx + i}"
            fragments[key] = {
                "index": key,
                "id": f"rogue_4_fragment_I_{(i % 3) + 1}",
                "used": false,
                "ts": 1700000000,
                "weight": 3,
                "value": 3,
                "ei": -1,
            }
        fragment["fragments"] = fragments
        module["fragment"] = fragment
        self.player_data["rlv2"]["current"]["module"] = module

    def get_choice_next_scene_id(self, choice_id):
        """官方场景链：选项的 nextSceneId 指向下一段场景（choices 表）"""
        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]
        choices = roguelike_topic_table["details"][self.theme_id]["choices"]
        if choice_id not in choices:
            return null
        choice_obj = choices[choice_id]
        if "nextSceneId" not in choice_obj:
            return null
        next_scene_id = choice_obj["nextSceneId"]
        if next_scene_id is None:
            return null
        scenes = roguelike_topic_table["details"][self.theme_id]["choiceScenes"]
        if next_scene_id in scenes:
            return next_scene_id
        return null

    def build_scene_pending_obj(self, scene_id, index="e_31"):
        """按场景 ID 构建待办。
        官服语义（抓包实证）：_enter 结尾的是决策页（前缀匹配选项）；
        其余为结果确认页，仅提供 choice_leave（官服 scene_ro5_relic1_1 实证），
        避免同选项在结果页重复结算。"""
        if not scene_id.endswith("_enter"):
            return {
                "index": index,
                "type": "SCENE",
                "content": {
                    "scene": {
                        "id": scene_id,
                        "choices": {"choice_leave": 1},
                        "choiceAdditional": {
                            "choice_leave": {"rewards": [], "costs": []}
                        },
                    }
                },
            }

        scene_prefix = scene_id[len("scene_"):]
        if scene_prefix.endswith("_enter"):
            scene_prefix = scene_prefix[: -len("_enter")]
        choice_prefix = f"choice_{scene_prefix}"

        all_choices = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"][
            self.theme_id
        ]["choices"]

        choices_dict = {}
        choice_additional = {}
        for cid, choice_obj in all_choices:
            if not cid.startswith(choice_prefix):
                continue
            # 排除指向结果页的选项自身（避免自引用循环）
            next_id = (
                choice_obj["nextSceneId"] if "nextSceneId" in choice_obj else None
            )
            if next_id is not None and next_id == scene_id:
                continue
            choice_type = choice_obj["type"] if "type" in choice_obj else ""
            choices_dict[cid] = self.evaluate_choice_state(cid, choice_obj)
            choice_additional[cid] = self.compose_choice_additional(cid, choice_obj)

        return {
            "index": index,
            "type": "SCENE",
            "content": {
                "scene": {
                    "id": scene_id,
                    "choices": choices_dict,
                    "choiceAdditional": choice_additional,
                }
            },
        }

    def get_zone_entrance_pos_from_zone(self, zone_obj):
        """从已持久化的层节点推导入口坐标：优先显式入口节点(type=2^28)，否则取最小 (x, y)。"""
        if zone_obj is None:
            return None
        z_plain = zone_obj.copy() if hasattr(zone_obj, "copy") else zone_obj
        if not isinstance(z_plain, dict):
            return None
        nodes = z_plain.get("nodes") or {}
        if not isinstance(nodes, dict) or not nodes:
            return None
        entry_pool = []
        all_pool = []
        for nd in nodes.values():
            nd_plain = nd.copy() if hasattr(nd, "copy") else nd
            if not isinstance(nd_plain, dict):
                continue
            pos = nd_plain.get("pos")
            pos_plain = pos.copy() if hasattr(pos, "copy") else pos
            if not isinstance(pos_plain, dict) or "x" not in pos_plain or "y" not in pos_plain:
                continue
            coord = (int(pos_plain["x"]), int(pos_plain["y"]))
            all_pool.append(coord)
            if int(nd_plain.get("type") or 0) == 268435456:
                entry_pool.append(coord)
        pool = entry_pool or all_pool
        if not pool:
            return None
        bx, by = min(pool)
        return {"x": bx, "y": by}

    def get_zone_entrance_pos(self, zone_num):
        """层入口坐标：优先读取已持久化目标层 nodes，回退模板最小 (x, y)。"""
        zone_idx = self.get_zone_idx(zone_num)
        try:
            zones_ov = self.player_data["rlv2"]["current"]["map"]["zones"]
            if str(zone_idx) in zones_ov:
                pos = self.get_zone_entrance_pos_from_zone(zones_ov[str(zone_idx)])
                if pos is not None:
                    return pos
        except Exception:
            pass
        template = self.get_template_for_zone(zone_num)
        best = min(template, key=lambda e: (e[1][0], e[1][1]))
        return {"x": best[1][0], "y": best[1][1]}

    @staticmethod
    def make_template_variant(template, mirror_y=True):
        """从官方拓扑生成布局变体：y 轴镜像，节点 id 按新坐标重生成。
        兼容 5 元组（ mixin）与 7 元组（rogue_6）两种条目形状。"""
        if not mirror_y or not template:
            return [tuple(t) for t in template]

        max_y = max(entry[1][1] for entry in template)
        id_map = {}
        staged = []
        for entry in template:
            node_id, pos = entry[0], entry[1]
            new_pos = (pos[0], max_y - pos[1])
            nid = str(new_pos[1]) if new_pos[0] == 0 else f"{new_pos[0]}0{new_pos[1]}"
            id_map[node_id] = nid
            staged.append((nid, new_pos) + tuple(entry[2:]))

        next_idx = 4 if len(template[0]) == 7 else 3
        final = []
        for entry in staged:
            rest = list(entry[2:])
            rest[next_idx - 2 + 2 - 2] = rest[next_idx - 2]
            # 直接按下标处理：rest 中 next 列表位置 = next_idx - 2
            new_next = [id_map.get(n, n) for n in rest[next_idx - 2]]
            rest[next_idx - 2] = new_next
            final.append((entry[0], entry[1]) + tuple(rest))
        return final

    def get_template_for_zone(self, zone_num):
        """层拓扑：偶数层官方原布局，奇数层镜像变体"""
        raise NotImplementedError

    def pick_stage_ids_for_zone(self, stage_id_lst, zone_num):
        """按层分配关卡：优先官服层标记（roN_类型_层_序号 的层号=层-1），类型按层递进"""
        theme_prefix = f"ro{self.get_theme_num_id()}_"
        layer_num = zone_num + 1

        # 官服层标记匹配：roN_x_{layer}_...
        layer_pool = [
            sid
            for sid in stage_id_lst
            if sid.startswith(f"{theme_prefix}")
            and re.match(
                rf"{theme_prefix}[a-z]+_{layer_num}_", sid
            )
        ]
        if not layer_pool:
            # 老命名（rogue_1）或无层标记：回退类型分组
            groups = {"n": [], "e": [], "b": [], "t": [], "c": [], "duel": []}
            for sid in stage_id_lst:
                rest = sid[len(theme_prefix):] if sid.startswith(theme_prefix) else sid
                seg = rest.split("_", 1)[0]
                if seg in groups:
                    groups[seg].append(sid)
            zone_plan = {
                0: ["n"],
                1: ["n", "e"],
                2: ["e", "t", "c"],
                3: ["e", "b"],
                4: ["n", "e"],
                5: ["b"],
            }
            segs = zone_plan.get(zone_num % 4, ["n", "e"])
            for seg in segs:
                layer_pool += groups.get(seg, [])

        random.shuffle(layer_pool)
        count = getattr(self, "STAGES_PER_ZONE", 4)
        picked = layer_pool[:count]
        # 保证混合类型：普通层至少一个普通关卡
        return picked

    RESOURCE_KIND_MAP = {
        "源石锭": "gold",
        "票券": "gold",
        "目标生命值": "hp",
        "目标生命": "hp",
        "生命值": "hp",
        "护盾": "shield",
        "希望": "hope",
        "经验": "exp",
        "收藏品": "relic",
        "随机收藏品": "relic",
        "招募券": "ticket",
        "构想": "fragment",
        "碎片": "fragment",
    }

    def parse_choice_effects(self, choice_id):
        """解析官服选项文案中的 <@roN.get/lose> 效果标签 → [(verb, kind, amount)]"""
        effects = []
        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]
        choices = roguelike_topic_table["details"][self.theme_id]["choices"]
        if choice_id not in choices:
            return effects

        choice_obj = choices[choice_id]
        desc = choice_obj["description"] if "description" in choice_obj else ""
        if not desc:
            return effects

        seen_spans = []
        for m in re.finditer(r"<@ro\d\.(get|lose)>([^<]+)</>([^，。；]*)", desc):
            verb = m.group(1)
            span_text = m.group(2)
            tail = m.group(3).strip()
            seen_spans.append((m.start(), m.end()))

            num_match = re.search(r"\d+", span_text)
            if "所有" in span_text and not tail:
                # 「消耗所有源石锭」：全量语义，结算时按当前金锭扣
                seen_spans.append((m.start(), m.end()))
                effects.append((verb, "gold", "ALL"))
                continue
            if tail:
                amount = int(num_match.group()) if num_match else 1
                resource = tail
            else:
                if not num_match:
                    continue  # 命名实体（如指定收藏品名），无法泛化结算
                amount = int(num_match.group())
                resource = re.sub(r"\d+", "", span_text).strip()

            if "希望" in resource:
                resource = "希望"  # 「N 希望及等量上限」等复合表述按希望结算
            kind = self.RESOURCE_KIND_MAP.get(resource)
            if kind:
                effects.append((verb, kind, amount))

        # 无标签补充扫描：获得招募券 / 获得收藏品 / 获得随机收藏品
        def in_span(pos):
            return any(s <= pos < e for s, e in seen_spans)

        for kw, kind in [("获得招募券", "ticket"), ("获得随机收藏品", "relic"), ("获得收藏品", "relic")]:
            for m in re.finditer(kw, desc):
                if not in_span(m.start()):
                    effects.append(("get", kind, 1))

        # 事件触发战斗（遭遇/进入特殊战斗）
        if re.search(r"(遭遇|进入)[^，。；]*战斗", desc):
            effects.append(("get", "battle", 1))

        return effects

    def apply_resource_change(self, kind, delta):
        """对玩家属性应用资源变动（delta 可负）"""
        cur = self.player_data["rlv2"]["current"]
        player = cur["player"]
        prop = player["property"]

        if delta == "LOSE_ALL" and kind == "gold":
            prop["gold"] = 0
            return

        game_const = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"][
            self.theme_id
        ]["gameConst"]

        if kind == "gold":
            prop["gold"] = max(0, prop["gold"] + delta)
        elif kind == "shield":
            prop["shield"] = max(0, prop["shield"] + delta)
        elif kind == "hope":
            prop["population"]["max"] = max(0, prop["population"]["max"] + delta)
        elif kind == "exp":
            prop["exp"] = max(0, prop["exp"] + delta)
        elif kind == "hp":
            hp = prop["hp"]
            new_val = hp["current"] + delta
            if hp["max"] > 0:
                new_val = min(new_val, hp["max"])
            hp["current"] = max(0, new_val)
        elif kind == "relic":
            if delta > 0:
                for _ in range(delta):
                    self.grant_random_relic()
        elif kind == "fragment":
            if delta > 0:
                self.apply_fragment_gain(delta)
        elif kind == "ticket":
            if delta > 0:
                for _ in range(delta):
                    self.grant_random_ticket()

    def apply_choice_effects(self, choice_id):
        for verb, kind, amount in self.parse_choice_effects(choice_id):
            if kind == "battle":
                if verb == "get":
                    self.apply_event_battle()
                continue
            if kind == "fragment":
                if verb == "get":
                    self.apply_fragment_gain(amount)
                continue
            if amount == "ALL":
                delta = "LOSE_ALL" if verb == "lose" else 0
            else:
                delta = amount if verb == "get" else -amount
            self.apply_resource_change(kind, delta)

    def grant_random_relic(self):
        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]
        relics = roguelike_topic_table["details"][self.theme_id]["relics"]
        if not relics:
            return
        relic_id = random.choice([k for k, v in relics])

        inventory = self.player_data["rlv2"]["current"]["inventory"].copy()
        relic_inv = dict(inventory.get("relic") or {})

        relic_idx = 0
        while f"r_{relic_idx}" in relic_inv:
            relic_idx += 1
        key = f"r_{relic_idx}"

        relic_inv[key] = {
            "index": key,
            "id": relic_id,
            "count": 1,
            "ts": 1700000000,
        }
        inventory["relic"] = relic_inv
        self.player_data["rlv2"]["current"]["inventory"] = inventory

        self.apply_relic_immediate_rewards(relic_id)
        # 链式：immediate 又给了收藏品时会递归——每层独立副本，安全

    def grant_random_ticket(self):
        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]
        tickets = roguelike_topic_table["details"][self.theme_id]["recruitTickets"]
        if not tickets:
            return
        ticket_item_id = random.choice([k for k, v in tickets])

        ticket_id = self.get_next_ticket_id()
        inventory = self.player_data["rlv2"]["current"]["inventory"].copy()
        recruit = dict(inventory.get("recruit") or {})
        recruit[ticket_id] = {
            "index": ticket_id,
            "id": ticket_item_id,
            "state": 0,
            "list": [],
            "result": null,
            "ts": 1700000000,
            "from": "event",
            "mustExtra": 0,
            "needAssist": false,
        }
        inventory["recruit"] = recruit
        self.player_data["rlv2"]["current"]["inventory"] = inventory

    def apply_item_gain(self, item_id, count):
        """按 gameConst 物品 ID 应用资源"""
        game_const = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"][
            self.theme_id
        ]["gameConst"]
        mapping = {
            "goldItemId": "gold",
            "hpItemId": "hp",
            "maxHpItemId": "hpmax",
            "shieldItemId": "shield",
            "populationItemId": "hope",
            "squadCapacityItemId": "capacity",
            "expItemId": "exp",
        }
        cur = self.player_data["rlv2"]["current"]
        prop = cur["player"]["property"]

        for const_key, kind in mapping.items():
            if const_key not in game_const or item_id != game_const[const_key]:
                continue
            if kind == "gold":
                prop["gold"] = max(0, prop["gold"] + count)
            elif kind == "shield":
                prop["shield"] = max(0, prop["shield"] + count)
            elif kind == "hope":
                prop["population"]["max"] = max(
                    0, prop["population"]["max"] + count
                )
            elif kind == "capacity":
                prop["capacity"] = max(0, prop["capacity"] + count)
            elif kind == "exp":
                prop["exp"] = max(0, prop["exp"] + count)
            elif kind == "hp":
                hp = prop["hp"]
                new_val = hp["current"] + count
                if hp["max"] > 0:
                    new_val = min(new_val, hp["max"])
                hp["current"] = max(0, new_val)
            elif kind == "hpmax":
                hp = prop["hp"]
                hp["max"] = max(0, hp["max"] + count)
                if count > 0:
                    hp["current"] = hp["current"] + count
            return

    def apply_relic_immediate_rewards(self, relic_id):
        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]
        relics_table = roguelike_topic_table["details"][self.theme_id]["relics"]
        if relic_id not in relics_table:
            return
        relic_obj = relics_table[relic_id]
        relic_buffs = relic_obj["buffs"].copy() if "buffs" in relic_obj else []
        for buff in relic_buffs:
            if buff["key"] != "immediate_reward":
                continue
            item_id = null
            count = 1
            for bb in buff.get("blackboard") or []:
                if bb["key"] == "id":
                    item_id = bb["valueStr"] if bb.get("valueStr") is not None else item_id
                elif bb["key"] == "count":
                    count = int(bb["value"] or 1)
            if item_id is not null:
                self.apply_item_gain(item_id, count)

    def get_owned_relic_battle_buffs(self):
        """收集已持有收藏品的战斗增益（官服语义：持有收藏品的 buffs 全量原样下发）。

        capture_r4/r5deep 实证：官服 unKeepBuff 含持有收藏品的 char_attribute_mul、
        immediate_reward、up_reward、battle_extra_drop 等全部类型条目（wire 上剥掉
        null/0 默认值），非战斗类 key 由客户端战斗引擎忽略，不会重复结算。
        """
        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]
        relics_table = roguelike_topic_table["details"][self.theme_id]["relics"]
        buff_lst = []
        inventory = self.player_data["rlv2"]["current"]["inventory"].copy()
        for relic_key, relic_obj in (inventory.get("relic") or {}).items():
            rid = relic_obj["id"]
            if rid not in relics_table:
                continue
            relic_def = relics_table[rid]
            relic_buffs = relic_def["buffs"].copy() if "buffs" in relic_def else []
            buff_lst += relic_buffs
        return buff_lst

    def apply_battle_extra_rewards(self):
        """战后追加：持有收藏品的 battle_extra_reward 直接入账"""
        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]
        relics_table = roguelike_topic_table["details"][self.theme_id]["relics"]
        inventory = self.player_data["rlv2"]["current"]["inventory"].copy()
        for relic_key, relic_obj in (inventory.get("relic") or {}).items():
            rid = relic_obj["id"]
            if rid not in relics_table:
                continue
            relic_def = relics_table[rid]
            relic_buffs = relic_def["buffs"].copy() if "buffs" in relic_def else []
            for buff in relic_buffs:
                if buff["key"] != "battle_extra_reward":
                    continue
                item_id = null
                count = 1
                for bb in buff.get("blackboard") or []:
                    if bb["key"] == "id":
                        item_id = bb["valueStr"] if bb.get("valueStr") is not None else item_id
                    elif bb["key"] == "count":
                        count = int(bb["value"] or 1)
                if item_id is not null:
                    self.apply_item_gain(item_id, count)

    def get_cursor_node_obj(self):
        cursor_obj = self.player_data["rlv2"]["current"]["player"]["cursor"]

        node_idx = self.get_node_idx(
            cursor_obj["position"]["x"], cursor_obj["position"]["y"]
        )

        zone_idx = cursor_obj["zone"]

        return self.player_data["rlv2"]["current"]["map"]["zones"][str(zone_idx)][
            "nodes"
        ][node_idx]

    def get_current_node_type_int(self):
        cursor_obj = self.player_data["rlv2"]["current"]["player"]["cursor"]

        node_pos_x = cursor_obj["position"]["x"]
        node_pos_y = cursor_obj["position"]["y"]

        node_idx = self.get_node_idx(node_pos_x, node_pos_y)

        zone_idx = cursor_obj["zone"]

        nodes = self.player_data["rlv2"]["current"]["map"]["zones"][str(zone_idx)][
            "nodes"
        ]
        if node_idx not in nodes:
            return -1

        return nodes[node_idx]["type"]

    def move_to_shop(self):
        good_lst = self.get_good_lst()

        self.player_data["rlv2"]["current"]["player"]["state"] = "PENDING"
        shop_pending_type = "SHOP" if self.theme_id == "rogue_1" else "BATTLE_SHOP"
        self.player_data["rlv2"]["current"]["player"]["pending"] = [
            {
                "index": "e_3",
                "type": shop_pending_type,
                "content": {
                    "shop": {
                        "bank": {
                            "open": true,
                            "canPut": true,
                            "canWithdraw": true,
                            "withdraw": 0,
                            "cost": 1,
                        },
                        "id": "zone_1_shop",
                        "goods": good_lst,
                        "_done": false,
                    }
                },
            }
        ]

    def get_theme_num_id(self):
        return int(self.theme_id.rpartition("_")[-1])

    def move_to_duel(self):
        theme_num_id = self.get_theme_num_id()

        self.player_data["rlv2"]["current"]["player"]["state"] = "PENDING"
        self.player_data["rlv2"]["current"]["player"]["pending"] = [
            {
                "index": "e_7",
                "type": "SCENE",
                "content": {
                    "scene": {
                        "id": f"scene_ro{theme_num_id}_sala1_enter",
                        "choices": {
                            f"choice_ro{theme_num_id}_sala1_1": 1,
                        },
                        "choiceAdditional": {
                            f"choice_ro{theme_num_id}_sala1_1": {
                                "rewards": [],
                                "costs": [],
                            },
                        },
                    }
                },
            }
        ]

    def get_node_content_kind(self):
        return None

    def rlv2_moveTo(self):
        self._advanced_on_move_to = False
        cursor_pos = self.request_json.get("to")
        if (
            not isinstance(cursor_pos, dict)
            or "x" not in cursor_pos
            or "y" not in cursor_pos
            or isinstance(cursor_pos["x"], bool)
            or isinstance(cursor_pos["y"], bool)
            or not isinstance(cursor_pos["x"], int)
            or not isinstance(cursor_pos["y"], int)
        ):
            raise HTTPException(status_code=400, detail="Invalid moveTo target position")
        self.player_data["rlv2"]["current"]["player"]["cursor"]["position"] = cursor_pos
        try:
            from ..admin import studio_director

            studio_director.clear_node_custom_level(self.player_data)
        except Exception:
            pass

        raw_kind = self.get_node_content_kind()
        content_kind, _ = _split_template_content(raw_kind)
        if content_kind == "SHOP":
            self.move_to_shop()
            return
        if content_kind == "FINAL":
            self.push_final_scene()
            return
        if content_kind == "PORTAL":
            if hasattr(self, "push_portal_scene"):
                self.push_portal_scene()
            else:
                self.push_final_scene()
            return
        if content_kind == "SCENE":
            self.push_event_scene()
            return
        if content_kind == "TREASURE":
            self.grant_random_relic()
            try:
                from ..admin import studio_director

                studio_director.apply_node_custom_rewards_on_move_to(
                    self.player_data, self.theme_id
                )
            except Exception:
                pass
            zone_idx = self.player_data["rlv2"]["current"]["player"]["cursor"]["zone"]
            node_idx = self.get_node_idx(cursor_pos["x"], cursor_pos["y"])
            _, cur_node = _find_persisted_zone_and_node(
                self.player_data, zone_idx, node_idx, cursor_pos
            )
            has_node_story = bool(cur_node and cur_node.get("_studio_story_id"))
            if (
                not has_node_story
                and cur_node is not None
                and (cur_node.get("zone_end") or cur_node.get("_studio_clear_on_win"))
            ):
                self.leave_node()
                self._advanced_on_move_to = True
            elif not has_node_story:
                _invoke_director_triggers(
                    self.player_data,
                    "node_complete",
                    {
                        "zone": int(zone_idx),
                        "node_id": str((cur_node or {}).get("index") or node_idx),
                        "stage_id": str((cur_node or {}).get("stage") or ""),
                        "node_type": (cur_node or {}).get("type", 64),
                    },
                )
            return

        node_type_int = self.get_current_node_type_int()
        if node_type_int == self.get_node_type_int(self.theme_id, self.NodeType.SHOP):
            self.move_to_shop()
        elif node_type_int == self.get_node_type_int(self.theme_id, self.NodeType.DUEL):
            self.move_to_duel()

    def compose_choice_extra_pendings(self, scene_id, choice_id):
        # 主题钩子：场景选项可附加额外待办（如界园铜钱投签），默认无
        return []

    def apply_copper_token(self, item_id, cnt):
        # 主题钩子：change_copper 物品结算（界园=换签机会），其他主题无此机制
        pass

    def apply_scrap_gain(self, item_id, cnt):
        # 主题钩子：SCRAP 物品入账（rogue_6 废品系统），其他主题无此机制
        pass

    def _apply_dice_reward_item(self, item_id, count):
        """骰子结果 reward 物品入账（rogue_2 抓包：result.reward 带 ITEM 类型收藏品）"""
        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]
        detail_obj = roguelike_topic_table["details"][self.theme_id]
        items = detail_obj["items"]
        item_type = items[item_id]["type"] if item_id in items else None
        if item_type == "RELIC":
            inventory = self.player_data["rlv2"]["current"]["inventory"].copy()
            relic_inv = dict(inventory.get("relic") or {})
            relic_id = self.get_next_relic_id()
            relic_inv[relic_id] = {
                "index": relic_id,
                "id": item_id,
                "count": count,
                "ts": 1700000000,
            }
            inventory["relic"] = relic_inv
            self.player_data["rlv2"]["current"]["inventory"] = inventory
            self.apply_relic_immediate_rewards(item_id)
        elif item_type == "RECRUIT_TICKET":
            ticket_id = self.get_next_ticket_id()
            self.player_data["rlv2"]["current"]["inventory"]["recruit"][
                ticket_id
            ] = {
                "index": ticket_id,
                "id": item_id,
                "state": 0,
                "list": [],
                "result": null,
                "ts": 1700000000,
                "from": "dice",
                "mustExtra": 0,
                "needAssist": false,
            }
        elif item_type == "SCRAP":
            self.apply_scrap_gain(item_id, count)
        else:
            self.apply_item_gain(item_id, count)

    def rlv2_diceChoice(self):
        """官服语义（rogue_2 capture_new 实证）：骰子结果由服务端预投并随待办下发
        （result 已含 reward/mutation），diceChoice 仅确认——结算预投结果并关待办。
        choice=REROLL 时重投：消耗 1 骰子点，旧结果进 _history，rerollCount-1。"""
        player = self.player_data["rlv2"]["current"]["player"]
        pending_plain = player["pending"].copy()
        if not pending_plain or pending_plain[0]["type"] != "DICE":
            self.response["result"] = 1
            return
        if self.request_json.get("choice") == "REROLL":
            self.reroll_dice_pending()
            return
        dice_obj = dict(pending_plain[0]["content"]["dice"])
        result = dict(dice_obj.get("result") or {})
        for item_obj in result.get("reward") or []:
            self._apply_dice_reward_item(
                item_obj["id"], int(item_obj.get("count", 1))
            )
        mutation = result.get("mutation")
        if mutation:
            self.apply_dice_mutation(
                mutation["id"], list(mutation.get("chars") or [])
            )
        self.response["result"] = 1
        player["pending"] = []
        game = self.player_data["rlv2"]["current"]["game"]
        has_victory = bool(game is not None and "_studio_victory" in game and game["_studio_victory"])
        if player["state"] != "WAIT_SETTLE" and not has_victory:
            player["state"] = "WAIT_MOVE"

    def apply_dice_mutation(self, mutation_id, char_ids):
        # 主题钩子：骰子突变上身（rogue_2=排异反应写干员 charBuff），其他主题无
        pass

    def reroll_dice_pending(self):
        # 主题钩子：骰子重投（rogue_2 消耗骰子点换新投），其他主题无
        pass

    def rlv2_confirmPredict(self):
        # 官服（capture_new r3）：{} 确认预测待办，落效果后回待移动
        player = self.player_data["rlv2"]["current"]["player"]
        pending_plain = player["pending"].copy()
        if pending_plain and pending_plain[0]["type"] == "PREDICT":
            player["pending"] = []
        player["state"] = "WAIT_MOVE"

    def rlv2_sacrificeChoice(self):
        # 官服（capture_new r2/r4）：{"choice":"r_N"} 献祭指定收藏品槽位
        player = self.player_data["rlv2"]["current"]["player"]
        pending_plain = player["pending"].copy()
        if pending_plain and pending_plain[0]["type"] == "SACRIFICE":
            player["pending"] = []
        player["state"] = "WAIT_MOVE"
        choice_id = self.request_json.get("choice")
        if choice_id and "relic" in "relic":
            relic_overlay = self.player_data["rlv2"]["current"]["inventory"]["relic"]
            if choice_id in relic_overlay:
                # 官服语义：献祭=删除该收藏品（必须经 DeltaJsonDeleteOp 登记，键级合并陷阱）
                relic_overlay[choice_id] = DeltaJsonDeleteOp
        self.response["result"] = 1

    def rlv2_expeditionChoice(self):
        # 官服（capture_new）：{"choice":"N","leave":0} 远征选项；leave=1 仅离开
        player = self.player_data["rlv2"]["current"]["player"]
        pending_plain = player["pending"].copy()
        if pending_plain and pending_plain[0]["type"] == "EXPEDITION":
            player["pending"] = []
        player["state"] = "WAIT_MOVE"
        if not self.request_json.get("leave"):
            self.grant_random_relic()
        self.response["result"] = 1

    def next_pending_index(self):
        # 官服 e_N 全局递增；同一响应内多个待办不能撞号
        player = self.player_data["rlv2"]["current"]["player"]
        mx = 0
        for p in player["pending"].copy():
            m = re.match(r"e_(\d+)", str(p.get("index", "")))
            if m:
                mx = max(mx, int(m.group(1)))
        return f"e_{mx + 1}"

    def rlv2_selectChoice(self):
        player = self.player_data["rlv2"]["current"]["player"]
        pending_plain = player["pending"].copy()

        # 开局支援三选一（rogue_2 GAME_INIT_SUPPORT）：按选项文案结算后关闭
        if pending_plain and pending_plain[0]["type"] == "GAME_INIT_SUPPORT":
            self.apply_choice_effects(self.request_json.get("choice"))
            player["pending"] = []
            player["state"] = "WAIT_MOVE"
            return

        # 场景（事件/出口）选项：按场景选项状态推进或关闭
        if pending_plain and pending_plain[0]["type"] == "SCENE":
            scene_obj = pending_plain[0]["content"]["scene"]
            choice_id = self.request_json["choice"]

            # 官方数据流：按 choiceAdditional 结算（抓包实证格式）
            ca = scene_obj.get("choiceAdditional") or {}
            eff = (
                ca[choice_id]
                if choice_id in ca
                else {"rewards": [], "costs": []}
            )
            for item_obj in eff.get("costs") or []:
                self.apply_item_gain(item_obj["id"], -int(item_obj.get("count", 1)))
            for item_obj in eff.get("rewards") or []:
                item_id = item_obj["id"]
                cnt = int(item_obj.get("count", 1))
                if item_obj.get("type") == "ITEM" and "change_copper" in item_id:
                    self.apply_copper_token(item_id, cnt)
                elif "relic" in item_id or item_obj.get("type") == "RELIC":
                    # 随机收藏品：现抽并触发立即效果
                    self.grant_random_relic()
                else:
                    self.apply_item_gain(item_id, cnt)
                    if "relic" in item_id:
                        self.apply_relic_immediate_rewards(item_id)

            # 官方场景链：选项可指向下一段场景；主题附加待办（铜钱投签等）一并保留
            # （官服 portal 抓包：pending 同时携带 DRAW_COPPER + SCENE）
            extra_pendings = self.compose_choice_extra_pendings(
                scene_obj["id"], choice_id
            )
            next_scene_id = self.get_choice_next_scene_id(choice_id)
            if next_scene_id is not null:
                player["pending"] = extra_pendings + [
                    self.build_scene_pending_obj(
                        next_scene_id, index=self.next_pending_index()
                    )
                ]
                player["state"] = "PENDING"
                return

            state = scene_obj["choices"].get(choice_id, 0)

            player["pending"] = extra_pendings
            player["state"] = "PENDING" if extra_pendings else "WAIT_MOVE"
            self.leave_node()
            # 官服（capture_new）：献祭/远征类事件选项后推系统待办
            for marker, ptype, content in (
                ("sacrifice", "SACRIFICE", {"sacrifice": {"type": "RELIC"}}),
                ("expedition", "EXPEDITION", {"expedition": {}}),
            ):
                if marker in str(choice_id):
                    player["pending"] = [
                        {
                            "index": self.next_pending_index(),
                            "type": ptype,
                            "content": content,
                        }
                    ]
                    player["state"] = "PENDING"
                    break
            return

        player["pending"] = [
            {
                "index": "e_8",
                "type": "BATTLE",
                "content": {
                    "battle": {
                        "state": 0,
                    },
                },
            }
        ]

    def _should_defer_to_studio_endless(self, zone_idx, node_obj) -> bool:
        try:
            from ..admin import studio_roguelike

            return bool(
                studio_roguelike.should_defer_to_studio_endless(
                    self.player_data, int(zone_idx), node_obj
                )
            )
        except Exception:
            return False

    def _handle_studio_clear_run_on_win(self, zone_idx, node_obj) -> bool:
        try:
            if node_obj is None:
                return False
            if isinstance(node_obj, dict):
                if not node_obj.get("_studio_clear_on_win"):
                    return False
            else:
                if (
                    "_studio_clear_on_win" not in node_obj
                    or not node_obj["_studio_clear_on_win"]
                ):
                    return False
            from ..admin import studio_director

            return bool(
                studio_director.handle_clear_run_on_win(
                    self.player_data, int(zone_idx), node_obj
                )
            )
        except Exception:
            return False

    def _notify_leave_node_triggers(self, orig_zone_idx, node_obj, new_zone_idx=None):
        try:
            nd_plain = node_obj.copy() if hasattr(node_obj, "copy") else (node_obj or {})
            if not isinstance(nd_plain, dict):
                nd_plain = {}
            if not getattr(self, "_leaving_from_battle", False):
                _invoke_director_triggers(
                    self.player_data,
                    "node_complete",
                    {
                        "zone": int(orig_zone_idx),
                        "node_id": str(nd_plain.get("index") or ""),
                        "stage_id": str(nd_plain.get("stage") or ""),
                        "node_type": nd_plain.get("type"),
                    },
                )
            if new_zone_idx is not None and int(new_zone_idx) != int(orig_zone_idx):
                _check_and_fire_enter_zone(self.player_data, int(orig_zone_idx))
        except Exception:
            pass

    def leave_node(self):
        orig_zone_idx = self.player_data["rlv2"]["current"]["player"]["cursor"]["zone"]
        zone_idx = orig_zone_idx
        cursor_pos = self.player_data["rlv2"]["current"]["player"]["cursor"][
            "position"
        ].copy()

        node_pos_x, node_pos_y = cursor_pos["x"], cursor_pos["y"]
        node_idx = self.get_node_idx(node_pos_x, node_pos_y)
        node_obj = self.player_data["rlv2"]["current"]["map"]["zones"][str(zone_idx)][
            "nodes"
        ][node_idx]

        if self._handle_studio_clear_run_on_win(zone_idx, node_obj):
            return

        new_zone_idx = None
        if "zone_end" in node_obj:
            zone_idx += 1
            if str(zone_idx) not in self.player_data["rlv2"]["current"]["map"]["zones"]:
                zone_idx = self.get_zone_idx(0)
            self.player_data["rlv2"]["current"]["player"]["cursor"]["zone"] = zone_idx
            self.player_data["rlv2"]["current"]["player"]["cursor"]["position"] = null
            new_zone_idx = zone_idx
        else:
            self.player_data["rlv2"]["current"]["player"]["cursor"]["position"] = {
                "x": 0,
                "y": 0,
            }
        self._notify_leave_node_triggers(orig_zone_idx, node_obj, new_zone_idx)

    def get_next_relic_id(self):
        relic_idx = 0
        while True:
            relic_id = f"r_{relic_idx}"
            if (
                relic_id
                not in self.player_data["rlv2"]["current"]["inventory"]["relic"]
            ):
                break
            relic_idx += 1
        return relic_id

    def get_next_ticket_id(self):
        ticket_idx = 1
        while True:
            ticket_id = f"t_{ticket_idx}"
            if (
                ticket_id
                not in self.player_data["rlv2"]["current"]["inventory"]["recruit"]
            ):
                break
            ticket_idx += 1
        return ticket_id

    def get_ticket_info(self, ticket_item_id):
        sp_suffix = "_sp"
        if ticket_item_id.endswith(sp_suffix):
            upgrade_limited = False
            ticket_item_id = ticket_item_id[: -len(sp_suffix)]
        else:
            upgrade_limited = True
        profession = ticket_item_id.rpartition("_")[-1].upper()
        return profession, upgrade_limited

    def get_degraded_char_max_level(self, char_id):
        character_table = const_json_loader[CHARACTER_TABLE]

        char_rarity = character_table[char_id]["rarity"]

        if char_rarity == "TIER_6":
            return 80

        if char_rarity == "TIER_5":
            return 70

        return 60

    def degrade_char_obj_if_necessary(self, char_obj):
        if char_obj["evolvePhase"] < 2:
            return

        char_obj["evolvePhase"] = 1

        char_id = char_obj["charId"]
        degraded_char_max_level = self.get_degraded_char_max_level(char_id)
        char_obj["level"] = degraded_char_max_level

        if "tmpl" in char_obj:
            for tmpl_id in char_obj["tmpl"]:
                tmpl_obj = char_obj["tmpl"][tmpl_id]
                if tmpl_obj["defaultSkillIndex"] == 2:
                    tmpl_obj["defaultSkillIndex"] = 1
                if len(tmpl_obj["skills"]) == 3:
                    tmpl_obj["skills"][2]["unlock"] = 0
                for skill_obj in tmpl_obj["skills"]:
                    skill_obj["specializeLevel"] = 0
        else:
            if char_obj["defaultSkillIndex"] == 2:
                char_obj["defaultSkillIndex"] = 1
            if len(char_obj["skills"]) == 3:
                char_obj["skills"][2]["unlock"] = 0
            for skill_obj in char_obj["skills"]:
                skill_obj["specializeLevel"] = 0

    def get_ticket_char_obj_lst(self, ticket_item_id):
        profession, upgrade_limited = self.get_ticket_info(ticket_item_id)
        ticket_char_obj_lst = []

        if profession not in profession_char_id_lst_dict:
            return ticket_char_obj_lst

        owned_chars_by_id = {}
        troop_chars = self.player_data["troop"]["chars"].copy()
        if isinstance(troop_chars, dict):
            for cobj in troop_chars.values():
                if isinstance(cobj, dict) and cobj.get("charId"):
                    owned_chars_by_id[str(cobj["charId"])] = cobj

        char_idx = 0

        for i, char_id in profession_char_id_lst_dict[profession]:
            raw_char_obj = owned_chars_by_id.get(char_id)
            if raw_char_obj is None:
                continue
            char_obj = deepcopy(raw_char_obj)

            if upgrade_limited:
                self.degrade_char_obj_if_necessary(char_obj)

            char_obj.update(
                {
                    "type": "NORMAL",
                    "upgradeLimited": upgrade_limited,
                    "upgradePhase": int(not upgrade_limited),
                    "isUpgrade": false,
                    "isCure": false,
                    "population": 0,
                    "charBuff": [],
                    "troopInstId": "0",
                }
            )

            if "tmpl" in char_obj:
                for tmpl_id in char_obj["tmpl"]:
                    dup_char_obj = deepcopy(char_obj)
                    dup_char_obj["currentTmpl"] = tmpl_id

                    dup_char_obj["instId"] = str(char_idx)
                    ticket_char_obj_lst.append(dup_char_obj)
                    char_idx += 1
            else:
                char_obj["instId"] = str(char_idx)
                ticket_char_obj_lst.append(char_obj)
                char_idx += 1

        return ticket_char_obj_lst

    def get_shop_pending(self):
        # 买招募券会在队首插入 RECRUIT 任务，商店 pending 不一定是 [0]，按类型定位
        # .copy() 返回合并后的纯 python 对象，规避 ConstJson/OverlayJson 包装
        pending_plain = self.player_data["rlv2"]["current"]["player"]["pending"].copy()
        for pending_obj in pending_plain:
            if pending_obj["type"] in ("SHOP", "BATTLE_SHOP"):
                return pending_obj
        return null

    def rlv2_shopAction(self):
        if self.request_json["leave"]:
            self.player_data["rlv2"]["current"]["player"]["state"] = "WAIT_MOVE"
            self.player_data["rlv2"]["current"]["player"]["pending"] = []

            self.leave_node()
            return

        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]

        gold_id = roguelike_topic_table["details"][self.theme_id]["gameConst"][
            "goldItemId"
        ]
        prop = self.player_data["rlv2"]["current"]["player"]["property"]

        shop_pending = self.get_shop_pending()
        if shop_pending is null:
            return

        sold_idx_lst = []

        for raw_good_idx in self.request_json.get("buy") or []:
            try:
                good_idx = int(raw_good_idx)
            except (TypeError, ValueError):
                continue
            shop_pending = self.get_shop_pending()
            if shop_pending is null:
                break
            goods_lst = shop_pending["content"]["shop"]["goods"]
            if good_idx < 0 or good_idx >= len(goods_lst):
                continue

            good_obj = goods_lst[good_idx]

            if "_sold" in good_obj and good_obj["_sold"]:
                continue

            price_id = good_obj["priceId"]
            price_count = good_obj["priceCount"]
            if price_id == gold_id and price_count > 0:
                if prop["gold"] < price_count:
                    continue

            sold_idx_lst.append(good_idx)

            if not self.mark_shop_goods_sold(sold_idx_lst):
                sold_idx_lst.pop()
                continue

            if price_id == gold_id and price_count > 0:
                prop["gold"] -= price_count

            good_id = good_obj["itemId"]

            good_type = roguelike_topic_table["details"][self.theme_id]["items"][
                good_id
            ]["type"]
            if good_type == "RECRUIT_TICKET":
                ticket_id = self.get_next_ticket_id()

                ticket_char_obj_lst = self.get_ticket_char_obj_lst(good_id)

                self.player_data["rlv2"]["current"]["inventory"]["recruit"][
                    ticket_id
                ] = {
                    "index": ticket_id,
                    "id": good_id,
                    "state": 1,
                    "list": ticket_char_obj_lst,
                    "result": null,
                    "ts": 1700000000,
                    "from": "shop",
                    "mustExtra": 0,
                    "needAssist": false,
                }

                pending_lst = self.player_data["rlv2"]["current"]["player"][
                    "pending"
                ].copy()

                pending_lst.insert(
                    0,
                    {
                        "index": "e_6",
                        "type": "RECRUIT",
                        "content": {"recruit": {"ticket": ticket_id}},
                    },
                )

                self.player_data["rlv2"]["current"]["player"]["pending"] = pending_lst
            elif good_type == "RELIC":
                inventory = self.player_data["rlv2"]["current"]["inventory"].copy()
                relic_inv = dict(inventory.get("relic") or {})
                relic_id = self.get_next_relic_id()
                relic_inv[relic_id] = {
                    "index": relic_id,
                    "id": good_id,
                    "count": 1,
                    "ts": 1700000000,
                }
                inventory["relic"] = relic_inv
                self.player_data["rlv2"]["current"]["inventory"] = inventory
                self.apply_relic_immediate_rewards(good_id)

            elif good_type == "ACTIVE_TOOL":
                self.player_data["rlv2"]["current"]["inventory"]["trap"] = {
                    "index": good_id,
                    "id": good_id,
                    "count": 1,
                    "ts": 1700000000,
                }

    def write_shop_pending(self, goods, refresh_cnt=None):
        # pending 树深层为只读包装视图，这里用 .copy() 导出纯对象、
        # 整体重建 pending 列表后写回
        player = self.player_data["rlv2"]["current"]["player"]

        pending_plain = player["pending"].copy()

        shop_pending_idx = None
        for i, pending_obj in enumerate(pending_plain):
            if pending_obj.get("type") in ("SHOP", "BATTLE_SHOP"):
                shop_pending_idx = i
                break
        if shop_pending_idx is None:
            return False

        shop_src = pending_plain[shop_pending_idx]["content"]["shop"]
        effective_refresh = (
            int(shop_src.get("refreshCnt", 0))
            if refresh_cnt is None
            else int(refresh_cnt)
        )
        new_shop = {
            "bank": dict(shop_src["bank"]),
            "id": shop_src["id"],
            "goods": goods,
            "_done": bool(shop_src["_done"]),
            "refreshCnt": effective_refresh,
        }
        pending_plain[shop_pending_idx] = {
            "index": pending_plain[shop_pending_idx]["index"],
            "type": pending_plain[shop_pending_idx]["type"],
            "content": {"shop": new_shop},
        }

        player["pending"] = pending_plain
        return True

    def mark_shop_goods_sold(self, sold_idx_lst):
        shop_pending = self.get_shop_pending()
        if shop_pending is null:
            return False
        shop_src = shop_pending["content"]["shop"]
        prev_refresh_cnt = int(shop_src.get("refreshCnt", 0))

        new_goods = []
        for gi, good_obj in enumerate(shop_src["goods"]):
            already_sold = bool(good_obj.get("_sold", False))
            new_goods.append(
                {
                    "index": good_obj["index"],
                    "itemId": good_obj["itemId"],
                    "count": good_obj["count"],
                    "priceId": good_obj["priceId"],
                    "priceCount": good_obj["priceCount"],
                    "origCost": good_obj["origCost"],
                    "displayPriceChg": bool(good_obj["displayPriceChg"]),
                    "_retainDiscount": good_obj["_retainDiscount"],
                    "_sold": true if (already_sold or gi in sold_idx_lst) else false,
                }
            )

        return self.write_shop_pending(new_goods, refresh_cnt=prev_refresh_cnt)

    def rlv2_refreshShop(self):
        player = self.player_data["rlv2"]["current"]["player"]

        shop_pending = self.get_shop_pending()
        if shop_pending is null:
            return

        # 官方规则（PRTS）：首次刷新 4 源石锭，每次 +4，单节点最多 4 次
        refresh_cnt = 0
        if "refreshCnt" in shop_pending["content"]["shop"]:
            refresh_cnt = int(shop_pending["content"]["shop"]["refreshCnt"] or 0)
        if refresh_cnt >= 4:
            return

        refresh_cost = 4 * (refresh_cnt + 1)
        prop = player["property"]
        if prop["gold"] < refresh_cost:
            return

        if self.write_shop_pending(self.get_good_lst(), refresh_cnt + 1):
            prop["gold"] -= refresh_cost

    def rlv2_bankPut(self):
        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]
        bank_max_gold = roguelike_topic_table["details"][self.theme_id]["gameConst"][
            "bankMaxGold"
        ]

        count = 0
        if "count" in self.request_json:
            count = int(self.request_json["count"])

        status = self.player_data["rlv2"]["current"]["player"]["status"]
        prop = self.player_data["rlv2"]["current"]["player"]["property"]

        if count > prop["gold"]:
            count = prop["gold"]
        if status["bankPut"] + count > bank_max_gold:
            count = bank_max_gold - status["bankPut"]
        if count <= 0:
            return

        prop["gold"] -= count
        status["bankPut"] += count

    def rlv2_bankWithdraw(self):
        count = 0
        if "count" in self.request_json:
            count = int(self.request_json["count"])

        status = self.player_data["rlv2"]["current"]["player"]["status"]
        prop = self.player_data["rlv2"]["current"]["player"]["property"]

        if count > status["bankPut"]:
            count = status["bankPut"]
        if count <= 0:
            return

        status["bankPut"] -= count
        prop["gold"] += count

    def get_floor_difficulty(self, mode, mode_grade):
        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]

        floor_difficulty = 0

        for i, difficulty_obj in roguelike_topic_table["details"][self.theme_id][
            "difficulties"
        ]:
            if (
                difficulty_obj["modeDifficulty"] == mode
                and difficulty_obj["grade"] == mode_grade
            ):
                floor_difficulty = difficulty_obj["bossValue"]
                break

        return floor_difficulty

    def get_stage_floor(self, stage_id):
        rlv2_data = const_json_loader[RLV2_DATA]

        if stage_id in rlv2_data["stage_floor"]:
            stage_floor = rlv2_data["stage_floor"][stage_id]
            return stage_floor

        return 5

    def get_stage_buff_lst(self, floor_difficulty):
        stage_id = self.request_json["stageId"]

        stage_floor = self.get_stage_floor(stage_id)

        stage_buff_lst = []

        floor_difficulty_rate = 1 + 0.01 * floor_difficulty

        stage_buff_lst += [
            {
                "key": "zone_into_buff",
                "blackboard": [
                    {"key": "buff", "valueStr": "global_buff_normal"},
                    {"key": "key", "valueStr": "enemy_atk_down"},
                    {"key": "atk", "value": floor_difficulty_rate},
                ],
            },
            {
                "key": "zone_into_buff",
                "blackboard": [
                    {"key": "buff", "valueStr": "global_buff_normal"},
                    {"key": "key", "valueStr": "enemy_max_hp_down"},
                    {"key": "max_hp", "value": floor_difficulty_rate},
                ],
            },
        ]

        for i in range(stage_floor):
            stage_buff_lst += [
                {
                    "key": "global_buff_normal",
                    "blackboard": [
                        {"key": "key", "valueStr": "enemy_atk_down"},
                        {"key": "atk", "value": floor_difficulty_rate},
                    ],
                },
                {
                    "key": "global_buff_normal",
                    "blackboard": [
                        {"key": "key", "valueStr": "enemy_max_hp_down"},
                        {"key": "max_hp", "value": floor_difficulty_rate},
                    ],
                },
            ]
        return stage_buff_lst

    def get_difficulty_buff_lst(self, mode_grade):
        difficulty_buff_lst = []

        if isinstance(mode_grade, bool) or not isinstance(mode_grade, (int, float)):
            return difficulty_buff_lst
        if isinstance(mode_grade, float) and not math.isfinite(mode_grade):
            return difficulty_buff_lst
        target_grade = int(mode_grade)

        rlv2_data = const_json_loader[RLV2_DATA]

        if self.theme_id in rlv2_data["difficulty_buff_lst"]:
            theme_grades = rlv2_data["difficulty_buff_lst"][self.theme_id]
            numeric_grades = []
            for grade_k, _ in theme_grades:
                try:
                    numeric_grades.append(int(grade_k))
                except (TypeError, ValueError):
                    continue
            eligible = [g for g in numeric_grades if g <= target_grade]
            if not eligible:
                return difficulty_buff_lst
            matched_grade = max(eligible)
            matched_obj = theme_grades[str(matched_grade)]
            for i, child_mode_grade in matched_obj["child_mode_grade_lst"]:
                child_key = str(int(child_mode_grade))
                if child_key in theme_grades:
                    difficulty_buff_lst += theme_grades[child_key]["buff_lst"].copy()
            difficulty_buff_lst += matched_obj["buff_lst"].copy()

        return difficulty_buff_lst

    def get_unkeep_buff(self):
        unkeep_buff = []

        mode = self.player_data["rlv2"]["current"]["game"]["mode"]
        mode_grade = self.player_data["rlv2"]["current"]["game"]["modeGrade"]

        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]

        rlv2_data = const_json_loader[RLV2_DATA]

        # 账号级收集进度加成（官服 r1/r4 通关局实证：30×1% 三维 + bp_reward_increase；
        # 官方按收藏图鉴收集度给，本地按满进度近似）
        for attr in ("atk", "def", "max_hp"):
            for _ in range(10):
                unkeep_buff.append(
                    {
                        "key": "char_attribute_mul",
                        "blackboard": [{"key": attr, "value": 0.01}],
                    }
                )
        for _ in range(5):
            unkeep_buff.append(
                {"key": "bp_reward_increase", "blackboard": [{"key": "value", "value": 4}]}
            )

        if self.theme_id in rlv2_data["init_buff_lst"]:
            init_buff_lst = rlv2_data["init_buff_lst"][self.theme_id].copy()
            unkeep_buff += init_buff_lst

        if self.theme_id in rlv2_data["conditional_init_buff_lst"]:
            for src_mode_grade, src_obj in rlv2_data["conditional_init_buff_lst"][
                self.theme_id
            ]:
                if mode_grade >= int(src_mode_grade):
                    conditional_init_buff_lst = src_obj.copy()
                    unkeep_buff += conditional_init_buff_lst

        if self.player_data["rlv2"]["current"]["inventory"]["trap"] is not None:
            active_tool_id = self.player_data["rlv2"]["current"]["inventory"]["trap"][
                "id"
            ]
            active_tool_buff_lst = roguelike_topic_table["details"][self.theme_id][
                "relics"
            ][active_tool_id]["buffs"].copy()
            unkeep_buff += active_tool_buff_lst

        difficulty_buff_lst = self.get_difficulty_buff_lst(mode_grade)
        unkeep_buff += difficulty_buff_lst

        floor_difficulty = self.get_floor_difficulty(mode, mode_grade)
        if floor_difficulty:
            stage_buff_lst = self.get_stage_buff_lst(floor_difficulty)
            unkeep_buff += stage_buff_lst

        return unkeep_buff

    def rlv2_moveAndBattleStart(self):
        self.response.update(
            {
                "battleId": "00000000-0000-0000-0000-000000000000",
            }
        )

        cursor_pos = self.request_json.get("to")
        if cursor_pos is not None:
            if (
                not isinstance(cursor_pos, dict)
                or "x" not in cursor_pos
                or "y" not in cursor_pos
                or isinstance(cursor_pos["x"], bool)
                or isinstance(cursor_pos["y"], bool)
                or not isinstance(cursor_pos["x"], int)
                or not isinstance(cursor_pos["y"], int)
            ):
                raise HTTPException(status_code=400, detail="Invalid battle target position")
            self.player_data["rlv2"]["current"]["player"]["cursor"]["position"] = (
                cursor_pos
            )

        player = self.player_data["rlv2"]["current"]["player"]
        cur_cursor = player["cursor"]
        cur_zone = int(cur_cursor["zone"])
        cur_pos_raw = cur_cursor["position"]
        cur_pos_plain = cur_pos_raw.copy() if hasattr(cur_pos_raw, "copy") else cur_pos_raw
        cur_node_id = (
            self.get_node_idx(cur_pos_plain["x"], cur_pos_plain["y"])
            if isinstance(cur_pos_plain, dict) and "x" in cur_pos_plain and "y" in cur_pos_plain
            else ""
        )
        _, node_plain = _find_persisted_zone_and_node(
            self.player_data, cur_zone, cur_node_id, cur_pos_plain
        )
        node_stage = str((node_plain or {}).get("stage") or "").strip()

        # 主题专属 buff 逻辑（如 rogue_5）依赖请求中的 stageId，
        # gridZone 路径不携带该字段，这里从目标节点自动补齐
        if "stageId" not in self.request_json or not self.request_json["stageId"]:
            self.request_json["stageId"] = node_stage

        # Studio D1/S5: 若当前节点绑定了自定义 S5 关卡，开战前以玩家/对局作用域临时绑定当前节点载体
        try:
            from ..admin import studio_director

            studio_director.clear_node_custom_level(self.player_data)
            level_id = str((node_plain or {}).get("_studio_level_id") or "").strip()
            # 载体必须来自当前节点自身的 stage，避免被请求伪造 stageId 污染其他关卡
            carrier_stage = node_stage
            if level_id and carrier_stage:
                studio_director.prepare_node_custom_level(
                    carrier_stage, level_id, player_data=self.player_data
                )
        except Exception:
            pass

        cur_game = self.player_data["rlv2"]["current"]["game"]
        if cur_game is not None:
            cur_game["_studio_active_battle"] = {
                "zone": cur_zone,
                "node_id": str((node_plain or {}).get("index") or cur_node_id),
                "stage_id": node_stage or str(self.request_json.get("stageId") or ""),
            }
            cur_game["_studio_last_battle_win"] = False
            cur_game["_studio_last_battle_result"] = {
                "win": False,
                "zone": cur_zone,
                "node_id": str((node_plain or {}).get("index") or cur_node_id),
                "consumed": True,
            }
        _record_fought_stage(
            self.player_data, node_stage or str(self.request_json.get("stageId") or "")
        )

        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]

        box_info = {}
        bad_box_id = roguelike_topic_table["details"][self.theme_id]["gameConst"][
            "badBoxTrapId"
        ]
        if bad_box_id is not None:
            box_info[bad_box_id] = 999

        dice_roll_lst = [random.randint(1, 6) for _ in range(99)]

        unkeep_buff = self.get_unkeep_buff()
        unkeep_buff += self.get_owned_relic_battle_buffs()

        self.player_data["rlv2"]["current"]["player"]["state"] = "PENDING"
        self.player_data["rlv2"]["current"]["player"]["pending"] = [
            {
                "index": "e_4",
                "type": "BATTLE",
                "content": {
                    "battle": {
                        "state": 1,
                        "chestCnt": 999,
                        "goldTrapCnt": 999,
                        "diceRoll": dice_roll_lst,
                        "boxInfo": box_info,
                        "tmpChar": [],
                        "sanity": 0,
                        "unKeepBuff": unkeep_buff,
                        "seed": random.randint(1, 0x7FFFFFFF),
                        "enemyHpInfo": {},
                    }
                },
            }
        ]

    def rlv2_battleFinish(self):
        self._battle_processed = False
        self._battle_won = False
        player = self.player_data["rlv2"]["current"]["player"]
        pending_plain = player["pending"].copy()
        has_battle_pending = bool(pending_plain and pending_plain[0].get("type") == "BATTLE")
        cur_game = self.player_data["rlv2"]["current"]["game"]
        active_battle = (
            cur_game["_studio_active_battle"].copy()
            if cur_game is not None
            and "_studio_active_battle" in cur_game
            and cur_game["_studio_active_battle"] is not None
            and hasattr(cur_game["_studio_active_battle"], "copy")
            else (
                dict(cur_game["_studio_active_battle"])
                if cur_game is not None
                and "_studio_active_battle" in cur_game
                and isinstance(cur_game["_studio_active_battle"], dict)
                else None
            )
        )
        if not has_battle_pending and not active_battle:
            return

        cur_zone = int(player["cursor"]["zone"])
        cur_pos_raw = player["cursor"]["position"]
        cur_pos_plain = cur_pos_raw.copy() if hasattr(cur_pos_raw, "copy") else cur_pos_raw
        cur_node_id = (
            self.get_node_idx(cur_pos_plain["x"], cur_pos_plain["y"])
            if isinstance(cur_pos_plain, dict) and "x" in cur_pos_plain and "y" in cur_pos_plain
            else ""
        )
        _, node_plain = _find_persisted_zone_and_node(
            self.player_data, cur_zone, cur_node_id, cur_pos_plain
        )
        resolved_node_id = str((node_plain or {}).get("index") or cur_node_id)
        if active_battle is not None:
            if (
                int(active_battle.get("zone", -1)) != cur_zone
                or str(active_battle.get("node_id") or "") != resolved_node_id
            ):
                return

        self._battle_processed = True
        is_win_flag = _infer_battle_is_win(self.player_data, self.request_json)
        self._battle_won = bool(is_win_flag)

        if cur_game is not None:
            cur_game["_studio_active_battle"] = null
            cur_game["_studio_last_battle_win"] = bool(is_win_flag)
            cur_game["_studio_last_battle_result"] = {
                "win": bool(is_win_flag),
                "zone": cur_zone,
                "node_id": resolved_node_id,
                "consumed": False,
            }

        if not is_win_flag:
            # 显式失败/撤退/无确认胜利结果：不发经验、不发奖励、不触发通关节算
            try:
                from ..admin import studio_director

                studio_director.clear_node_custom_level(self.player_data)
            except Exception:
                pass
            player["pending"] = []
            hp_cur = int(player["property"]["hp"]["current"])
            player["state"] = "WAIT_SETTLE" if hp_cur <= 0 else "WAIT_MOVE"
            return

        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]
        detail_obj = roguelike_topic_table["details"][self.theme_id]

        self.apply_battle_extra_rewards()

        node_type_int = self.get_current_node_type_int()

        exp_gain = 12
        if node_type_int == self.get_node_type_int(
            self.theme_id, self.NodeType.ELITE_BATTLE
        ):
            exp_gain = 24
        elif node_type_int == self.get_node_type_int(
            self.theme_id, self.NodeType.BOSS_BATTLE
        ):
            exp_gain = 36

        prop = player["property"]

        # 官方余数模型：升级消耗累计经验，property.exp 为扣除后的余数
        # （官服实测：一场战斗 earn 12 经验，升 2 级扣 10，property.exp 剩 2）
        prop["exp"] += exp_gain

        population_max_up = 0
        level_table = detail_obj["detailConst"]["playerLevelTable"]
        while str(prop["level"] + 1) in level_table:
            next_level_obj = level_table[str(prop["level"] + 1)]
            if prop["exp"] < next_level_obj["exp"]:
                break
            prop["exp"] -= next_level_obj["exp"]
            prop["level"] += 1
            population_max_up += next_level_obj["populationUp"]
            prop["population"]["max"] += next_level_obj["populationUp"]

        gold_id = detail_obj["gameConst"]["goldItemId"]

        # 战斗奖励为多选一选项组（官服格式），由 chooseBattleReward 应用
        reward_options = [
            {
                "index": 0,
                "items": [{"sub": 0, "id": gold_id, "count": 2}],
                "done": 0,
            },
            {
                "index": 1,
                "items": [{"sub": 0, "id": gold_id, "count": 1}],
                "done": 0,
            },
            {
                "index": 2,
                "items": [{"sub": 0, "id": gold_id, "count": 1}],
                "done": 0,
            },
        ]

        # Studio D1: 节点自定义战斗奖励
        try:
            from ..admin import studio_director

            reward_options = studio_director.apply_node_custom_rewards_on_battle_finish(
                self.player_data, self.theme_id, reward_options, detail_obj
            )
        except Exception:
            pass

        player["pending"] = [
            {
                "index": "e_5",
                "type": "BATTLE_REWARD",
                "content": {
                    "battleReward": {
                        "earn": {
                            "damage": 0,
                            "hp": 0,
                            "shield": 0,
                            "exp": exp_gain,
                            "populationMax": population_max_up,
                            "squadCapacity": 0,
                            "maxHpUp": 0,
                        },
                        "rewards": reward_options,
                        "show": "1",
                        "state": 0,
                        "isPerfect": 1,
                    }
                },
            }
        ]

        _invoke_director_triggers(
            self.player_data,
            "battle_win",
            {
                "zone": cur_zone,
                "node_id": resolved_node_id,
                "stage_id": str((node_plain or {}).get("stage") or ""),
                "node_type": node_type_int,
            },
        )

    def rlv2_chooseBattleReward(self):
        player = self.player_data["rlv2"]["current"]["player"]
        pending_plain = player["pending"].copy()
        if not pending_plain or pending_plain[0]["type"] != "BATTLE_REWARD":
            return

        idx = self.request_json["index"]
        br = pending_plain[0]["content"]["battleReward"]
        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]
        detail_obj = roguelike_topic_table["details"][self.theme_id]

        for group in br["rewards"]:
            if group["index"] != idx or group["done"]:
                continue

            group["done"] = 1
            for item_obj in group["items"]:
                item_id = item_obj["id"]
                count = item_obj.get("count", 1)

                if item_id == detail_obj["gameConst"]["goldItemId"]:
                    player["property"]["gold"] += count
                    continue

                # 官服实证：奖励含 change_copper 物品 = 换签机会（界园推
                # CHANGE_COPPER 待办；其他主题无此机制，钩子为空操作）
                if "change_copper" in item_id:
                    self.apply_copper_token(item_id, count)
                    continue

                items = detail_obj["items"]
                item_type = (
                    items[item_id]["type"] if item_id in items else None
                )
                if item_type == "RELIC":
                    inventory = self.player_data["rlv2"]["current"][
                        "inventory"
                    ].copy()
                    relic_inv = dict(inventory.get("relic") or {})
                    relic_id = self.get_next_relic_id()
                    relic_inv[relic_id] = {
                        "index": relic_id,
                        "id": item_id,
                        "count": count,
                        "ts": 1700000000,
                    }
                    inventory["relic"] = relic_inv
                    self.player_data["rlv2"]["current"]["inventory"] = inventory
                    self.apply_relic_immediate_rewards(item_id)
                elif item_type == "RECRUIT_TICKET":
                    ticket_id = self.get_next_ticket_id()
                    self.player_data["rlv2"]["current"]["inventory"]["recruit"][
                        ticket_id
                    ] = {
                        "index": ticket_id,
                        "id": item_id,
                        "state": 0,
                        "list": [],
                        "result": null,
                        "ts": 1700000000,
                        "from": "battle",
                        "mustExtra": 0,
                        "needAssist": false,
                    }
                elif item_type == "SCRAP":
                    # rogue_6 废品：战斗奖励掉落进 module.scrap.inventory（官服实证）
                    self.apply_scrap_gain(item_id, count)

            # 只应用第一个命中的选项组
            break

        # 界园：奖励换签机会待办入队（与 BATTLE_REWARD 共存，官服 e_37 实证）
        # 注意并入 pending_plain 再回写，否则会被函数末尾的整体赋值冲掉
        change_copper_extra = list(getattr(self, "_pending_change_copper", []))
        self._pending_change_copper = []
        player["pending"] = pending_plain + change_copper_extra

    def rlv2_activeRecruitTicket(self):
        ticket_id = self.request_json.get("id")
        if not isinstance(ticket_id, str) or not ticket_id:
            raise HTTPException(status_code=400, detail="Missing recruit ticket id")
        recruit_inv = self.player_data["rlv2"]["current"]["inventory"]["recruit"]

        if ticket_id not in recruit_inv:
            raise HTTPException(status_code=400, detail=f"Unknown recruit ticket: {ticket_id}")

        ticket_obj = recruit_inv[ticket_id]
        if ticket_obj["state"] != 0:
            return

        ticket_obj["list"] = self.get_ticket_char_obj_lst(ticket_obj["id"])
        ticket_obj["state"] = 1

    def rlv2_finishBattleReward(self):
        self._reward_finished = False
        player = self.player_data["rlv2"]["current"]["player"]
        pending_plain = player["pending"].copy()
        if not any(
            isinstance(p, dict) and p.get("type") == "BATTLE_REWARD"
            for p in pending_plain
        ):
            return
        remaining_pending = [
            p for p in pending_plain if not (isinstance(p, dict) and p.get("type") == "BATTLE_REWARD")
        ]
        player["pending"] = remaining_pending
        player["state"] = "PENDING" if remaining_pending else "WAIT_MOVE"
        self._reward_finished = True
        try:
            from ..admin import studio_director

            studio_director.clear_node_custom_level(self.player_data)
        except Exception:
            pass

        self._leaving_from_battle = True
        try:
            self.leave_node()
        finally:
            self._leaving_from_battle = False

    def get_next_char_inst_id(self):
        char_inst_id = 1

        while True:
            if (
                str(char_inst_id)
                not in self.player_data["rlv2"]["current"]["troop"]["chars"]
            ):
                break
            char_inst_id += 1

        return str(char_inst_id)

    def rlv2_recruitChar(self):
        ticket_id = self.request_json.get("ticketIndex")
        raw_opt = self.request_json.get("optionId")
        if not isinstance(ticket_id, str) or not ticket_id:
            raise HTTPException(status_code=400, detail="Missing ticketIndex")
        if isinstance(raw_opt, bool):
            raise HTTPException(status_code=400, detail="Invalid optionId")
        try:
            char_idx = int(raw_opt)
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail="Invalid optionId") from exc

        recruit_inv = self.player_data["rlv2"]["current"]["inventory"]["recruit"]
        if ticket_id not in recruit_inv:
            raise HTTPException(status_code=400, detail=f"Unknown recruit ticket: {ticket_id}")
        ticket_ov = recruit_inv[ticket_id]
        if ticket_ov["state"] != 1:
            raise HTTPException(status_code=400, detail=f"Recruit ticket {ticket_id} is not active")
        options_list = ticket_ov["list"].copy()
        if not isinstance(options_list, list) or char_idx < 0 or char_idx >= len(options_list):
            raise HTTPException(status_code=400, detail=f"Invalid recruit optionId: {char_idx}")

        char_obj = deepcopy(options_list[char_idx])

        self.player_data["rlv2"]["current"]["inventory"]["recruit"][ticket_id][
            "state"
        ] = 2
        self.player_data["rlv2"]["current"]["inventory"]["recruit"][ticket_id][
            "list"
        ] = []
        self.player_data["rlv2"]["current"]["inventory"]["recruit"][ticket_id][
            "result"
        ] = char_obj

        char_inst_id = self.get_next_char_inst_id()
        self.player_data["rlv2"]["current"]["troop"]["chars"][char_inst_id] = char_obj

        # 招募占用人口（官服：开局券 +2，商店券 +1，临时招募 FREE 0 人口）
        ticket_src = self.player_data["rlv2"]["current"]["inventory"]["recruit"][
            ticket_id
        ]
        ticket_from = ticket_src["from"] if "from" in ticket_src else ""
        if char_obj.get("type") == "FREE":
            population_cost = 0
        else:
            population_cost = 2 if ticket_from == "initial" else 1

        # 持有收藏品的 recruit_cost 效果（按稀有度/职业减免，官服结构）
        character_table = const_json_loader[CHARACTER_TABLE]
        char_rarity = character_table[char_obj["charId"]]["rarity"]
        char_profession = character_table[char_obj["charId"]]["profession"]

        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]
        relics_table = roguelike_topic_table["details"][self.theme_id]["relics"]
        inventory_now = self.player_data["rlv2"]["current"]["inventory"].copy()
        for k, ro in (inventory_now.get("relic") or {}).items():
            rid = ro["id"]
            if rid not in relics_table:
                continue
            relic_buffs = relics_table[rid]["buffs"].copy() if "buffs" in relics_table[rid] else []
            for buff in relic_buffs:
                if buff["key"] != "recruit_cost":
                    continue
                bb_rarity = null
                bb_prof = null
                bb_delta = 0
                for bb in buff.get("blackboard") or []:
                    if bb["key"] == "rarity":
                        bb_rarity = bb["valueStr"]
                    elif bb["key"] == "profession":
                        bb_prof = bb["valueStr"]
                    elif bb["key"] == "delta":
                        bb_delta = int(bb["value"] or 0)
                if bb_rarity and char_rarity not in str(bb_rarity).split(","):
                    continue
                if bb_prof and char_profession not in str(bb_prof).split(","):
                    continue
                population_cost = max(0, population_cost + bb_delta)

        self.player_data["rlv2"]["current"]["player"]["property"]["population"][
            "cost"
        ] += population_cost
        self.player_data["rlv2"]["current"]["troop"]["chars"][char_inst_id][
            "instId"
        ] = char_inst_id

        pending_lst = self.player_data["rlv2"]["current"]["player"]["pending"].copy()
        pop_idx = next(
            (
                i
                for i, p in enumerate(pending_lst)
                if isinstance(p, dict)
                and p.get("type") == "RECRUIT"
                and (p.get("content") or {}).get("recruit", {}).get("ticket") == ticket_id
            ),
            None,
        )
        if pop_idx is None and pending_lst and pending_lst[0].get("type") == "RECRUIT":
            pop_idx = 0
        if pop_idx is not None:
            pending_lst.pop(pop_idx)
        self.player_data["rlv2"]["current"]["player"]["pending"] = pending_lst

        self.response.update({"chars": [char_obj]})

    def rlv2_closeRecruitTicket(self):
        ticket_id = self.request_json.get("id")
        if not isinstance(ticket_id, str) or not ticket_id:
            raise HTTPException(status_code=400, detail="Missing recruit ticket id")
        recruit_inv = self.player_data["rlv2"]["current"]["inventory"]["recruit"]
        if ticket_id not in recruit_inv:
            raise HTTPException(status_code=400, detail=f"Unknown recruit ticket: {ticket_id}")
        ticket_ov = recruit_inv[ticket_id]
        if ticket_ov["state"] == 2:
            raise HTTPException(status_code=400, detail=f"Recruit ticket {ticket_id} already closed")

        ticket_ov["state"] = 2
        ticket_ov["list"] = []

        pending_lst = self.player_data["rlv2"]["current"]["player"]["pending"].copy()
        pop_idx = next(
            (
                i
                for i, p in enumerate(pending_lst)
                if isinstance(p, dict)
                and p.get("type") == "RECRUIT"
                and (p.get("content") or {}).get("recruit", {}).get("ticket") == ticket_id
            ),
            None,
        )
        if pop_idx is not None:
            pending_lst.pop(pop_idx)
            self.player_data["rlv2"]["current"]["player"]["pending"] = pending_lst

    def convert_gridZone_req(self):
        route = self.request_json.get("route")
        if not isinstance(route, list) or not route or not all(isinstance(n, str) and n for n in route):
            raise HTTPException(status_code=400, detail="Invalid or empty gridZone route")
        node_id = route[-1]

        zone_idx = self.player_data["rlv2"]["current"]["player"]["cursor"]["zone"]
        zones_ov = self.player_data["rlv2"]["current"]["map"]["zones"]
        if str(zone_idx) not in zones_ov:
            raise HTTPException(status_code=400, detail=f"Zone {zone_idx} not found")
        nodes_ov = zones_ov[str(zone_idx)]["nodes"]
        for step_id in route:
            if step_id not in nodes_ov:
                raise HTTPException(status_code=400, detail=f"Unknown gridZone node: {step_id}")
        node_obj = nodes_ov[node_id]

        node_pos_x = node_obj["pos"]["x"]
        node_pos_y = node_obj["pos"]["y"]

        self.request_json["to"] = {
            "x": node_pos_x,
            "y": node_pos_y,
        }

    def rlv2_gridZone_moveAndBattleStart(self):
        self.convert_gridZone_req()
        route = self.request_json["route"]
        self.consume_grid_steps(max(1, len(route) - 1))

        self.rlv2_moveAndBattleStart()

    def rlv2_gridZone_moveTo(self):
        self.convert_gridZone_req()
        route = self.request_json["route"]
        self.consume_grid_steps(max(1, len(route) - 1))

        self.rlv2_moveTo()


class Rlv2GridTemplateMixin:
    # 老主题（1~3）通用官方网格拓扑实现（拓扑来自官服抓包 official_maps/）
    ZONE_TEMPLATES = {}
    GRID_TOTAL_ZONES = 4
    STAGES_PER_ZONE = 6
    ZONE_ID_MAP = {}
    OFFICIAL_STAGES = {}

    def get_template_stage_ids(self, zone_num):
        stage_id_lst = []
        for stage_id, stage_obj in const_json_loader[ROGUELIKE_TOPIC_TABLE][
            "details"
        ][self.theme_id]["stages"]:
            stage_id_lst.append(stage_id)
        random.shuffle(stage_id_lst)
        return self.pick_stage_ids_for_zone(stage_id_lst, zone_num)

    def get_template_for_zone(self, zone_num):
        base = self.ZONE_TEMPLATES[zone_num % len(self.ZONE_TEMPLATES)]
        if zone_num % 2 == 1:
            return self.make_template_variant(base, mirror_y=True)
        return base

    def create_grid_template_zone(self, zone_num):
        with _seeded_zone_rng(self.player_data, zone_num):
            return self._build_grid_template_zone_mixin(zone_num)

    def _build_grid_template_zone_mixin(self, zone_num):
        zone_idx = self.get_zone_idx(zone_num)
        template = self.get_template_for_zone(zone_num)
        pos_of_id = {nid: pos for nid, pos, *_ in template}
        stage_id_lst = self.get_template_stage_ids(zone_num)
        official = self.OFFICIAL_STAGES.get(zone_num, {})
        # 官服深跑抓包拓扑优先（capture_new 2026-10-05，rogue_2 六层全量）；
        # 深于抓包数据的层回退镜像模板
        official = THEME_OFFICIAL_ZONES.get(self.theme_id, {}).get(str(zone_idx))
        if official is not None:
            zone_obj = {
                "id": official["id"],
                "index": official["index"],
                "variation": official.get("variation") or [],
                "type": official.get("type") or 0,
                "nodes": {},
            }
            for node_id, node in official["nodes"].items():
                zone_obj["nodes"][node_id] = deepcopy(node)
            return zone_obj

        # 深层手工拓扑（超出抓包的隐藏结局/深层区）
        deep = DEEP_ZONE_TEMPLATES.get(self.theme_id, {}).get(str(zone_num))
        template = deep if deep is not None else self.get_template_for_zone(zone_num)
        pos_of_id = {nid: pos for nid, pos, *_ in template}
        stage_id_lst = self.get_template_stage_ids(zone_num)
        fallback_stages = list(stage_id_lst) or [
            sid
            for sid, _ in const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"][
                self.theme_id
            ]["stages"]
        ]
        fb_cursor = 0

        nodes = {}
        for entry in template:
            node_id, pos, node_type = entry[0], entry[1], entry[2]
            next_ids, content = entry[3], entry[4]
            visibility = entry[5] if len(entry) > 5 else 0
            base_content, is_zone_end = _split_template_content(content)
            node_obj = {
                "index": node_id,
                "pos": {"x": pos[0], "y": pos[1]},
                "next": [
                    {"x": pos_of_id[nid][0], "y": pos_of_id[nid][1]}
                    for nid in next_ids
                ],
                "type": node_type,
            }
            if visibility:
                node_obj["visibility"] = visibility
            is_battle = base_content in ("BATTLE", "BOSS") or node_type in (1, 2, 4)
            if is_battle:
                if base_content == "BOSS" or node_type == 4:
                    # 结局 Boss 优先取本层官方 Boss 关卡（roN_b_层号）
                    boss_pref = f"ro{self.get_theme_num_id()}_b_{zone_num + 1}"
                    match = next(
                        (s for s in stage_id_lst if s == boss_pref or s.startswith(boss_pref)),
                        None,
                    )
                    if match:
                        node_obj["stage"] = match
                        stage_id_lst.remove(match)
                    elif stage_id_lst:
                        node_obj["stage"] = stage_id_lst.pop(0)
                    elif fallback_stages:
                        node_obj["stage"] = fallback_stages[fb_cursor % len(fallback_stages)]
                        fb_cursor += 1
                else:
                    if stage_id_lst:
                        node_obj["stage"] = stage_id_lst.pop(0)
                    elif fallback_stages:
                        node_obj["stage"] = fallback_stages[fb_cursor % len(fallback_stages)]
                        fb_cursor += 1
            if is_zone_end:
                node_obj["zone_end"] = true
            if base_content and base_content not in ("BATTLE", "BOSS"):
                node_obj["_content_kind"] = base_content
            nodes[node_id] = node_obj

        return {
            "id": self.ZONE_ID_MAP.get(zone_num, f"zone_{zone_num + 1}"),
            "index": zone_idx,
            "nodes": nodes,
            "variation": [],
        }

    def get_node_content_kind(self):
        cursor = self.player_data["rlv2"]["current"]["player"]["cursor"]
        zone_idx = cursor["zone"]
        pos_raw = cursor["position"]
        pos_plain = pos_raw.copy() if hasattr(pos_raw, "copy") else pos_raw
        node_idx = self.get_node_idx(pos_plain["x"], pos_plain["y"])
        is_studio_custom, studio_kind = _resolve_studio_custom_node_kind(
            self.player_data, zone_idx, node_idx
        )
        if is_studio_custom:
            return studio_kind
        _, persisted_node = _find_persisted_zone_and_node(
            self.player_data, zone_idx, node_idx, pos_plain
        )
        if isinstance(persisted_node, dict):
            if persisted_node.get("stage"):
                return None
            saved_kind, _ = _split_template_content(persisted_node.get("_content_kind"))
            if saved_kind and saved_kind not in ("BATTLE", "BOSS"):
                return saved_kind
            node_type = persisted_node.get("type")
            if node_type in (1, 2, 4):
                return None
            if node_type in (8, 4096):
                return "SHOP"
            if node_type == 64:
                return "TREASURE"
            if node_type == 8192:
                return "PORTAL"
            if node_type in (32, 512, 1024, 2048, 128, 16384, 32768, 65536):
                return "SCENE"
            if node_type == 256:
                return "FINAL" if persisted_node.get("zone_end") else "SCENE"
            if persisted_node.get("zone_end"):
                return "FINAL"
        zone_num = zone_idx - 1000
        template = self.get_template_for_zone(zone_num)
        for entry in template:
            node_id, node_type = entry[0], entry[2]
            content = entry[4]
            if node_id != node_idx:
                continue
            base_content, is_zone_end = _split_template_content(content)
            if base_content in ("BATTLE", "BOSS") or node_type in (1, 2, 4):
                return None
            if base_content is not None:
                return base_content
            if node_type in (32, 512, 1024):
                return "SCENE"
            if node_type in (8, 4096):
                return "SHOP"
            if node_type == 64:
                return "TREASURE"
            if node_type == 256:
                return "FINAL" if is_zone_end else "SCENE"
        return None

    def push_scene_by_id(self, scene_id):
        scene_prefix = scene_id[len("scene_"):]
        if scene_prefix.endswith("_enter"):
            scene_prefix = scene_prefix[: -len("_enter")]
        choice_prefix = f"choice_{scene_prefix}"

        all_choices = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"][
            self.theme_id
        ]["choices"]

        choices_dict = {}
        choice_additional = {}
        for choice_id, choice_obj in all_choices:
            if not choice_id.startswith(choice_prefix):
                continue
            choices_dict[choice_id] = self.evaluate_choice_state(choice_id, choice_obj)
            choice_additional[choice_id] = self.compose_choice_additional(
                choice_id, choice_obj
            )

        if not choices_dict:
            return

        player = self.player_data["rlv2"]["current"]["player"]
        player["state"] = "PENDING"
        player["pending"] = [
            {
                "index": "e_30",
                "type": "SCENE",
                "content": {
                    "scene": {
                        "id": scene_id,
                        "choices": choices_dict,
                        "choiceAdditional": choice_additional,
                    }
                },
            }
        ]

    def push_event_scene(self):
        scenes = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"][self.theme_id][
            "choiceScenes"
        ]
        theme_prefix = f"scene_ro{self.get_theme_num_id()}_"
        candidates = [
            sid
            for sid, scene_obj in scenes
            if sid.startswith(theme_prefix) and "final" not in sid and "fin" not in sid
        ]
        if not candidates:
            # rogue_1 老命名无主题前缀（scene_rest_enter 等），回退全表
            candidates = [
                sid
                for sid, scene_obj in scenes
                if "final" not in sid and "fin" not in sid
            ]
        if not candidates:
            return
        self.push_scene_by_id(random.choice(candidates))

    def push_final_scene(self):
        # rogue_1 老命名无前缀，直接找 leave/startbuff 之外的通用收尾场景
        all_scenes = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"][
            self.theme_id
        ]["choiceScenes"]
        prefixed = f"scene_ro{self.get_theme_num_id()}_final1_enter"
        if prefixed in all_scenes:
            self.push_scene_by_id(prefixed)
            return
        self.push_event_scene()

    def rlv2_finishEvent(self):
        super().rlv2_finishEvent()

        # 官方网格拓扑（先删旧 map 再写，键级合并坑）
        self.player_data["rlv2"]["current"]["map"] = DeltaJsonDeleteOp
        new_zones = {}
        for zone_num in range(self.GRID_TOTAL_ZONES):
            zone_obj = self.create_grid_template_zone(zone_num)
            new_zones[str(zone_obj["index"])] = zone_obj
        self.player_data["rlv2"]["current"]["map"] = {"zones": new_zones}

    def leave_node(self):
        player = self.player_data["rlv2"]["current"]["player"]
        zone_idx = player["cursor"]["zone"]
        node_idx = self.get_node_idx(
            player["cursor"]["position"]["x"], player["cursor"]["position"]["y"]
        )
        zones = self.player_data["rlv2"]["current"]["map"]["zones"]
        zone_nodes = dict(zones[str(zone_idx)]["nodes"])
        # 官方拓扑节点 id 不按位置公式：优先按 pos 匹配，回退 id 公式
        node_obj = zone_nodes.get(str(node_idx))
        if node_obj is None:
            pos = dict(player["cursor"]["position"])
            for nid, nd in zone_nodes.items():
                nd = dict(nd)
                if "pos" not in nd:
                    continue
                nd_pos = dict(nd["pos"])
                if nd_pos.get("x") == pos.get("x") and nd_pos.get("y") == pos.get(
                    "y"
                ):
                    node_obj = nd
                    break
        if node_obj is None:
            return

        if self._handle_studio_clear_run_on_win(zone_idx, node_obj):
            return

        if "zone_end" in node_obj and node_obj["zone_end"]:
            if self._should_defer_to_studio_endless(zone_idx, node_obj):
                return
            zone_num = zone_idx - 1000 + 1
            new_zone_idx = self.get_zone_idx(zone_num)
            if str(new_zone_idx) not in zones:
                zones[str(new_zone_idx)] = self.create_grid_template_zone(zone_num)
            # 回响钩子（rogue_2）：改造=离开本层失去本层获得的源石锭
            if hasattr(self, "_on_zone_leave_variation"):
                self._on_zone_leave_variation(zone_idx)
            player["cursor"]["zone"] = new_zone_idx
            player["cursor"]["position"] = self.get_zone_entrance_pos(zone_num)
            # 回响钩子（rogue_2）：每层随机一条本层变体
            if hasattr(self, "_apply_zone_variation"):
                self._apply_zone_variation(new_zone_idx)
            self._notify_leave_node_triggers(zone_idx, node_obj, new_zone_idx)
            return
        self._notify_leave_node_triggers(zone_idx, node_obj, None)


class Rlv2Theme1BasicManager(Rlv2GridTemplateMixin, Rlv2BasicManager):
    # 官服 zone_1：战斗双入口 → 事端分流（含紧急 2）→ 商店出口(SHOP=8)
    ZONE_TEMPLATES = {
        0: [
            ("0", (0, 0), 1, ["100", "101"], "BATTLE"),
            ("100", (1, 0), 32, ["200"], "SCENE"),
            ("101", (1, 1), 32, ["200", "201", "202"], "SCENE"),
            ("200", (2, 0), 2, ["300"], "BATTLE"),
            ("201", (2, 1), 1, ["300"], "BATTLE"),
            ("202", (2, 2), 32, ["300"], "SCENE"),
            ("300", (3, 0), 8, [], "SHOP_EXIT"),
        ],
        1: [  # 官服 zone_2 实测：双事端入口 → 战斗 → 宝藏出口×2(64)
            ("0", (0, 0), 32, ["100"], "SCENE"),
            ("1", (0, 1), 32, ["101"], "SCENE"),
            ("100", (1, 0), 1, ["200"], "BATTLE"),
            ("101", (1, 1), 32, ["200", "201", "202"], "SCENE"),
            ("200", (2, 0), 2, ["300"], "BATTLE"),
            ("201", (2, 1), 1, ["300"], "BATTLE"),
            ("202", (2, 2), 1, ["301"], "BATTLE"),
            ("300", (3, 0), 64, [], "TREASURE_EXIT"),
            ("301", (3, 1), 64, [], "TREASURE_EXIT"),
        ],
    }

    def get_floor_difficulty(self, mode, mode_grade):
        return 0


class Rlv2Theme2BasicManager(Rlv2GridTemplateMixin, Rlv2BasicManager):
    # 官服 zone_1：单入口线性 → 事端两路（含紧急）→ BATTLE_SHOP 出口(4096)
    ZONE_TEMPLATES = {
        0: [
            ("0", (0, 0), 1, ["100"], "BATTLE"),
            ("100", (1, 0), 1, ["200", "201"], None),
            ("200", (2, 0), 32, ["300"], "SCENE"),
            ("201", (2, 1), 2, ["301"], "BATTLE"),
            ("300", (3, 0), 32, ["400"], "SCENE"),
            ("301", (3, 1), 32, ["400"], "SCENE"),
            ("400", (4, 0), 4096, [], "SHOP_EXIT"),
        ],
        1: [  # 官服 zone_2 实测：战斗入口(官方 ro2_n_2_2) → 事端/紧急 → 许愿出口×2(512)
            ("0", (0, 0), 1, ["100"], "BATTLE"),
            ("1", (0, 1), 32, ["101"], "SCENE"),
            ("100", (1, 0), 2, ["200"], "BATTLE"),
            ("101", (1, 1), 1, ["200"], "BATTLE"),
            ("200", (2, 0), 1, ["300", "301"], "BATTLE"),
            ("300", (3, 0), 32, ["400"], "SCENE"),
            ("301", (3, 1), 32, ["400", "401"], "SCENE"),
            ("400", (4, 0), 512, [], "SCENE_EXIT"),
            ("401", (4, 1), 512, [], "SCENE_EXIT"),
        ],
    }

    def get_unkeep_buff(self):
        unkeep_buff = super().get_unkeep_buff()

        unkeep_buff.append(
            {
                "key": "misc_insert_token_card",
                "blackboard": [
                    {"key": "token_key", "valueStr": "trap_089_dice3"},
                    {"key": "level", "value": 1},
                    {"key": "skill", "value": 0},
                    {"key": "cnt", "value": 99},
                ],
            }
        )

        return unkeep_buff

    # ---- 水月骰子系统（2026-10-05 capture_new 官服通关抓包 + modules.rogue_2.dice）----
    # 官服流程：事件/商店/战后结算等时机由服务端预投骰子并推 DICE 待办
    # （result 含 diceRoll/diceEventId/diceRuleGroupId + 可选 reward/mutation），
    # 客户端 diceChoice 确认后结算。每组 diceEvents 是结果档位（BEST/GOOD/BAD）。
    def rlv2_createGame(self):
        super().rlv2_createGame()
        # 官服开局支援三选一（capture_new：GAME_INIT_SUPPORT + startbuff 场景，
        # 8 选 3 全 state 1；选项效果走 selectChoice 文案解析结算）
        player = self.player_data["rlv2"]["current"]["player"]
        pending_plain = player["pending"].copy()
        pool = [f"choice_ro2_startbuff_{i}" for i in range(1, 9)]
        random.shuffle(pool)
        pending_plain.append(
            {
                "index": self.next_pending_index(),
                "type": "GAME_INIT_SUPPORT",
                "content": {
                    "initSupport": {
                        "step": [3, 5],
                        "scene": {
                            "id": "scene_ro2_startbuff_enter",
                            "choices": {cid: 1 for cid in pool[:3]},
                        },
                    }
                },
            }
        )
        player["pending"] = pending_plain

    def _variation_ledger(self):
        cur = self.player_data["rlv2"]["current"]
        module = cur["module"].copy()
        ledger = dict(module.get("variationLedger") or {})
        return module, ledger

    def _variation_ledger_save(self, module):
        cur = self.player_data["rlv2"]["current"]
        cur["module"] = module

    def rlv2_moveTo(self):
        super().rlv2_moveTo()
        if getattr(self, "_advanced_on_move_to", False):
            return
        # 回响：改造（进非战斗节点+3 锭）/枯荣（进战斗节点-1 目标生命，最低 1）/
        # 适应（本层首次得偿所愿得随机收藏品）
        variations = self.get_active_variations()
        if not variations:
            return
        cur = self.player_data["rlv2"]["current"]
        player = cur["player"]
        prop = player["property"]
        zone_idx = str(player["cursor"]["zone"])
        module, ledger = self._variation_ledger()
        zled = dict(ledger.get(zone_idx) or {})
        node_kind = self.get_node_content_kind()
        if "rogue_2_variation_3" in variations and node_kind != "BATTLE":
            prop["gold"] += 3
            zled["gold"] = int(zled.get("gold") or 0) + 3
        if "rogue_2_variation_4" in variations and node_kind is None:
            # 战斗节点（无 content 即战斗/强化类）
            node_type = self.get_current_node_type_int()
            if node_type in (1, 2, 4):
                prop["hp"]["current"] = max(1, prop["hp"]["current"] - 1)
        if "rogue_2_variation_8" in variations and node_kind == "SCENE" and not zled.get(
            "wishDone"
        ):
            node_type = self.get_current_node_type_int()
            if node_type == 512:  # 得偿所愿
                self.grant_random_relic()
                zled["wishDone"] = true
        if zled:
            ledger[zone_idx] = zled
            module["variationLedger"] = ledger
            self._variation_ledger_save(module)

    def _on_zone_leave_variation(self, zone_idx):
        # 回响：改造（离开本层失去本层获得的源石锭）
        module, ledger = self._variation_ledger()
        zled = dict(ledger.get(str(zone_idx)) or {})
        gained = int(zled.get("gold") or 0)
        if gained <= 0:
            return
        prop = self.player_data["rlv2"]["current"]["player"]["property"]
        prop["gold"] = max(0, prop["gold"] - gained)
        zled["gold"] = 0
        ledger[str(zone_idx)] = zled
        module["variationLedger"] = ledger
        self._variation_ledger_save(module)

    def get_active_variations(self):
        cur = self.player_data["rlv2"]["current"]
        player = cur["player"]
        zones = cur["map"].copy().get("zones") or {}
        zone_obj = zones.get(str(player["cursor"]["zone"]))
        if zone_obj is None:
            return set()
        return set(dict(zone_obj).get("variation") or [])


    def get_unkeep_buff(self):
        unkeep_buff = super().get_unkeep_buff()
        # 实托邦·希望的沃土：全队攻/生命增益（三档按层号）
        if "希望的沃土" in self.get_active_variations():
            unkeep_buff += self._hope_utopia_buff()
        # 回响战斗类效果（Wiki：争斗/给养/众我，本层生效）
        variations = self.get_active_variations()
        if "rogue_2_variation_2" in variations:  # 争斗：我方攻速+50
            unkeep_buff.append(
                {
                    "key": "char_attribute_add",
                    "blackboard": [{"key": "attack_speed", "value": 50}],
                }
            )
        if "rogue_2_variation_5" in variations:  # 给养：敌方法抗+15
            unkeep_buff.append(
                {
                    "key": "enemy_attribute_add",
                    "blackboard": [{"key": "magic_resistance", "value": 15}],
                }
            )
        if "rogue_2_variation_6" in variations:  # 众我：敌方防御+50%
            unkeep_buff.append(
                {
                    "key": "enemy_attribute_mul",
                    "blackboard": [{"key": "def", "value": 0.5}],
                }
            )
        return unkeep_buff

    # 回响（Wiki：水月每层随机一条本层变体，掷 d8 决定；效果文案见 variationData）
    def _apply_zone_variation(self, zone_idx):
        if zone_idx is None:
            return
        vd = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"]["rogue_2"][
            "variationData"
        ]
        pool = [
            vid for vid, vobj in vd if "type" in vobj and vobj["type"] == "MAP"
        ]
        if not pool:
            return
        cur = self.player_data["rlv2"]["current"]
        map_obj = cur["map"].copy()
        zones = dict(map_obj.get("zones") or {})
        zk = str(zone_idx)
        if zk not in zones:
            return
        zone_obj = dict(zones[zk])
        zone_obj["variation"] = [random.choice(pool)]
        zones[zk] = zone_obj
        map_obj["zones"] = zones
        cur["map"] = map_obj

    DICE_SANCHECK_GROUPS = [
        "rogue_2_dicegroup_1",
        "rogue_2_dicegroup_2",
        "rogue_2_dicegroup_4",
        "rogue_2_dicegroup_5",
    ]

    def _get_dice_module(self):
        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]
        modules = roguelike_topic_table["modules"]
        if self.theme_id not in modules:
            return null
        mod = modules[self.theme_id]
        return mod["dice"] if "dice" in mod else null

    def push_dice_pending(self, group_id, is_sancheck=false, reward=null):
        """预投骰子并推 DICE 待办；档位按投值映射（高投好结果）。"""
        dice_mod = self._get_dice_module()
        if dice_mod is null:
            return
        # diceEvents 以事件 id 为键，组 id 是事件内字段
        group_events = [
            eid
            for eid, eobj in dice_mod["diceEvents"]
            if eobj["diceGroupId"] == group_id
        ]
        if not group_events:
            return
        roll = random.randint(1, 6)
        # 事件按 dicePointMax 降序 = 档位从好到差；高投取最好档
        group_events.sort(
            key=lambda eid: -int(dice_mod["diceEvents"][eid]["dicePointMax"] or 0)
        )
        idx = 0 if roll >= 5 else (len(group_events) - 1 if roll <= 2 else min(1, len(group_events) - 1))
        event_id = group_events[idx]

        result = {
            "diceRoll": roll,
            "diceEventId": event_id,
            "diceRuleGroupId": group_id,
        }
        if reward is not null and reward:
            result["reward"] = reward

        player = self.player_data["rlv2"]["current"]["player"]
        player["state"] = "PENDING"
        player["pending"] = [
            {
                "index": self.next_pending_index(),
                "type": "DICE",
                "content": {
                    "dice": {
                        "result": result,
                        # 官服实证：理智检查骰带 1 次重投额度，事件骰为 0
                        "rerollCount": 1 if is_sancheck else 0,
                        "_isSancheck": is_sancheck,
                        "_done": false,
                        "_history": [],
                    }
                },
            }
        ]

    def apply_dice_mutation(self, mutation_id, char_ids):
        # 官服 wire：排异反应写进指定干员的 charBuff（recruitChar 抓包实证）
        cur = self.player_data["rlv2"]["current"]
        troop = cur["troop"].copy()
        chars = dict(troop.get("chars") or {})
        for cid in char_ids:
            if cid not in chars:
                continue
            char_obj = dict(chars[cid])
            buffs = [b for b in (char_obj.get("charBuff") or [])]
            if mutation_id not in buffs:
                buffs.append(mutation_id)
            char_obj["charBuff"] = buffs
            chars[cid] = char_obj
        troop["chars"] = chars
        cur["troop"] = troop

    def reroll_dice_pending(self):
        """官服重投语义（capture_new 15:21 实证）：消耗 1 骰子点（module.dice.count-1），
        旧 result 进 _history，新投写入 result，rerollCount-1，待办不关。"""
        player = self.player_data["rlv2"]["current"]["player"]
        pending_plain = player["pending"].copy()
        if not pending_plain or pending_plain[0]["type"] != "DICE":
            return
        dice_obj = dict(pending_plain[0]["content"]["dice"])
        if int(dice_obj.get("rerollCount") or 0) <= 0:
            return
        cur = self.player_data["rlv2"]["current"]
        module = cur["module"].copy()
        dice_mod = dict(module.get("dice") or {})
        if int(dice_mod.get("count") or 0) <= 0:
            return
        dice_mod["count"] = int(dice_mod["count"]) - 1
        module["dice"] = dice_mod
        cur["module"] = module

        result = dict(dice_obj.get("result") or {})
        history = [h for h in (dice_obj.get("_history") or [])]
        history.append(result)
        group_id = result.get("diceRuleGroupId")
        new_roll = random.randint(1, 6)
        new_event = result.get("diceEventId")
        dice_mod_table = self._get_dice_module()
        if dice_mod_table is not null and group_id is not None:
            group_events = [
                eid
                for eid, eobj in dice_mod_table["diceEvents"]
                if eobj["diceGroupId"] == group_id
            ]
            if group_events:
                group_events.sort(
                    key=lambda eid: -int(
                        dice_mod_table["diceEvents"][eid]["dicePointMax"] or 0
                    )
                )
                idx = (
                    0
                    if new_roll >= 5
                    else (len(group_events) - 1 if new_roll <= 2 else min(1, len(group_events) - 1))
                )
                new_event = group_events[idx]
        new_result = {
            "diceRoll": new_roll,
            "diceEventId": new_event,
            "diceRuleGroupId": group_id,
        }
        dice_obj["result"] = new_result
        dice_obj["rerollCount"] = int(dice_obj.get("rerollCount") or 0) - 1
        dice_obj["_history"] = history
        pending_plain[0] = {
            "index": pending_plain[0]["index"],
            "type": "DICE",
            "content": {"dice": dice_obj},
        }
        player["pending"] = pending_plain

    def rlv2_finishEvent(self):
        super().rlv2_finishEvent()
        # 官服 module 初始（capture_new）：san=理智（驱动理智检查骰组）、
        # dice={持有骰子 id, 剩余投掷次数}
        cur = self.player_data["rlv2"]["current"]
        module = cur["module"].copy()
        if "san" not in module:
            module["san"] = {"sanity": 100}
        if "dice" not in module:
            module["dice"] = {"id": "rogue_2_dice_1", "count": 5}
        cur["module"] = module
        # 回响（Wiki：每层随机一条本层变体）
        self._apply_zone_variation(self.get_zone_idx(0))

    def apply_item_gain(self, item_id, count):
        # 骰子点经济：DICE_POINT 物品入 module.dice.count（immediate_reward rogue_2_dice）
        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]
        items = roguelike_topic_table["details"][self.theme_id]["items"]
        if item_id in items and "type" in items[item_id] and items[item_id]["type"] == "DICE_POINT":
            cur = self.player_data["rlv2"]["current"]
            module = cur["module"].copy()
            dice_mod = dict(module.get("dice") or {"id": "rogue_2_dice_1", "count": 0})
            dice_mod["count"] = int(dice_mod.get("count") or 0) + count
            module["dice"] = dice_mod
            cur["module"] = module
            return
        super().apply_item_gain(item_id, count)

    def _random_dice_mutation(self):
        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]
        detail_obj = roguelike_topic_table["details"][self.theme_id]
        if "archiveComp" not in detail_obj:
            return null
        archive = detail_obj["archiveComp"]
        if "buff" not in archive or "buff" not in archive["buff"]:
            return null
        buffs = archive["buff"]["buff"]
        pool = [
            k for k, v in buffs if str(k).startswith("rogue_2_mutation_")
        ]
        return random.choice(pool) if pool else null

    def _random_wish_reward(self):
        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]
        relics = roguelike_topic_table["details"][self.theme_id]["relics"]
        pool = [rid for rid, robj in relics if str(rid).startswith("rogue_2_relic_")]
        if not pool:
            return null
        return [{"id": random.choice(pool), "type": "ITEM", "count": 1}]

    def rlv2_finishBattleReward(self):
        super().rlv2_finishBattleReward()
        if not getattr(self, "_reward_finished", False):
            return
        cur = self.player_data["rlv2"]["current"]
        player = cur["player"]
        game = cur["game"]
        if player["state"] == "WAIT_SETTLE" or (
            game is not None and "_studio_victory" in game and game["_studio_victory"]
        ):
            return
        # 回响经济效果（Wiki：徒长/给养）
        variations = self.get_active_variations()
        prop = player["property"]
        if "rogue_2_variation_7" in variations:  # 徒长：战斗胜利目标生命上限+1
            prop["hp"]["max"] += 1
            prop["hp"]["current"] += 1
        if "rogue_2_variation_5" in variations and random.random() < 0.3:
            self.grant_random_ticket()
        # 战后结算骰（官服：理智检查组，BAD 出突变上身小队）
        if random.random() < 0.4:
            group_id = random.choice(self.DICE_SANCHECK_GROUPS)
            roll_hint = random.random()
            reward = null
            if roll_hint < 0.2:
                self.push_dice_pending(group_id, is_sancheck=true, reward=null)
                return
            self.push_dice_pending(group_id, is_sancheck=true)
            player = self.player_data["rlv2"]["current"]["player"]
            pending_plain = player["pending"].copy()
            if (
                pending_plain
                and pending_plain[0]["type"] == "DICE"
                and pending_plain[0]["content"]["dice"]["result"]["diceRoll"] <= 2
            ):
                mut_id = self._random_dice_mutation()
                if mut_id is not null:
                    chars = list(
                        (self.player_data["rlv2"]["current"]["troop"].copy().get("chars") or {}).keys()
                    )
                    picked = random.sample(chars, min(2, len(chars))) if chars else []
                    dice_obj = dict(pending_plain[0]["content"]["dice"])
                    result = dict(dice_obj["result"])
                    result["mutation"] = {"id": mut_id, "chars": picked}
                    dice_obj["result"] = result
                    pending_plain[0] = {
                        "index": pending_plain[0]["index"],
                        "type": "DICE",
                        "content": {"dice": dice_obj},
                    }
                    player["pending"] = pending_plain

    def rlv2_shopAction(self):
        super().rlv2_shopAction()
        cur = self.player_data["rlv2"]["current"]
        player = cur["player"]
        game = cur["game"]
        if player["state"] == "WAIT_SETTLE" or (
            game is not None and "_studio_victory" in game and game["_studio_victory"]
        ):
            return
        # 商店离开/刷新后骰（官服 e_23/e_48 实证）
        if (
            self.request_json.get("leave")
            and random.random() < 0.3
            and not player["pending"].copy()
        ):
            self.push_dice_pending(random.choice(self.DICE_SANCHECK_GROUPS), is_sancheck=true)

    def rlv2_refreshShop(self):
        super().rlv2_refreshShop()
        if random.random() < 0.5:
            self.push_dice_pending("rogue_2_dicegroup_5")

    def rlv2_selectChoice(self):
        wish_scene = false
        player = self.player_data["rlv2"]["current"]["player"]
        pending_plain = player["pending"].copy()
        if pending_plain and pending_plain[0]["type"] == "SCENE":
            scene_id = str(pending_plain[0]["content"]["scene"]["id"])
            wish_scene = "wish" in scene_id
        super().rlv2_selectChoice()
        # 场景结束后的骰子（官服 e_16/e_35/e_78/e_82：许愿组带收藏品奖励）
        cur = self.player_data["rlv2"]["current"]
        player = cur["player"]
        game = cur["game"]
        if (
            player["state"] != "WAIT_MOVE"
            or player["pending"].copy()
            or (game is not None and "_studio_victory" in game and game["_studio_victory"])
        ):
            return
        if wish_scene:
            self.push_dice_pending(
                "rogue_2_dicegroup_8", reward=self._random_wish_reward()
            )
        elif random.random() < 0.25:
            self.push_dice_pending("rogue_2_dicegroup_11")

    def get_stage_buff_lst(self, floor_difficulty):
        stage_id = self.request_json["stageId"]

        stage_floor = self.get_stage_floor(stage_id)

        stage_buff_lst = []

        if floor_difficulty == 16:
            atk_floor_difficulty_rate = 1 + 0.01 * 20
            hp_floor_difficulty_rate = 1 + 0.01 * 20
        elif floor_difficulty == 17:
            atk_floor_difficulty_rate = 1 + 0.01 * 20
            hp_floor_difficulty_rate = 1 + 0.01 * 25
        elif floor_difficulty == 18:
            atk_floor_difficulty_rate = 1 + 0.01 * 20
            hp_floor_difficulty_rate = 1 + 0.01 * 30
        else:
            atk_floor_difficulty_rate = 1 + 0.01 * floor_difficulty
            hp_floor_difficulty_rate = 1 + 0.01 * floor_difficulty

        stage_buff_lst += [
            {
                "key": "zone_into_buff",
                "blackboard": [
                    {"key": "buff", "valueStr": "global_buff_normal"},
                    {"key": "key", "valueStr": "enemy_atk_down"},
                    {"key": "atk", "value": atk_floor_difficulty_rate},
                ],
            },
            {
                "key": "zone_into_buff",
                "blackboard": [
                    {"key": "buff", "valueStr": "global_buff_normal"},
                    {"key": "key", "valueStr": "enemy_max_hp_down"},
                    {"key": "max_hp", "value": hp_floor_difficulty_rate},
                ],
            },
        ]

        for i in range(stage_floor):
            stage_buff_lst += [
                {
                    "key": "global_buff_normal",
                    "blackboard": [
                        {"key": "key", "valueStr": "enemy_atk_down"},
                        {"key": "atk", "value": atk_floor_difficulty_rate},
                    ],
                },
                {
                    "key": "global_buff_normal",
                    "blackboard": [
                        {"key": "key", "valueStr": "enemy_max_hp_down"},
                        {"key": "max_hp", "value": hp_floor_difficulty_rate},
                    ],
                },
            ]
        return stage_buff_lst


class Rlv2Theme3BasicManager(Rlv2GridTemplateMixin, Rlv2BasicManager):


    def rlv2_useTotem(self):
        # 官服（capture_new r3）：{"totemIndex":[..],"nodeIndex":[..]}
        # 图腾喂混沌值（+3/枚，上限 8），升级换 chaos 增益
        cur = self.player_data["rlv2"]["current"]
        module = cur["module"].copy()
        chaos = dict(module.get("chaos") or {})
        totems = self.request_json.get("totemIndex") or []
        d_value = 3 * len(totems)
        value = int(chaos.get("value") or 0) + d_value
        level = int(chaos.get("level") or 0)
        cur_max = int(chaos.get("curMaxValue") or 8)
        chaos_list = [c for c in (chaos.get("chaosList") or [])]
        pre_level = level
        while value >= cur_max:
            value -= cur_max
            level += 1
            chaos_list.append(f"rogue_3_chaos_{6 + level}")
        chaos.update(
            {
                "level": level,
                "value": value,
                "curMaxValue": cur_max,
                "chaosList": chaos_list,
                "deltaChaos": {
                    "preLevel": pre_level,
                    "afterLevel": level,
                    "dValue": d_value,
                    "dChaos": [f"rogue_3_chaos_{6 + level}"] if level > pre_level else [],
                },
            }
        )
        module["chaos"] = chaos
        cur["module"] = module
        node_index = self.request_json.get("nodeIndex") or []
        self.response["nodeIndex"] = node_index
        player = cur["player"]
        player["state"] = "WAIT_MOVE"
    # 官服 zone_1：双入口 → 战斗/事端 → 迷雾区(256) → 双迷雾出口（zone_end）
    ZONE_TEMPLATES = {
        0: [
            ("0", (0, 0), 1, ["100"], "BATTLE"),
            ("1", (0, 1), 1, ["101"], "BATTLE"),
            ("100", (1, 0), 2, ["200", "101"], None),
            ("101", (1, 1), 1, ["201", "202", "100"], None),
            ("200", (2, 0), 256, ["300"], "BATTLE", 2),
            ("201", (2, 1), 256, ["300", "202"], "BATTLE", 1),
            ("202", (2, 2), 256, ["301", "201"], "BATTLE", 2),
            ("300", (3, 0), 256, [], "EXIT", 1),
            ("301", (3, 1), 256, [], "EXIT", 1),
        ],
        1: [  # 官服 zone_2 实测：事端入口 → 演出(128)/战斗 → 迷雾出口×2
            ("0", (0, 0), 32, ["100", "101"], "SCENE"),
            ("1", (0, 1), 32, ["102"], "SCENE"),
            ("100", (1, 0), 1, ["200", "201", "101"], "BATTLE"),
            ("101", (1, 1), 128, ["201", "100"], "SCENE"),
            ("102", (1, 2), 1, ["201"], "BATTLE"),
            ("200", (2, 0), 256, ["300", "201"], None, 2),
            ("201", (2, 1), 256, ["301", "200"], None, 2),
            ("300", (3, 0), 256, [], "EXIT", 1),
            ("301", (3, 1), 256, [], "EXIT", 1),
        ],
    }


class Rlv2Theme4BasicManager(Rlv2BasicManager):
    STAGES_PER_ZONE = 6
    # 官服抓包拓扑（rogue_4 萨卡兹的无终奇语）：
    # zone_1 双入口 8 节点（作战/紧急/事端→BATTLE_SHOP 收尾）

    def consume_fragments(self, index_lst):
        # 官服（capture_new）：module.fragment.fragments 槽位标记 used
        if not index_lst:
            return
        cur = self.player_data["rlv2"]["current"]
        module = cur["module"].copy()
        frag = dict(module.get("fragment") or {})
        fragments = dict(frag.get("fragments") or {})
        for fid in index_lst:
            if fid in fragments:
                fobj = dict(fragments[fid])
                fobj["used"] = true
                fragments[fid] = fobj
        frag["fragments"] = fragments
        module["fragment"] = frag
        cur["module"] = module

    def rlv2_alchemy(self):
        # 官服（capture_new r4 通关局）：{"fragmentIndex":["f_a","f_b"],"leave":0}
        # 消耗两枚构想合成；leave=1 离开炼金节点
        player = self.player_data["rlv2"]["current"]["player"]
        if self.request_json.get("leave"):
            player["pending"] = []
            player["state"] = "WAIT_MOVE"
            return
        frag_index = self.request_json.get("fragmentIndex") or []
        # 碎片品质（capture_new：weight/value 字段）——总价值高触发 SSR（终末收藏品池）
        cur4 = self.player_data["rlv2"]["current"]
        module4 = cur4["module"].copy()
        frag_table = dict(
            (dict(module4.get("fragment") or {}).get("fragments") or {})
        )
        total_value = 0
        for fid in frag_index:
            if fid in frag_table:
                total_value += int(dict(frag_table[fid]).get("value") or 0)
        self.consume_fragments(frag_index)
        relics = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"][self.theme_id]["relics"]
        normal_pool = [
            rid
            for rid, robj in relics
            if str(rid).startswith("rogue_4_relic_")
            and not str(rid).startswith("rogue_4_relic_final_")
        ]
        ssr_pool = [
            rid for rid, robj in relics if str(rid).startswith("rogue_4_relic_final_")
        ]
        is_ssr = total_value >= 8 and ssr_pool
        if is_ssr:
            reward_item = random.choice(ssr_pool)
        else:
            reward_item = random.choice(normal_pool) if normal_pool else null
        player["state"] = "PENDING"
        player["pending"] = [
            {
                "index": self.next_pending_index(),
                "type": "ALCHEMY_REWARD",
                "content": {
                    "alchemyReward": {
                        "items": (
                            [{"id": reward_item, "count": 1}] if reward_item else []
                        ),
                        "isSSR": true if is_ssr else false,
                        "isFail": false,
                    }
                },
            }
        ]

    def rlv2_alchemyReward(self):
        # {"index":N} 三选一领取：入账并关闭
        player = self.player_data["rlv2"]["current"]["player"]
        pending_plain = player["pending"].copy()
        if pending_plain and pending_plain[0]["type"] == "ALCHEMY_REWARD":
            items = (
                pending_plain[0]["content"]["alchemyReward"]
                .get("items")
                or []
            )
            if items:
                self._apply_dice_reward_item(items[0]["id"], int(items[0].get("count", 1)))
            player["pending"] = []
        player["state"] = "WAIT_MOVE"

    def rlv2_useInspiration(self):
        # {"fragmentIndex":"f_N"}：灵感消费（标记 used），随机收藏品回报
        fi = self.request_json.get("fragmentIndex")
        self.consume_fragments([fi] if fi else [])
        self.grant_random_relic()
        player = self.player_data["rlv2"]["current"]["player"]
        player["state"] = "WAIT_MOVE"

    def rlv2_loseFragment(self):
        player = self.player_data["rlv2"]["current"]["player"]
        player["state"] = "WAIT_MOVE"

    def rlv2_upgradeNode(self):
        # {"nodeType":"BATTLE_SHOP"}：节点强化确认
        player = self.player_data["rlv2"]["current"]["player"]
        player["state"] = "WAIT_MOVE"

    # zone_2 剧情入口(STORY=2^15) 10 节点（远征=2048/献祭=1024/炼金=131072 出口）
    ZONE_TEMPLATES = {
        0: [
            ("0", (0, 0), 1, ["100", "101", "102"], "BATTLE"),
            ("1", (0, 1), 1, ["102"], "BATTLE"),
            ("100", (1, 0), 1, ["200"], None),
            ("101", (1, 1), 2, ["200", "201", "102"], None),
            ("102", (1, 2), 32, ["201", "101"], "SCENE"),
            ("200", (2, 0), 32, ["300", "201"], "SCENE"),
            ("201", (2, 1), 32, ["300", "200"], "SCENE"),
            ("300", (3, 0), 4096, [], "SHOP_EXIT"),
        ],
        1: [
            ("0", (0, 0), 32768, ["100", "101", "102"], "SCENE"),
            ("100", (1, 0), 2, ["200", "101"], None),
            ("101", (1, 1), 1, ["200", "201", "202", "100"], None),
            ("102", (1, 2), 32, ["202"], "SCENE"),
            ("200", (2, 0), 2048, ["300", "301", "201"], None),
            ("201", (2, 1), 1024, ["301", "200"], "SCENE"),
            ("202", (2, 2), 1, ["301"], None),
            ("300", (3, 0), 1, ["400", "301"], None),
            ("301", (3, 1), 32, ["400", "300"], "SCENE"),
            ("400", (4, 0), 131072, [], "FINAL"),
        ],
    }

    def get_template_stage_ids(self, zone_num):
        stage_id_lst = []
        for stage_id, stage_obj in const_json_loader[ROGUELIKE_TOPIC_TABLE][
            "details"
        ][self.theme_id]["stages"]:
            stage_id_lst.append(stage_id)
        random.shuffle(stage_id_lst)
        return self.pick_stage_ids_for_zone(stage_id_lst, zone_num)

    def get_template_for_zone(self, zone_num):
        base = self.ZONE_TEMPLATES[zone_num % len(self.ZONE_TEMPLATES)]
        if zone_num % 2 == 1:
            return self.make_template_variant(base, mirror_y=True)
        return base

    def create_grid_template_zone(self, zone_num):
        with _seeded_zone_rng(self.player_data, zone_num):
            return self._build_grid_template_zone_t4(zone_num)

    def _build_grid_template_zone_t4(self, zone_num):
        zone_idx = self.get_zone_idx(zone_num)

        # 官服通关抓包拓扑优先（capture_new 2026-10-05，rogue_4 五区）
        official = THEME_OFFICIAL_ZONES.get(self.theme_id, {}).get(str(zone_idx))
        if official is not None:
            zone_obj = {
                "id": official["id"],
                "index": official["index"],
                "variation": official.get("variation") or [],
                "type": official.get("type") or 0,
                "nodes": {},
            }
            for node_id, node in official["nodes"].items():
                zone_obj["nodes"][node_id] = deepcopy(node)
            return zone_obj
                # 深层手工拓扑（超出抓包的隐藏结局/深层区）
        deep = DEEP_ZONE_TEMPLATES.get("rogue_4", {}).get(str(zone_num))
        if deep is not None:
            template = deep
        else:
            template = self.get_template_for_zone(zone_num)

        pos_of_id = {nid: pos for nid, pos, _, _, _ in template}
        stage_id_lst = self.get_template_stage_ids(zone_num)
        fallback_stages = list(stage_id_lst) or [
            sid
            for sid, _ in const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"][
                self.theme_id
            ]["stages"]
        ]
        fb_cursor = 0

        nodes = {}
        for node_id, pos, node_type, next_ids, content in template:
            base_content, is_zone_end = _split_template_content(content)
            node_obj = {
                "index": node_id,
                "pos": {"x": pos[0], "y": pos[1]},
                "next": [
                    {"x": pos_of_id[nid][0], "y": pos_of_id[nid][1]}
                    for nid in next_ids
                ],
                "type": node_type,
            }
            if base_content in ("BATTLE", "BOSS") or node_type in (1, 2, 4):
                if stage_id_lst:
                    node_obj["stage"] = stage_id_lst.pop(0)
                elif fallback_stages:
                    node_obj["stage"] = fallback_stages[fb_cursor % len(fallback_stages)]
                    fb_cursor += 1
            if is_zone_end or node_type == 131072:
                node_obj["zone_end"] = true
            if base_content and base_content not in ("BATTLE", "BOSS"):
                node_obj["_content_kind"] = base_content
            nodes[node_id] = node_obj

        return {
            "id": f"zone_{zone_num + 1}",
            "index": zone_idx,
            "nodes": nodes,
            "variation": [],
        }

    def get_node_content_kind(self):
        cursor = self.player_data["rlv2"]["current"]["player"]["cursor"]
        zone_idx = cursor["zone"]
        pos_raw = cursor["position"]
        pos_plain = pos_raw.copy() if hasattr(pos_raw, "copy") else pos_raw
        node_idx = self.get_node_idx(pos_plain["x"], pos_plain["y"])
        is_studio_custom, studio_kind = _resolve_studio_custom_node_kind(
            self.player_data, zone_idx, node_idx
        )
        if is_studio_custom:
            return studio_kind
        _, persisted_node = _find_persisted_zone_and_node(
            self.player_data, zone_idx, node_idx, pos_plain
        )
        if isinstance(persisted_node, dict):
            if persisted_node.get("stage"):
                return None
            saved_kind, _ = _split_template_content(persisted_node.get("_content_kind"))
            if saved_kind and saved_kind not in ("BATTLE", "BOSS"):
                return saved_kind
            node_type = persisted_node.get("type")
            if node_type in (1, 2, 4):
                return None
            if node_type == 131072:
                return "FINAL"
            if node_type in (8, 4096):
                return "SHOP"
            if node_type == 64:
                return "TREASURE"
            if node_type == 8192:
                return "PORTAL"
            if node_type in (32, 512, 1024, 2048, 256, 32768, 65536):
                return "SCENE"
            if persisted_node.get("zone_end"):
                return "FINAL"
            return None
        zone_num = zone_idx - 1000
        template = self.get_template_for_zone(zone_num)
        for node_id, _, node_type, _, content in template:
            if node_id != node_idx:
                continue
            base_content, _ = _split_template_content(content)
            if base_content in ("BATTLE", "BOSS") or node_type in (1, 2, 4):
                return None
            if base_content is not None:
                return base_content
            if node_type == 131072:
                return "FINAL"
            if node_type in (8, 4096):
                return "SHOP"
            if node_type == 64:
                return "TREASURE"
            if node_type in (32, 512, 1024, 2048, 256, 32768):
                return "SCENE"
        return None

    def push_scene_by_id(self, scene_id):
        scene_prefix = scene_id[len("scene_"):]
        if scene_prefix.endswith("_enter"):
            scene_prefix = scene_prefix[: -len("_enter")]
        choice_prefix = f"choice_{scene_prefix}"

        all_choices = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"][
            self.theme_id
        ]["choices"]

        choices_dict = {}
        choice_additional = {}
        for choice_id, choice_obj in all_choices:
            if not choice_id.startswith(choice_prefix):
                continue
            choices_dict[choice_id] = self.evaluate_choice_state(choice_id, choice_obj)
            choice_additional[choice_id] = self.compose_choice_additional(
                choice_id, choice_obj
            )

        if not choices_dict:
            return

        player = self.player_data["rlv2"]["current"]["player"]
        player["state"] = "PENDING"
        player["pending"] = [
            {
                "index": "e_30",
                "type": "SCENE",
                "content": {
                    "scene": {
                        "id": scene_id,
                        "choices": choices_dict,
                        "choiceAdditional": choice_additional,
                    }
                },
            }
        ]

    def push_event_scene(self):
        scenes = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"][self.theme_id][
            "choiceScenes"
        ]
        theme_prefix = f"scene_ro{self.get_theme_num_id()}_"
        candidates = [
            sid
            for sid, scene_obj in scenes
            if sid.startswith(theme_prefix) and "final" not in sid and "fin" not in sid
        ]
        if not candidates:
            return
        self.push_scene_by_id(random.choice(candidates))

    def push_final_scene(self):
        # 萨卡兹出口=炼金 131072（nodeUpgrade 满级转换），用官方 fin 场景
        self.push_scene_by_id(f"scene_ro{self.get_theme_num_id()}_fin1_enter")

    def rlv2_finishEvent(self):
        super().rlv2_finishEvent()

        # 先删旧 map 再写（OverlayJson 键级合并坑）
        self.player_data["rlv2"]["current"]["map"] = DeltaJsonDeleteOp
        new_zones = {}
        for zone_num in range(2):
            zone_obj = self.create_grid_template_zone(zone_num)
            new_zones[str(zone_obj["index"])] = zone_obj
        self.player_data["rlv2"]["current"]["map"] = {"zones": new_zones}

        # 萨卡兹三模块（官服结构）
        self.player_data["rlv2"]["current"]["module"] = {
            "fragment": {
                "totalWeight": 3,
                "limitWeight": 4,
                "overWeight": 6,
                "fragments": {
                    "f_1": {
                        "index": "f_1",
                        "id": "rogue_4_fragment_I_1",
                        "used": false,
                        "ts": 1700000000,
                        "weight": 3,
                        "value": 3,
                        "ei": -1,
                    }
                },
                "troopWeight": 0,
            },
            "disaster": {"curDisaster": null, "disperseStep": 0},
            "nodeUpgrade": {"nodeTypeInfoMap": {}},
        }

    def leave_node(self):
        player = self.player_data["rlv2"]["current"]["player"]
        zone_idx = player["cursor"]["zone"]
        node_idx = self.get_node_idx(
            player["cursor"]["position"]["x"], player["cursor"]["position"]["y"]
        )
        zones = self.player_data["rlv2"]["current"]["map"]["zones"]
        zone_nodes = dict(zones[str(zone_idx)]["nodes"])
        # 官方拓扑节点 id 不按位置公式：优先按 pos 匹配，回退 id 公式
        node_obj = zone_nodes.get(str(node_idx))
        if node_obj is None:
            pos = dict(player["cursor"]["position"])
            for nid, nd in zone_nodes.items():
                nd = dict(nd)
                if "pos" not in nd:
                    continue
                nd_pos = dict(nd["pos"])
                if nd_pos.get("x") == pos.get("x") and nd_pos.get("y") == pos.get(
                    "y"
                ):
                    node_obj = nd
                    break
        if node_obj is None:
            return

        if self._handle_studio_clear_run_on_win(zone_idx, node_obj):
            return

        if "zone_end" in node_obj and node_obj["zone_end"]:
            if self._should_defer_to_studio_endless(zone_idx, node_obj):
                return
            zone_num = zone_idx - 1000 + 1
            new_zone_idx = self.get_zone_idx(zone_num)
            if str(new_zone_idx) not in zones:
                zones[str(new_zone_idx)] = self.create_grid_template_zone(zone_num)
            player["cursor"]["zone"] = new_zone_idx
            player["cursor"]["position"] = self.get_zone_entrance_pos(zone_num)
            self._notify_leave_node_triggers(zone_idx, node_obj, new_zone_idx)
            return
        self._notify_leave_node_triggers(zone_idx, node_obj, None)

    def rlv2_finishBattleReward(self):
        super().rlv2_finishBattleReward()

    def rlv2_loseFragment(self):
        # 使用碎片：标记 used，累计权重（官服 fragment 语义；键名 fragmentIndex/type 兼容）
        index = (
            self.request_json.get("index")
            or self.request_json.get("fragmentIndex")
        )
        module = self.player_data["rlv2"]["current"]["module"].copy()
        fragment = dict(module.get("fragment") or {})
        fragments = dict(fragment.get("fragments") or {})
        if index in fragments:
            entry = dict(fragments[index])
            entry["used"] = true
            fragments[index] = entry
            fragment["fragments"] = fragments
            fragment["totalWeight"] = fragment.get("totalWeight", 0) - entry.get(
                "weight", 0
            )
        module["fragment"] = fragment
        self.player_data["rlv2"]["current"]["module"] = module

    def rlv2_upgradeNode(self):
        # 节点强化：按类型推进 currUpgradeIndex（官服新格式 nodeType，旧格式 type 兼容）
        node_type = self.request_json.get("type") or self.request_json.get("nodeType")
        module = self.player_data["rlv2"]["current"]["module"].copy()
        node_upgrade = dict(module.get("nodeUpgrade") or {})
        info_map = dict(node_upgrade.get("nodeTypeInfoMap") or {})
        info = dict(info_map.get(node_type) or {})
        if info:
            info["currUpgradeIndex"] = min(
                info.get("currUpgradeIndex", 0) + 1,
                max(0, len(info.get("upgradeList", [])) - 1),
            )
            info_map[node_type] = info
            node_upgrade["nodeTypeInfoMap"] = info_map
            module["nodeUpgrade"] = node_upgrade
            self.player_data["rlv2"]["current"]["module"] = module

    def get_stage_buff_lst(self, floor_difficulty):
        stage_id = self.request_json["stageId"]

        stage_floor = self.get_stage_floor(stage_id)

        stage_buff_lst = []

        floor_difficulty_rate = 1 + 0.01 * floor_difficulty

        stage_buff_lst += [
            {
                "key": "zone_into_buff",
                "blackboard": [
                    {"key": "buff", "valueStr": "global_buff_normal"},
                    {"key": "key", "valueStr": "enemy_atk_down"},
                    {"key": "atk", "value": floor_difficulty_rate},
                    {"key": "selector.profession", "valueStr": "none"},
                ],
            },
            {
                "key": "zone_into_buff",
                "blackboard": [
                    {"key": "buff", "valueStr": "global_buff_normal"},
                    {"key": "key", "valueStr": "enemy_max_hp_down"},
                    {"key": "max_hp", "value": floor_difficulty_rate},
                    {"key": "selector.profession", "valueStr": "none"},
                ],
            },
        ]

        return stage_buff_lst


class Rlv2Theme5BasicManager(Rlv2BasicManager):
    STAGES_PER_ZONE = 8
    # 官服抓包拓扑（rogue_5 岁的界园志异）： zone_1 双入口 8 节点、
    # 事件 INCIDENT=32、月度任务 BATTLE_SHOP=4096、终局 FINAL=2^20、
    # 许愿 WISH=512、献祭 SACRIFICE=1024、特殊区 SPECIAL_ZONE=2^19
    # 官服通关抓包六层拓扑（capture_r5deep/）：索引 = zone_idx - 1000
    # 0=zone_1  1=天空层(zone_sky_1)  2=zone_2  3=zone_3  4=zone_4  5=zone_5
    # 条目: (id, pos, type, next, content[, visibility])  content 另含 EXIT/BOSS_EXIT/SCENE_EXIT/PORTAL
    ZONE_TEMPLATES = {
        0: [
            ("0", (0, 0), 1, ["100"], "BATTLE"),
            ("1", (0, 1), 1, ["101"], "BATTLE"),
            ("100", (1, 0), 512, ["200", "101"], "SCENE"),
            ("101", (1, 1), 32, ["201", "202", "100"], "SCENE"),
            ("200", (2, 0), 4096, ["300"], "SHOP"),
            ("201", (2, 1), 4096, ["300"], "SHOP"),
            ("202", (2, 2), 4096, ["300"], "SHOP"),
            ("300", (3, 0), 1048576, [], "PORTAL"),
        ],
        1: [  # 天空层：自由探索，节点到达触发 sky 事件
            ("0", (0, 0), 0, ["100", "1"], "SCENE"),
            ("1", (0, 1), 0, ["101"], "SCENE"),
            ("2", (0, 2), 0, ["102", "3"], "SCENE"),
            ("3", (0, 3), 0, ["4"], "SCENE"),
            ("4", (0, 4), 0, ["104"], "SCENE"),
            ("100", (1, 0), 0, ["101", "200"], "SCENE"),
            ("101", (1, 1), 0, ["102"], "SCENE"),
            ("102", (1, 2), 0, ["202"], "SCENE"),
            ("103", (1, 3), 0, ["203", "104"], "SCENE"),
            ("104", (1, 4), 0, [], "SCENE"),
            ("200", (2, 0), 0, ["201", "300"], "SCENE"),
            ("201", (2, 1), 0, ["202"], "SCENE"),
            ("202", (2, 2), 0, ["203", "302"], "SCENE"),
            ("203", (2, 3), 0, ["204"], "SCENE"),
            ("204", (2, 4), 0, [], "SCENE"),
            ("300", (3, 0), 0, ["400"], "SCENE"),
            ("301", (3, 1), 0, ["302", "401"], "SCENE"),
            ("302", (3, 2), 0, ["303"], "SCENE"),
            ("303", (3, 3), 0, [], "SCENE"),
            ("304", (3, 4), 0, ["404"], "SCENE"),
            ("400", (4, 0), 0, ["500"], "SCENE"),
            ("401", (4, 1), 0, ["402"], "SCENE"),
            ("402", (4, 2), 0, ["403"], "SCENE"),
            ("403", (4, 3), 0, ["404", "503"], "SCENE"),
            ("404", (4, 4), 0, [], "SCENE"),
            ("500", (5, 0), 0, [], "SKY_EXIT"),
            ("503", (5, 3), 0, [], "SKY_EXIT"),
        ],
        2: [
            ("0", (0, 0), 524288, ["100"], "SCENE"),
            ("1", (0, 1), 524288, ["101", "102", "103"], "SCENE"),
            ("100", (1, 0), 1, ["200", "201"], "BATTLE"),
            ("101", (1, 1), 1048576, ["201", "202"], None),
            ("102", (1, 2), 1, ["202", "103"], "BATTLE"),
            ("103", (1, 3), 2, ["203", "102"], "BATTLE"),
            ("200", (2, 0), 32, ["300"], "SCENE"),
            ("201", (2, 1), 1, ["300"], "BATTLE"),
            ("202", (2, 2), 1, ["300", "203"], "BATTLE"),
            ("203", (2, 3), 32, ["301", "202"], "SCENE"),
            ("300", (3, 0), 512, [], "SCENE_EXIT"),
            ("301", (3, 1), 512, [], "SCENE_EXIT"),
        ],
        3: [
            ("0", (0, 0), 32, ["100"], "SCENE"),
            ("1", (0, 1), 1, ["101"], "BATTLE"),
            ("2", (0, 2), 1, ["102"], "BATTLE"),
            ("100", (1, 0), 1, ["200", "201", "202", "101"], "BATTLE"),
            ("101", (1, 1), 1, ["202", "100", "102"], "BATTLE"),
            ("102", (1, 2), 1, ["202", "203", "101"], "BATTLE"),
            ("200", (2, 0), 1, ["300", "201"], "BATTLE"),
            ("201", (2, 1), 2, ["301", "200"], "BATTLE"),
            ("202", (2, 2), 524288, ["302"], "SCENE"),
            ("203", (2, 3), 32, ["303"], "SCENE"),
            ("300", (3, 0), 4096, ["400"], "SHOP"),
            ("301", (3, 1), 16, ["400", "302"], "SCENE"),
            ("302", (3, 2), 1024, ["400", "301"], "SCENE"),
            ("303", (3, 3), 1048576, ["400"], None),
            ("400", (4, 0), 4, [], "BOSS_EXIT"),
        ],
        4: [
            ("0", (0, 0), 32, ["100", "101", "102"], "SCENE"),
            ("1", (0, 1), 32, ["102", "103"], "SCENE"),
            ("100", (1, 0), 16, ["200"], "SCENE"),
            ("101", (1, 1), 1, ["201", "102"], "BATTLE"),
            ("102", (1, 2), 1024, ["202", "101"], "SCENE"),
            ("103", (1, 3), 1, ["203"], "BATTLE"),
            ("200", (2, 0), 2, ["300", "201"], "BATTLE"),
            ("201", (2, 1), 4096, ["300", "200"], "SHOP"),
            ("202", (2, 2), 1, ["300"], "BATTLE"),
            ("203", (2, 3), 1, ["301"], "BATTLE"),
            ("300", (3, 0), 32, ["400"], "SCENE"),
            ("301", (3, 1), 524288, ["401"], "SCENE"),
            ("400", (4, 0), 1048576, [], "EXIT"),
            ("401", (4, 1), 1048576, [], "EXIT"),
        ],
        5: [
            ("0", (0, 0), 1, ["100", "101"], "BATTLE"),
            ("1", (0, 1), 32, ["102"], "SCENE"),
            ("2", (0, 2), 32, ["103"], "SCENE"),
            ("100", (1, 0), 1, ["200", "101"], "BATTLE"),
            ("101", (1, 1), 1, ["201", "100"], "BATTLE"),
            ("102", (1, 2), 2, ["201"], "BATTLE"),
            ("103", (1, 3), 1, ["202", "203"], "BATTLE"),
            ("200", (2, 0), 1024, ["300", "201"], "SCENE"),
            ("201", (2, 1), 512, ["301", "302", "303", "200"], "SCENE"),
            ("202", (2, 2), 524288, ["303"], "SCENE"),
            ("203", (2, 3), 4096, ["303"], "SHOP"),
            ("300", (3, 0), 16, ["400", "301"], "SCENE"),
            ("301", (3, 1), 32, ["401", "300"], "SCENE"),
            ("302", (3, 2), 1048576, ["402"], None),
            ("303", (3, 3), 32, ["402"], "SCENE"),
            ("400", (4, 0), 32768, ["500"], "SCENE"),
            ("401", (4, 1), 32768, ["500"], "SCENE"),
            ("402", (4, 2), 32768, ["500"], "SCENE"),
            ("500", (5, 0), 4, [], "BOSS_EXIT"),
        ],
    }
    STAGES_PER_ZONE = 8
    # 官服抓包拓扑（rogue_5 岁的界园志异）： zone_1 双入口 8 节点、
    # 事件 INCIDENT=32、月度任务 BATTLE_SHOP=4096、终局 FINAL=2^20、
    # 许愿 WISH=512、献祭 SACRIFICE=1024、特殊区 SPECIAL_ZONE=2^19
    def get_template_stage_ids(self, zone_num):
        stage_id_lst = []
        for stage_id, stage_obj in const_json_loader[ROGUELIKE_TOPIC_TABLE][
            "details"
        ][self.theme_id]["stages"]:
            stage_id_lst.append(stage_id)
        random.shuffle(stage_id_lst)
        return self.pick_stage_ids_for_zone(stage_id_lst, zone_num)

    def _is_agent_squad(self):
        game = dict(self.player_data["rlv2"]["current"]["game"] or {})
        return game.get("squadId") == self.AGENT_SQUAD_ID

    AGENT_SQUAD_ID = "rogue_5_squad_agent"

    def _agent_start_scene(self):
        player = self.player_data["rlv2"]["current"]["player"]
        player["state"] = "PENDING"
        player["pending"] = [
            {
                "index": self.next_pending_index(),
                "type": "SCENE",
                "content": {
                    "scene": {
                        "id": "scene_ro5_agent_start",
                        "choices": {
                            "choice_agent_relic": 1,
                            "choice_agent_ticket": 1,
                            "choice_agent_tongbao": 1,
                        },
                        "choiceAdditional": {},
                    }
                },
            }
        ]

    def _agent_tongbao_draw(self):
        """代理人掷通宝：真投签（袋内随机 3 枚 isDrawn，DRAW_COPPER 待办）。

        结果判定（路标/私服约定）：出花钱→随机收藏品；厉钱→3 票券；
        衡钱→3 希望；其余→1 源石锭×枚。结果在 copperConfirmDraw 后结算。
        """
        pend_obj = self.copper_draw_pending_obj(
            "rogue_5_coppergroup_agent", "rogue_5_copperevent_agent", []
        )
        if pend_obj is null:
            # 无袋兜底：直接给随机收藏品
            self.grant_random_relic()
            player = self.player_data["rlv2"]["current"]["player"]
            player["pending"] = []
            player["state"] = "WAIT_MOVE"
            return
        # 记录本局代理人投签结果标记（confirmDraw 后按 drawn 族结算）
        self._agent_tongbao_pending = true
        player = self.player_data["rlv2"]["current"]["player"]
        pending_plain = player["pending"].copy()
        pending_plain.append(pend_obj)
        player["pending"] = pending_plain
        player["state"] = "PENDING"

    def _resolve_agent_choice(self, choice_id):
        if not choice_id or not choice_id.startswith("choice_agent"):
            return false
        if choice_id == "choice_agent_relic":
            self.grant_random_relic()
        elif choice_id == "choice_agent_ticket":
            self.grant_random_ticket()
        elif choice_id == "choice_agent_tongbao":
            # 真投签：推 DRAW_COPPER，confirmDraw 后按族结算
            self._agent_tongbao_draw()
            return
        elif choice_id.startswith("choice_agent_aid_"):
            aid = choice_id[len("choice_agent_aid_"):]
            prop = self.player_data["rlv2"]["current"]["player"]["property"]
            if aid == "gold8":
                prop["gold"] = int(prop["gold"]) + 8
            elif aid == "hope3":
                prop["population"]["max"] = int(prop["population"]["max"]) + 3
            elif aid == "ticket":
                self.grant_random_ticket()
            else:
                self.grant_random_relic()
        player = self.player_data["rlv2"]["current"]["player"]
        player["pending"] = []
        player["state"] = "WAIT_MOVE"
        return true

    AGENT_AID_POOL = ["gold8", "relic", "ticket", "hope3"]

    def get_template_for_zone(self, zone_num):
        # 树洞种子：天空层每局随机生长（同一实例保持同一张图）
        if zone_num == 1:
            cache = getattr(self, "_sky_template_cache", None)
            if cache is None:
                cache = {}
                self._sky_template_cache = cache
            if zone_num not in cache:
                tmpl = None
                for _ in range(8):
                    cand = self.generate_sky_template()
                    ids = {e[0] for e in cand}
                    # 校验：边引用闭合、入口 (0,y) 存在、至少一个出口
                    if all(nid in ids for e in cand for nid in e[3])                             and any(e[1][0] == 0 for e in cand)                             and any(e[4] == "SKY_EXIT" for e in cand):
                        tmpl = cand
                        break
                if tmpl is None:
                    # 兜底：官方固定天空图
                    tmpl = self.ZONE_TEMPLATES[1]
                cache[zone_num] = tmpl
            return cache[zone_num]
        # 六层官方拓扑一一对应，超出部分循环使用（镜像增加变化）
        base = self.ZONE_TEMPLATES.get(zone_num, None)
        if base is None:
            base = self.ZONE_TEMPLATES[zone_num % len(self.ZONE_TEMPLATES)]
            if zone_num % 2 == 1:
                return self.make_template_variant(base, mirror_y=True)
        return base

    ZONE_ID_MAP = {
        0: "zone_1",
        1: "zone_sky_1",
        2: "zone_2",
        3: "zone_3",
        4: "zone_4",
        5: "zone_5",
    }
    OFFICIAL_STAGES = {
        0: {"0": "ro5_n_1_6", "1": "ro5_n_1_2"},
        2: {"103": "ro5_e_2_2"},
        3: {"1": "ro5_n_3_6", "2": "ro5_n_3_5", "400": "ro5_b_2"},
        5: {"0": "ro5_n_5_1", "500": "ro5_b_4"},
    }

    def generate_sky_template(self):
        """树洞种子生成（Wiki：界园树洞模拟=种子生成+节点探索+自定义树洞）。

        每局随机长出一片自由探索天空图：4~7 列 × 4~6 行网格，剪除少量内部格，
        正交相邻双向连通（自由探索），右缘 2~3 个 SKY_EXIT，列 0 完整保留作入口带。
        仿官服抓包天空层风格（type 0 自由探索 + SCENE + SKY_EXIT）。
        """
        cols = random.randint(5, 7)
        rows = random.randint(4, 6)
        keep = {(c, r) for c in range(cols) for r in range(rows)}
        for _ in range(random.randint(0, 3)):
            cands = [q for q in keep if 0 < q[0] < cols - 1]
            cand = random.choice(cands) if cands else None
            if cand is not None:
                trial = keep - {cand}
                if trial:
                    keep = trial
        template = []
        exit_count = 0
        for c in range(cols):
            for r in range(rows):
                if (c, r) not in keep:
                    continue
                nid = str(r) if c == 0 else f"{c}0{r}"
                neighbors = []
                for dc, dr in ((1, 0), (0, 1), (-1, 0), (0, -1)):
                    nb = (c + dc, r + dr)
                    if nb in keep:
                        neighbors.append(str(nb[1]) if nb[0] == 0 else f"{nb[0]}0{nb[1]}")
                content = "SCENE"
                if c == cols - 1 and exit_count < 2:
                    # 官服天空层恒 2 个出口（抓包 zone_sky_1 实证）
                    content = "SKY_EXIT"
                    exit_count += 1
                template.append((nid, (c, r), 0, neighbors, content))
        return template

    def create_grid_template_zone(self, zone_num):
        with _seeded_zone_rng(self.player_data, zone_num):
            return self._build_grid_template_zone_t5(zone_num)

    def _build_grid_template_zone_t5(self, zone_num):
        zone_idx = self.get_zone_idx(zone_num)
        template = self.get_template_for_zone(zone_num)
        pos_of_id = {nid: pos for nid, pos, *_ in template}
        stage_id_lst = self.get_template_stage_ids(zone_num)
        fallback_stages = list(stage_id_lst) or [
            sid
            for sid, _ in const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"][
                self.theme_id
            ]["stages"]
        ]
        fb_cursor = 0
        official = self.OFFICIAL_STAGES.get(zone_num, {})

        nodes = {}
        for entry in template:
            node_id, pos, node_type = entry[0], entry[1], entry[2]
            next_ids, content = entry[3], entry[4]
            base_content, is_zone_end = _split_template_content(content)
            node_obj = {
                "index": node_id,
                "pos": {"x": pos[0], "y": pos[1]},
                "next": [
                    {"x": pos_of_id[nid][0], "y": pos_of_id[nid][1]}
                    for nid in next_ids
                ],
                "type": node_type,
            }
            if base_content == "BOSS" or node_type == 4:
                node_obj["stage"] = official.get(
                    node_id,
                    stage_id_lst.pop()
                    if stage_id_lst
                    else (fallback_stages[fb_cursor % len(fallback_stages)] if fallback_stages else null),
                )
                fb_cursor += 1
            elif base_content == "BATTLE" or node_type in (1, 2):
                if node_id in official:
                    node_obj["stage"] = official[node_id]
                elif stage_id_lst:
                    node_obj["stage"] = stage_id_lst.pop(0)
                elif fallback_stages:
                    node_obj["stage"] = fallback_stages[fb_cursor % len(fallback_stages)]
                    fb_cursor += 1
            if is_zone_end:
                node_obj["zone_end"] = true
            if base_content and base_content not in ("BATTLE", "BOSS"):
                node_obj["_content_kind"] = base_content
            nodes[node_id] = node_obj

        return {
            "id": self.ZONE_ID_MAP.get(zone_num, f"zone_{zone_num + 1}"),
            "index": zone_idx,
            "nodes": nodes,
            "variation": [],
        }

    def get_node_content_kind(self):
        cursor = self.player_data["rlv2"]["current"]["player"]["cursor"]
        zone_idx = cursor["zone"]
        pos_raw = cursor["position"]
        pos_plain = pos_raw.copy() if hasattr(pos_raw, "copy") else pos_raw
        node_idx = self.get_node_idx(pos_plain["x"], pos_plain["y"])
        is_studio_custom, studio_kind = _resolve_studio_custom_node_kind(
            self.player_data, zone_idx, node_idx
        )
        if is_studio_custom:
            return studio_kind
        # 严格从已持久化地图节点解析，禁止在移动请求时重新生成天空层模板
        zone_plain, persisted_node = _find_persisted_zone_and_node(
            self.player_data, zone_idx, node_idx, pos_plain
        )
        if isinstance(persisted_node, dict):
            if persisted_node.get("stage"):
                return None
            saved_kind, _ = _split_template_content(persisted_node.get("_content_kind"))
            if saved_kind and saved_kind not in ("BATTLE", "BOSS"):
                return saved_kind
            node_type = persisted_node.get("type")
            is_end = bool(persisted_node.get("zone_end"))
            zone_id = str((zone_plain or {}).get("id") or "")
            if node_type in (1, 2, 4):
                return None
            if node_type in (8, 4096):
                return "SHOP"
            if node_type == 64:
                return "TREASURE"
            if node_type == 8192:
                return "PORTAL"
            if zone_id == "zone_sky_1" or (zone_idx - 1000 == 1 and node_type == 0):
                return "FINAL" if is_end else "SCENE"
            if node_type in (32, 512, 1024, 16, 128, 2048, 16384, 32768, 65536, 524288):
                return "SCENE"
            if is_end:
                return "FINAL"
            return None
        return None

    def push_scene_by_id(self, scene_id):
        scene_prefix = scene_id[len("scene_"):]
        if scene_prefix.endswith("_enter"):
            scene_prefix = scene_prefix[: -len("_enter")]
        choice_prefix = f"choice_{scene_prefix}"

        all_choices = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"][
            self.theme_id
        ]["choices"]

        choices_dict = {}
        choice_additional = {}
        for choice_id, choice_obj in all_choices:
            if not choice_id.startswith(choice_prefix):
                continue
            choices_dict[choice_id] = self.evaluate_choice_state(choice_id, choice_obj)
            choice_additional[choice_id] = self.compose_choice_additional(
                choice_id, choice_obj
            )

        if not choices_dict:
            return

        player = self.player_data["rlv2"]["current"]["player"]
        player["state"] = "PENDING"
        player["pending"] = [
            {
                "index": "e_30",
                "type": "SCENE",
                "content": {
                    "scene": {
                        "id": scene_id,
                        "choices": choices_dict,
                        "choiceAdditional": choice_additional,
                    }
                },
            }
        ]

    def push_final_scene(self):
        # 界园出口：许愿/天空出口场景，回退通用事件
        scenes = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"][self.theme_id][
            "choiceScenes"
        ]
        theme_prefix = f"scene_ro{self.get_theme_num_id()}_"
        candidates = [
            sid
            for sid, scene_obj in scenes
            if sid.startswith(theme_prefix)
            and ("final" in sid or "wish" in sid or "sky" in sid)
        ]
        if candidates:
            self.push_scene_by_id(random.choice(candidates))
        else:
            self.push_event_scene()

    def push_event_scene(self):
        scenes = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"][self.theme_id][
            "choiceScenes"
        ]
        theme_prefix = f"scene_ro{self.get_theme_num_id()}_"
        candidates = [
            sid
            for sid, scene_obj in scenes
            if sid.startswith(theme_prefix)
            and "final" not in sid
            and "portal" not in sid
        ]
        if not candidates:
            return
        self.push_scene_by_id(random.choice(candidates))

    def push_portal_scene(self):
        # zone_1 出口：传送门场景（官方 portal1）
        scenes = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"][self.theme_id][
            "choiceScenes"
        ]
        portal = [
            sid
            for sid, scene_obj in scenes
            if "portal" in sid and sid.endswith("_enter")
        ]
        if portal:
            self.push_scene_by_id(random.choice(portal))
        else:
            self.push_event_scene()

    # ─────────────────────────────────────────────────────────────
    # 界园铜钱（2026-10-05 按 capture_r5deep 官服通关全程抓包 + 表 copper 段重写）
    # 官方语义：
    #   袋上限 7；createGame 播 6 枚 B 族签，chooseInitialRelic 补 1 枚
    #   投签 = 从袋中随机标 3 枚 isDrawn，confirmDraw 仅关待办（标记保留）
    #   层转换（zone_end）= 投出的签被消耗，补 3 枚新 B 族签，再投 3 枚
    #   CHANGE_COPPER 待办（奖励/场景发 change_copper 物品触发）= 换签机会：
    #     待办预定 newCopper，copper/change 移除指定签、加入 newCopper（袋数不变）
    #   签 id：rogue_5_copper_<族>_<组>_<suffix>，suffix _a=无镀层 _b.._k=gild_1..10
    # ─────────────────────────────────────────────────────────────
    COPPER_BAG_MAX = 7
    COPPER_DRAW_NUM = 3
    COPPER_POOL_CACHE = {}

    def get_copper_base_ids(self, families="B"):
        # 各族基础签 id 列表（_a 无镀层变体）；表内无抽签权重，官服运行时合成
        cache = Rlv2Theme5BasicManager.COPPER_POOL_CACHE
        if not cache:
            copper = const_json_loader[ROGUELIKE_TOPIC_TABLE]["modules"][
                self.theme_id
            ]["copper"]
            groups = sorted({v["groupId"] for k, v in copper["copperData"]})
            cache["families"] = {
                fam: [
                    g + "_a"
                    for g in groups
                    if g.startswith("rogue_5_copper_%s_" % fam)
                ]
                for fam in "BFPRUSE"
            }
            cache["change_map"] = dict(copper["changeCopperMap"])
            cache["divine_pairs"] = [
                (v["groupId"], v["eventId"])
                for k, v in copper["copperDivineData"]
                if str(v["groupId"]).startswith("rogue_5_coppergame")
            ]
        out = []
        for fam in families:
            out += cache["families"].get(fam, [])
        return out

    def copper_bag_views(self):
        # 返回 (活 OverlayJson 视图, 纯对象副本)；涉及删除的写操作必须走 OverlayJson
        module = self.player_data["rlv2"]["current"]["module"]
        if "copper" not in module:
            return None, None
        copper = module["copper"]
        if "bag" not in copper:
            return None, None
        return copper["bag"], copper["bag"].copy()

    def copper_bag_plain(self):
        return self.copper_bag_views()[1]

    def copper_next_index(self, bag):
        mx = -1
        for k in bag:
            try:
                mx = max(mx, int(str(k).split("_")[1]))
            except (ValueError, IndexError):
                pass
        return "c_%d" % (mx + 1)

    def copper_new_entry(self, coin_id):
        return {
            "id": coin_id,
            "isDrawn": false,
            "layer": -1,
            "countDown": -1,
            "ts": int(time.time()),
        }

    def copper_seed_bag(self, count, families="B"):
        pool = self.get_copper_base_ids(families)
        bag = {}
        for _ in range(count):
            bag[self.copper_next_index(bag)] = self.copper_new_entry(
                random.choice(pool)
            )
        module = self.player_data["rlv2"]["current"]["module"].copy()
        module["copper"] = {"bag": bag, "redrawCost": 1, "redrawFreezeCnt": 0}
        self.player_data["rlv2"]["current"]["module"] = module

    def copper_add_coin(self, bag, coin_id):
        if len(bag) >= self.COPPER_BAG_MAX:
            return None
        idx = self.copper_next_index(bag)
        bag[idx] = self.copper_new_entry(coin_id)
        return idx

    def copper_mark_drawn(self, bag_overlay, bag_plain):
        # 投签：随机标 3 枚 isDrawn（经 OverlayJson 写入，避免整体重写冲掉删除标记）
        keys = list(bag_plain.keys())
        drawn = random.sample(keys, min(self.COPPER_DRAW_NUM, len(keys)))
        for k in drawn:
            entry = dict(bag_plain[k])
            entry["isDrawn"] = true
            bag_overlay[k] = entry
            bag_plain[k] = entry
        return drawn

    def copper_draw_pending_obj(self, divine_group, divine_event, exchange_info):
        bag_overlay, bag_plain = self.copper_bag_views()
        if bag_overlay is None:
            return null
        drawn = self.copper_mark_drawn(bag_overlay, bag_plain)
        return {
            "index": self.next_pending_index(),
            "type": "DRAW_COPPER",
            "content": {
                "drawCopper": {
                    "copper": drawn,
                    "divineGroupId": divine_group,
                    "divineEventId": divine_event,
                    "hitReason": {},
                    "exchangeInfo": exchange_info,
                }
            },
        }

    def copper_nextlevel_exchange_info(self):
        # 官服样本：gain 恒为 B_01_a，cost 为随机 B 族签；约半数投签附带
        if random.random() < 0.5:
            return []
        pool = self.get_copper_base_ids("B")
        return [
            {"cost": random.choice(pool), "gain": "rogue_5_copper_B_01_a"}
            for _ in range(random.randint(1, 3))
        ]

    def copper_push_nextlevel_draw(self, with_exchange=false):
        # 层转换投签（官服 portal/层出口实证）：消耗已投签、补 3 枚新签、再投 3 枚
        # 删除必须经 DeltaJsonDeleteOp 登记（wire: deleted.module.copper.bag=["c_N"]），
        # 且之后不得做 bag/module 级整体重写（会清掉删除标记）
        bag_overlay, bag_plain = self.copper_bag_views()
        if bag_overlay is None:
            return null
        for k in [k for k, v in bag_plain.items() if v.get("isDrawn")]:
            bag_overlay[k] = DeltaJsonDeleteOp
            del bag_plain[k]
        pool = self.get_copper_base_ids("B")
        for _ in range(self.COPPER_DRAW_NUM):
            if len(bag_plain) >= self.COPPER_BAG_MAX:
                break
            idx = self.copper_next_index(bag_plain)
            entry = self.copper_new_entry(random.choice(pool))
            bag_plain[idx] = entry
            bag_overlay[idx] = entry
        exchange = self.copper_nextlevel_exchange_info() if with_exchange else []
        return self.copper_draw_pending_obj(
            "rogue_5_nextlevel_1", "rogue_5_levelEVE_2", exchange
        )

    def copper_push_coppergame_draw(self):
        # 天空区神签事件（官服 heaven5_1/lokk56_6 选项实证）：投 3 枚，不消耗不补签
        bag = self.copper_bag_plain()
        if bag is None:
            return null
        pairs = Rlv2Theme5BasicManager.COPPER_POOL_CACHE.get("divine_pairs") or []
        if pairs:
            divine_group, divine_event = random.choice(pairs)
        else:
            divine_group, divine_event = (
                "rogue_5_coppergame_7",
                "rogue_5_copperEve_17",
            )
        return self.copper_draw_pending_obj(divine_group, divine_event, [])

    def compose_choice_extra_pendings(self, scene_id, choice_id):
        # 换签机会：场景效果发放的 change_copper 物品
        extra = list(getattr(self, "_pending_change_copper", []))
        self._pending_change_copper = []
        # 天空区神签事件选项
        if (
            self.copper_bag_plain() is not None
            and choice_id != "choice_leave"
            and ("heaven" in choice_id or "lokk" in choice_id)
        ):
            pend = self.copper_push_coppergame_draw()
            if pend is not None:
                extra.append(pend)
        return extra

    def apply_copper_token(self, item_id, cnt):
        # change_copper_X 物品 = 换签机会：记入暂存，由 compose/flush 推待办
        # （场景链会整体替换 pending，直接推会被冲掉）
        change_map = Rlv2Theme5BasicManager.COPPER_POOL_CACHE.get("change_map") or {}
        coin_id = change_map.get(item_id)
        if coin_id is None:
            return
        if not hasattr(self, "_pending_change_copper"):
            self._pending_change_copper = []
        self._pending_change_copper.append(
            {
                "index": self.next_pending_index(),
                "type": "CHANGE_COPPER",
                "content": {"changeCopper": {"newCopper": coin_id}},
            }
        )

    def rlv2_createGame(self):
        super().rlv2_createGame()
        # 官服开局铜钱袋：6 枚 B 族基础签（createGame 抓包实证）
        self.copper_seed_bag(6, "B")
        # 私服扩展：可选开局分队（squadId=rogue_5_squad_agent 即代理人分队）
        squad_id = self.request_json.get("squadId")
        if squad_id:
            game = dict(self.player_data["rlv2"]["current"]["game"] or {})
            game["squadId"] = squad_id
            self.player_data["rlv2"]["current"]["game"] = game

    def rlv2_chooseInitialRelic(self):
        super().rlv2_chooseInitialRelic()
        # 官服：选初始收藏品时补 1 枚 B 族签（袋子到 7）
        bag_overlay, bag_plain = self.copper_bag_views()
        if bag_overlay is None:
            return
        idx = self.copper_add_coin(bag_plain, random.choice(self.get_copper_base_ids("B")))
        if idx is not None:
            bag_overlay[idx] = bag_plain[idx]

    def rlv2_finishEvent(self):
        super().rlv2_finishEvent()

        # 界园：官方六层拓扑 + 界园志异循环层（关卡表到第 10 层）
        # OverlayJson dict 赋值是键级合并，先删旧 map 再写入
        self.player_data["rlv2"]["current"]["map"] = DeltaJsonDeleteOp
        new_zones = {}
        for zone_num in range(8):
            zone_obj = self.create_grid_template_zone(zone_num)
            new_zones[str(zone_obj["index"])] = zone_obj
        self.player_data["rlv2"]["current"]["map"] = {"zones": new_zones}

        self.player_data["rlv2"]["current"]["module"] = {
            "wrath": {"wraths": [], "newWrath": -1},
            "sky": {"zones": {}},
        }

        # 官服行为：地图生成后弹铜钱投签（袋 = createGame 播 6 枚 + 选收藏品补 1 枚）
        # 投 3 枚预示下一层（官服 e_7：nextlevel_1 / levelEVE_2，exchangeInfo 为空）
        if self.copper_bag_plain() is None:
            self.copper_seed_bag(7, "B")
        draw_pending = self.copper_draw_pending_obj(
            "rogue_5_nextlevel_1", "rogue_5_levelEVE_2", []
        )
        player = self.player_data["rlv2"]["current"]["player"]
        player["state"] = "PENDING"
        player["pending"] = player["pending"].copy() + [draw_pending]

        # 留存券库存（官服：inventory.stashRecruit 数组 + 上限字段）
        self.player_data["rlv2"]["current"]["inventory"]["stashRecruit"] = []
        self.player_data["rlv2"]["current"]["inventory"]["stashRecruitLimit"] = 4
        # 代理人分队：地图生成后推开头事件「真的？」
        if self._is_agent_squad():
            self._agent_start_scene()

    def rlv2_battleFinish(self):
        super().rlv2_battleFinish()

        has_custom_rewards = False
        try:
            c_node = self.get_cursor_node_obj()
            has_custom_rewards = bool(
                c_node is not None and "_studio_rewards" in c_node and c_node["_studio_rewards"]
            )
        except Exception:
            has_custom_rewards = False

        # 官服奖励池含换签机会（change_copper 物品，capture_r5deep e_36 实证）
        if not has_custom_rewards and random.random() < 0.4:
            player = self.player_data["rlv2"]["current"]["player"]
            pending_plain = player["pending"].copy()
            if pending_plain and pending_plain[0]["type"] == "BATTLE_REWARD":
                change_map = Rlv2Theme5BasicManager.COPPER_POOL_CACHE.get(
                    "change_map"
                ) or {}
                if change_map:
                    item_id = random.choice(list(change_map.keys()))
                    br = dict(pending_plain[0]["content"]["battleReward"])
                    rewards = [dict(r) for r in br["rewards"]]
                    rewards[0] = {
                        "index": rewards[0]["index"],
                        "items": [{"sub": 0, "id": item_id, "count": 1}],
                        "done": 0,
                    }
                    br["rewards"] = rewards
                    pending_plain[0] = {
                        "index": pending_plain[0]["index"],
                        "type": "BATTLE_REWARD",
                        "content": {"battleReward": br},
                    }
                    player["pending"] = pending_plain

    def leave_node(self):
        # 官方网格图：光标停在已清节点；FINAL 节点推进下一层
        player = self.player_data["rlv2"]["current"]["player"]
        zone_idx = player["cursor"]["zone"]
        pos_raw = player["cursor"]["position"]
        pos_plain = pos_raw.copy() if hasattr(pos_raw, "copy") else pos_raw
        node_idx = self.get_node_idx(pos_plain["x"], pos_plain["y"])
        zones = self.player_data["rlv2"]["current"]["map"]["zones"]
        _, node_obj = _find_persisted_zone_and_node(
            self.player_data, zone_idx, node_idx, pos_plain
        )
        if node_obj is None:
            return

        if self._handle_studio_clear_run_on_win(zone_idx, node_obj):
            return

        if "zone_end" in node_obj and node_obj["zone_end"]:
            if self._should_defer_to_studio_endless(zone_idx, node_obj):
                # Keep rogue_5 layer-transition copper draw pending if active;
                # on_rlv2_finish_battle_reward will spawn the endless zone once pending clears.
                draw_pending = self.copper_push_nextlevel_draw(with_exchange=true)
                if draw_pending is not None:
                    player["pending"] = player["pending"].copy() + [draw_pending]
                    player["state"] = "PENDING"
                return
            zone_num = zone_idx - 1000 + 1
            new_zone_idx = self.get_zone_idx(zone_num)
            if str(new_zone_idx) not in zones:
                zones[str(new_zone_idx)] = self.create_grid_template_zone(zone_num)
            player["cursor"]["zone"] = new_zone_idx
            player["cursor"]["position"] = self.get_zone_entrance_pos(zone_num)

            # 层转换投签（官服 portal 决策/层出口 choice_leave 响应实证）：
            # 消耗已投 3 枚、补 3 枚新签、再投 3 枚，DRAW_COPPER 与层推进同响应
            draw_pending = self.copper_push_nextlevel_draw(with_exchange=true)
            if draw_pending is not None:
                player["pending"] = player["pending"].copy() + [draw_pending]
                player["state"] = "PENDING"
            self._notify_leave_node_triggers(zone_idx, node_obj, new_zone_idx)
            return
        self._notify_leave_node_triggers(zone_idx, node_obj, None)

    def rlv2_finishBattleReward(self):
        super().rlv2_finishBattleReward()

    def rlv2_copperConfirmDraw(self):
        # 抽签确认：DRAW_COPPER 待办关闭（官服语义）
        player = self.player_data["rlv2"]["current"]["player"]
        pending_plain = player["pending"].copy()
        # 代理人掷通宝：判定投出签的镀层（花钱/厉钱/衡钱=特定 gild；无镀层=小奖）
        agent_draw = bool(getattr(self, "_agent_tongbao_pending", false)) and any(
            p.get("type") == "DRAW_COPPER" for p in pending_plain
        )
        drawn_ids = []
        if agent_draw:
            self._agent_tongbao_pending = false
            draw_p = next(p for p in pending_plain if p.get("type") == "DRAW_COPPER")
            drawn_ids = list(draw_p["content"]["drawCopper"].get("copper") or [])
        # 关闭 DRAW_COPPER 与未决的代理人开局场景
        pending_plain = [
            p
            for p in pending_plain
            if p.get("type") != "DRAW_COPPER"
            and "agent" not in str(
                (p.get("content") or {}).get("scene", {}).get("id", "")
                if isinstance(p.get("content"), dict)
                else ""
            )
        ]
        player["pending"] = pending_plain
        if not pending_plain:
            player["state"] = "WAIT_MOVE"
        if agent_draw:
            bag_views = self.copper_bag_views()
            bag_plain = bag_views[1] if bag_views else {}
            prop = player["property"]
            gild_fams = []
            for coin_key in drawn_ids:
                coin_obj = dict(bag_plain.get(coin_key) or {}) if bag_plain else {}
                cid = str(coin_obj.get("id") or "")
                # rogue_5_copper_<族>_<组>_<suffix>：suffix _b.._k = gild_1..10
                suffix = cid.rsplit("_", 1)[-1]
                gild_fams.append(suffix)
            gild_hits = sum(1 for s in gild_fams if s != "a")
            if gild_hits >= 3:
                # 三枚带镀层：大奖 3 票券 + 3 收藏品（厉钱/衡钱/花钱的私服近似）
                for _ in range(3):
                    self.grant_random_ticket()
                for _ in range(3):
                    self.grant_random_relic()
            elif gild_hits > 0:
                for _ in range(gild_hits):
                    self.grant_random_relic()
            else:
                # 全无镀层：每枚 1 源石锭
                prop["gold"] = int(prop["gold"]) + len(drawn_ids)
    def rlv2_copperChange(self):
        # 官服语义（capture_r5deep 换签账本实证）：移除指定签，加入 CHANGE_COPPER
        # 待办预定的 newCopper（无待办时随机非 B 族签），袋数保持不变。
        # 删除经 DeltaJsonDeleteOp 登记（官服 wire 格式 bag:["c_N"]，flush 生成）
        index = self.request_json["index"]
        bag_overlay, bag_plain = self.copper_bag_views()
        if bag_overlay is None or index not in bag_plain:
            return

        player = self.player_data["rlv2"]["current"]["player"]
        pending_plain = player["pending"].copy()
        new_coin_id = null
        for p in pending_plain:
            if p.get("type") == "CHANGE_COPPER":
                new_coin_id = p["content"]["changeCopper"]["newCopper"]
                pending_plain = [q for q in pending_plain if q is not p]
                break
        if new_coin_id is null:
            new_coin_id = random.choice(self.get_copper_base_ids("FPRUSE"))

        bag_overlay[index] = DeltaJsonDeleteOp
        del bag_plain[index]
        idx = self.copper_next_index(bag_plain)
        entry = self.copper_new_entry(new_coin_id)
        bag_plain[idx] = entry
        bag_overlay[idx] = entry

        player["pending"] = pending_plain
        if not pending_plain:
            player["state"] = "WAIT_MOVE"

    def rlv2_stashRecruitTicket(self):
        # 留存券：从招募库存移除，进 stashRecruit 数组（必须显式删除 OverlayJson 原键，防复制券）
        ticket_id = self.request_json.get("index")
        if not isinstance(ticket_id, str) or not ticket_id:
            return
        cur = self.player_data["rlv2"]["current"]
        inv = cur["inventory"].copy()
        recruit = dict(inv.get("recruit") or {})
        if ticket_id not in recruit:
            return

        ticket_item_id = recruit[ticket_id]["id"]
        limit = inv.get("stashRecruitLimit") or 0
        stashed = list(inv.get("stashRecruit") or [])
        if len(stashed) >= limit:
            return

        stashed.append(ticket_item_id)
        recruit.pop(ticket_id)

        from ..admin.snapshots import replace_overlay_dict

        replace_overlay_dict(cur["inventory"], "recruit", recruit)
        cur["inventory"]["stashRecruit"] = stashed

    def rlv2_useStashedTicket(self):
        # 使用留存券：生成一张新招募券并弹 RECRUIT 待办
        ticket_item_id = self.request_json["id"]
        cur = self.player_data["rlv2"]["current"]
        inv = cur["inventory"].copy()
        stashed = list(inv.get("stashRecruit") or [])
        if ticket_item_id not in stashed:
            return

        stashed.remove(ticket_item_id)
        inv["stashRecruit"] = stashed

        ticket_id = self.get_next_ticket_id()
        inv["recruit"] = dict(inv.get("recruit") or {})
        inv["recruit"][ticket_id] = {
            "index": ticket_id,
            "id": ticket_item_id,
            "state": 1,
            "list": self.get_ticket_char_obj_lst(ticket_item_id),
            "result": null,
            "ts": 1700000000,
            "from": "stash",
            "mustExtra": 0,
            "needAssist": false,
        }
        cur["inventory"] = inv

        player = cur["player"]
        pending_plain = player["pending"].copy()
        pending_plain.insert(
            0,
            {
                "index": "e_31",
                "type": "RECRUIT",
                "content": {"recruit": {"ticket": ticket_id}},
            },
        )
        player["pending"] = pending_plain

    def get_stage_buff_lst(self, floor_difficulty):
        stage_id = self.request_json["stageId"]

        stage_floor = self.get_stage_floor(stage_id)

        stage_buff_lst = []

        floor_difficulty_rate = 1 + 0.01 * floor_difficulty

        stage_buff_lst += [
            {
                "key": "zone_into_buff",
                "blackboard": [
                    {"key": "buff", "valueStr": "global_buff_normal"},
                    {"key": "key", "valueStr": "enemy_atk_down"},
                    {"key": "atk", "value": floor_difficulty_rate},
                    {"key": "selector.profession", "valueStr": "none"},
                ],
            },
            {
                "key": "zone_into_buff",
                "blackboard": [
                    {"key": "buff", "valueStr": "global_buff_normal"},
                    {"key": "key", "valueStr": "enemy_max_hp_down"},
                    {"key": "max_hp", "value": floor_difficulty_rate},
                    {"key": "selector.profession", "valueStr": "none"},
                ],
            },
        ]

        raidian_buff_lst = self.get_raidian_buff_lst(stage_floor)
        stage_buff_lst += raidian_buff_lst

        return stage_buff_lst

    def get_raidian_buff_lst(self, stage_floor):
        raidian_buff_lst = []

        if stage_floor > 1:
            stage_floor -= 1

            raidian_buff_lst += [
                {
                    "key": "char_attribute_add",
                    "blackboard": [
                        {"key": "max_deploy_count", "value": 2},
                        {
                            "key": "selector.char",
                            "valueStr": "enemy_1196_msfyin_2|enemy_1200_msfjin_2|enemy_1202_msfzhi_2|enemy_1208_msfji_2|enemy_1210_msfden_2|enemy_1198_msfshu_2",
                        },
                        {"key": "selector.profession", "valueStr": "none"},
                    ],
                },
            ]
        return raidian_buff_lst

    def rlv2_moveTo(self):
        super().rlv2_moveTo()
        if getattr(self, "_advanced_on_move_to", False):
            return
        # 代理人分队：非战斗节点资源收益（希望50%/锭80%/生命上限30%/留存券5%）
        if not self._is_agent_squad():
            return
        cur = self.player_data["rlv2"]["current"]
        zones = cur["map"].copy().get("zones") or {}
        zone_obj = zones.get(str(cur["player"]["cursor"]["zone"]))
        if zone_obj is None:
            return
        pos = cur["player"]["cursor"]["position"]
        node = None
        for nid, nd in dict(zone_obj["nodes"]).items():
            if dict(nd).get("pos") == pos:
                node = dict(nd)
                break
        if node is not None and node.get("type") in (1, 2, 4):
            return
        prop = cur["player"]["property"]
        if random.random() < 0.5:
            prop["population"]["max"] = int(prop["population"]["max"]) + 1
        if random.random() < 0.8:
            prop["gold"] = int(prop["gold"]) + 1
        if random.random() < 0.3:
            prop["hp"]["max"] = int(prop["hp"]["max"]) + 1
            prop["hp"]["current"] = int(prop["hp"]["current"]) + 1
        if random.random() < 0.05:
            inv = cur["inventory"].copy()
            inv["stashRecruitLimit"] = int(inv.get("stashRecruitLimit") or 0) + 1
            cur["inventory"] = inv

    def rlv2_selectChoice(self):
        player = self.player_data["rlv2"]["current"]["player"]
        pending_plain = player["pending"].copy()
        choice_id = self.request_json.get("choice") or ""
        if (
            pending_plain
            and pending_plain[0]["type"] == "SCENE"
            and str(pending_plain[0]["content"]["scene"].get("id") or "") == "scene_ro5_agent_start"
            and choice_id.startswith("choice_agent")
        ):
            self._resolve_agent_choice(choice_id)
            return
        super().rlv2_selectChoice()
        if (
            self._is_agent_squad()
            and not player["pending"].copy()
            and player["state"] == "WAIT_MOVE"
            and random.random() < 0.3
        ):
            aid = random.choice(self.AGENT_AID_POOL)
            self._resolve_agent_choice("choice_agent_aid_" + aid)


class Rlv2Theme6BasicManager(Rlv2BasicManager):


    def _utopia_active(self):
        """当前层是否为希望的沃土（r6 实托邦）"""
        cur = self.player_data["rlv2"]["current"]
        zones = cur["map"].copy().get("zones") or {}
        zone_obj = zones.get(str(cur["player"]["cursor"]["zone"]))
        if zone_obj is None:
            return false
        return true if "希望的沃土" in (dict(zone_obj).get("variation") or []) else false

    ZONE_SCOPED_BUFF_KEYS = {
        "zone_into_reward",
        "zone_into_reward_once",
        "zone_into_node_attach_buff",
        "zone_into_cost_once",
        "secret_into_reward",
        "secret_into_reward_once",
    }

    def get_owned_relic_battle_buffs(self):
        # 官服（capture_new r6）：作用域类 buff 注入当前 zone 字段
        buff_lst = super().get_owned_relic_battle_buffs()
        cursor = self.player_data["rlv2"]["current"]["player"]["cursor"]
        zones = self.player_data["rlv2"]["current"]["map"].copy().get("zones") or {}
        zone_obj = zones.get(str(cursor["zone"]))
        zone_id = zone_obj.get("id") if zone_obj is not None else None
        if not zone_id:
            return buff_lst
        out = []
        for b in buff_lst:
            b = dict(b)
            if b.get("key") in self.ZONE_SCOPED_BUFF_KEYS:
                bb = [dict(x) for x in (b.get("blackboard") or [])]
                if bb and all(x.get("key") != "zone" for x in bb):
                    bb.append({"key": "zone", "valueStr": zone_id})
                b["blackboard"] = bb
            out.append(b)
        return out    # 官服抓包拓扑（rogue_6 第一层 12 节点）：入口/通路 2^28、迷雾 UNKNOWN=256、
    # 出口(LIGHT)=2^23、明面战斗=1；content: BATTLE/SHOP/SCENE/FINAL
    GRID_ZONE_TEMPLATE = [
        ("1",   (0, 1), 268435456, 0, ["101"], None, None),
        ("100", (1, 0), 256, 1, ["200"], None, "SCENE"),
        ("101", (1, 1), 1, 0, ["1", "201"], "BATTLE", None),
        ("102", (1, 2), 256, 2, ["202"], "BATTLE", None),
        ("200", (2, 0), 268435456, 0, ["201", "300", "100"], None, None),
        ("201", (2, 1), 268435456, 0, ["301", "200", "202", "101"], None, None),
        ("202", (2, 2), 256, 2, ["102", "201", "302"], "BATTLE", None),
        ("300", (3, 0), 256, 2, ["200", "400", "301"], "BATTLE", None),
        ("301", (3, 1), 256, 1, ["201", "302", "300"], None, "SHOP"),
        ("302", (3, 2), 256, 1, ["202", "301", "402"], None, "SCENE"),
        ("400", (4, 0), 8388608, 0, ["300"], None, "FINAL"),
        ("402", (4, 2), 8388608, 0, ["302"], None, "FINAL"),
    ]
    GRID_ZONE_STEPS_LST = [5, 5, 6, 7, 8]  # 官服通关抓包实证（capture_new 2026-10-05，5 层）
    GRID_ZONE_STEPS = 5
    STAGES_PER_ZONE = 4

    def get_layer_steps(self, zone_num):
        return self.GRID_ZONE_STEPS_LST[
            min(zone_num, len(self.GRID_ZONE_STEPS_LST) - 1)
        ]

    def get_template_stage_ids(self, zone_num):
        stage_id_lst = []
        for stage_id, stage_obj in const_json_loader[ROGUELIKE_TOPIC_TABLE][
            "details"
        ][self.theme_id]["stages"]:
            stage_id_lst.append(stage_id)
        random.shuffle(stage_id_lst)
        return self.pick_stage_ids_for_zone(stage_id_lst, zone_num)

    def get_template_for_zone(self, zone_num):
        if zone_num % 2 == 1:
            return self.make_template_variant(
                self.GRID_ZONE_TEMPLATE, mirror_y=True
            )
        return self.GRID_ZONE_TEMPLATE

    def create_grid_template_zone(self, zone_num):
        with _seeded_zone_rng(self.player_data, zone_num):
            return self._build_grid_template_zone_t6(zone_num)

    def _build_grid_template_zone_t6(self, zone_num):
        zone_idx = self.get_zone_idx(zone_num)
        # 官服通关抓包拓扑优先（capture_new 2026-10-05，五层全量）；
        # 深于抓包数据的层用官方构造库生成（路标档案馆 4070 样本），
        # 再回退镜像模板
        # 官方构造库深层生成（zone_num >= 5：超出抓包的第 6 层起）
        if zone_num >= 5:
            zone_obj = self.create_construction_zone(zone_num, zone_idx)
            if zone_obj is not None:
                return zone_obj

        official = R6_OFFICIAL_ZONES.get(str(zone_idx))
        if official is not None:
            zone_obj = {
                "id": official["id"],
                "index": official["index"],
                "variation": official.get("variation") or [],
                "type": official.get("type") or 0,
                "nodes": {},
            }
            for node_id, node in official["nodes"].items():
                zone_obj["nodes"][node_id] = deepcopy(node)
            return zone_obj

        template = self.get_template_for_zone(zone_num)
        pos_of_id = {nid: pos for nid, pos, *_ in template}
        stage_id_lst = self.get_template_stage_ids(zone_num)
        fallback_stages = list(stage_id_lst) or [
            sid
            for sid, _ in const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"][
                self.theme_id
            ]["stages"]
        ]
        fb_cursor = 0

        nodes = {}
        for node_id, pos, node_type, visibility, next_ids, content, extra in template:
            node_obj = {
                "index": node_id,
                "pos": {"x": pos[0], "y": pos[1]},
                "next": [
                    {
                        "x": pos_of_id[nid][0],
                        "y": pos_of_id[nid][1],
                    }
                    for nid in next_ids
                ],
                "type": node_type,
                "visibility": visibility,
            }
            if content == "BATTLE" or node_type in (1, 2, 4):
                if stage_id_lst:
                    node_obj["stage"] = stage_id_lst.pop(0)
                elif fallback_stages:
                    node_obj["stage"] = fallback_stages[fb_cursor % len(fallback_stages)]
                    fb_cursor += 1
            if node_type == 8388608:
                node_obj["zone_end"] = true
            if extra is not None:
                base_extra, extra_end = _split_template_content(extra)
                if base_extra:
                    node_obj["_content_kind"] = base_extra
                if extra_end:
                    node_obj["zone_end"] = true
            nodes[node_id] = node_obj

        return {
            "id": f"zone_{zone_num + 1}",
            "index": zone_idx,
            "nodes": nodes,
            "variation": [],
        }

    def create_construction_zone(self, zone_num, zone_idx):
        """按官方构造库（形状+频次）生成超出抓包范围的深层区域。"""
        constructions = R6_CONSTRUCTIONS.get("constructions") or []
        if not constructions:
            return None
        tier_name = f"{'IVV'[min(zone_num - 5, 2)]} · 地图构造" if False else None
        # 深层统一用 V 层构造池（节点规模与终局层一致），按频次加权抽取
        pool = [c for c in constructions if (c.get("tier") or "").startswith("V ")]
        if not pool:
            return None
        weights = []
        for c in pool:
            m = re.search(r"([\d.]+)%", c.get("freq") or "")
            weights.append(float(m.group(1)) if m else 1.0)
        cons = random.choices(pool, weights=weights, k=1)[0]
        # 缓存本次选中的构造，保证 get_zone_entrance_pos 与建层一致
        cache = getattr(self, "_construction_cache", None)
        if cache is None:
            cache = {}
            self._construction_cache = cache
        cache[zone_num] = cons

        # SVG 坐标 → 网格：cx/cy 聚类为列/行
        xs = sorted({round(n["cx"]) for n in cons["nodes"]})
        ys = sorted({round(n["cy"]) for n in cons["nodes"]})
        col_of = {}
        for i, x in enumerate(xs):
            col_of[x] = i
        row_of = {}
        for i, y in enumerate(ys):
            row_of[y] = i

        nodes = {}
        type_weights = [(1, 14), (32, 8), (256, 40), (4096, 6), (16, 3)]
        battle_stages = self.get_template_stage_ids(zone_num)
        for i, n in enumerate(cons["nodes"]):
            col = col_of[round(n["cx"])]
            row = row_of[round(n["cy"])]
            node_id = self.get_node_idx(col, row)
            node_type = 268435456 if n["t"] == "S" else 256
            visibility = 0
            if n["t"] == "D":
                node_type = 4  # 险路恶敌
            elif n["t"] == "N":
                r = random.random()
                acc = 0
                for t_, w_ in type_weights:
                    acc += w_
                    if r <= acc / 71.0:
                        node_type = t_
                        break
            node_obj = {
                "index": node_id,
                "pos": {"x": col, "y": row},
                "next": [],
                "type": node_type,
                "visibility": visibility if node_type == 256 else 0,
            }
            if node_type in (1, 2, 4) and battle_stages:
                node_obj["stage"] = battle_stages.pop(0)
            nodes[node_id] = node_obj

        # 连线：构造库边表（端点已吸附为节点下标）
        cons_nodes = cons["nodes"]
        for a, b in cons.get("edges") or []:
            na, nb = cons_nodes[a], cons_nodes[b]
            ca, ra = col_of[round(na["cx"])], row_of[round(na["cy"])]
            cb, rb = col_of[round(nb["cx"])], row_of[round(nb["cy"])]
            ida = self.get_node_idx(ca, ra)
            idb = self.get_node_idx(cb, rb)
            if ida in nodes and idb in nodes:
                pos_b = {"x": cb, "y": rb}
                if pos_b not in nodes[ida]["next"]:
                    nodes[ida]["next"].append(pos_b)

        # 出口：最右列节点标记 zone_end 并挂 Boss 关卡
        max_col = max(n["pos"]["x"] for n in nodes.values())
        exits = [n for n in nodes.values() if n["pos"]["x"] == max_col]
        boss_stage = (
            f"ro6_b_{zone_num + 1}" if f"ro6_b_{zone_num + 1}" in const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"]["rogue_6"]["stages"] else null
        )
        for i, e in enumerate(exits):
            e["zone_end"] = true
            if i == 0 and boss_stage:
                e["stage"] = boss_stage
                e["type"] = 4

        zone_obj = {
            "id": f"zone_{zone_num + 1}",
            "index": zone_idx,
            "nodes": nodes,
            "variation": [],
        }
        # 实托邦变体（路标档案馆：N6+ 按保密等级 10~40% 概率，层分布加权）
        utopia = self.roll_utopia_variant(zone_num)
        if utopia:
            zone_obj["variation"] = [utopia]
        return zone_obj

    UTOPIA_NAMES = [
        "黑流地脉", "倾斜沙丘", "去温栏", "微型胶囊", "储藏室",
        "易碎同盟", "停止点", "弥散虚雾", "美丽新大地", "希望的沃土",
    ]

    def roll_utopia_variant(self, zone_num):
        """按官方概率 roll 实托邦变体；返回变体名或 None。

        生成概率（路标档案馆）：N6-11 层按保密等级 II~V = 20/30/30/30%，
        希望的沃土仅出现在 IV/V 层，美丽新大地为稀有（~1%）。
        """
        game_obj = dict(self.player_data["rlv2"]["current"]["game"] or {})
        grade = int(game_obj.get("modeGrade") or 0)
        if zone_num < 2:  # N0-N1 层无实托邦
            return None
        chance = 0.10 + min(int(grade), 12) * 0.015  # 10% ~ 28%
        if random.random() > chance:
            return None
        names = list(self.UTOPIA_NAMES)
        weights = [10.0] * len(names)
        weights[names.index("美丽新大地")] = 1.0  # 稀有
        layer_num = zone_num + 1
        idx = names.index("希望的沃土")
        if layer_num <= 3:
            weights[idx] = 0.0  # 沃土仅出现在 IV/V 及深层（V 层 7.02%）
        if sum(weights) <= 0:
            return None
        return random.choices(names, weights=weights, k=1)[0]

    UTOPIA_HOPE_BUFF = {
        # 沃土三档增益（层号 1-3 早期 / 4-6 中期 / 7+ 晚期）
        "early": (0.10, 0.10),
        "mid": (0.15, 0.20),
        "late": (0.20, 0.30),
    }

    def _hope_utopia_buff(self):
        zone_num = (
            self.player_data["rlv2"]["current"]["player"]["cursor"]["zone"] - 1000
        )
        atk, hp = self.UTOPIA_HOPE_BUFF[
            "early" if zone_num <= 3 else ("mid" if zone_num <= 6 else "late")
        ]
        return [
            {
                "key": "char_attribute_mul",
                "blackboard": [
                    {"key": "atk", "value": atk},
                    {"key": "max_hp", "value": hp},
                ],
            }
        ]

    def get_zone_entrance_pos(self, zone_num):
        # 优先从已持久化的目标层 nodes 推导入口（支持导演台热改/构造层/官方层）
        zone_idx = self.get_zone_idx(zone_num)
        try:
            zones_ov = self.player_data["rlv2"]["current"]["map"]["zones"]
            if str(zone_idx) in zones_ov:
                pos = self.get_zone_entrance_pos_from_zone(zones_ov[str(zone_idx)])
                if pos is not None:
                    return pos
        except Exception:
            pass
        # 回退：官服拓扑 / 构造缓存 / 模板
        official = R6_OFFICIAL_ZONES.get(str(zone_idx))
        if official is None and zone_num >= 5:
            cons = (getattr(self, "_construction_cache", None) or {}).get(zone_num)
            if cons:
                s_nodes = [n for n in cons["nodes"] if n["t"] == "S"]
                base = s_nodes or cons["nodes"]
                xs = sorted({round(n["cx"]) for n in cons["nodes"]})
                ys = sorted({round(n["cy"]) for n in cons["nodes"]})
                n0 = min(base, key=lambda n: (xs.index(round(n["cx"])), ys.index(round(n["cy"]))))
                return {
                    "x": xs.index(round(n0["cx"])),
                    "y": ys.index(round(n0["cy"])),
                }
        if official is not None:
            nodes = list(official["nodes"].values())
            entry_pool = [n["pos"] for n in nodes if n.get("type") == 268435456]
            pool = entry_pool or [n["pos"] for n in nodes]
            best = min(pool, key=lambda p: (p["x"], p["y"]))
            return {"x": best["x"], "y": best["y"]}
        return super().get_zone_entrance_pos(zone_num)

    def build_grid_zone_module(self, zones_plain):
        grid_zone_obj = {
            "zones": {},
            "stepRemain": self.get_layer_steps(0),
            "needConfirmStepZero": false,
        }
        for zone_key, zone_obj in zones_plain.items():
            grid_zone_obj["zones"][zone_obj["id"]] = {
                "nodes": {
                    node_id: {"content": {}, "state": 0, "show": true}
                    for node_id, node_obj in zone_obj["nodes"].items()
                }
            }
        return grid_zone_obj

    def consume_grid_steps(self, cost):
        cur = self.player_data["rlv2"]["current"]
        module = cur["module"].copy()
        if "gridZone" not in module:
            return
        gz = dict(module["gridZone"])
        remain = gz.get("stepRemain", self.get_layer_steps(0)) - cost
        # 官服语义（capture_new 2026-10-05）：行动力耗尽钳在 0 并置
        # needConfirmStepZero，由客户端调 gridZone/readStepZero 确认；
        # 本层内不自动重置，也不自动触发追猎战
        if remain < 0:
            remain = 0
        gz["stepRemain"] = remain
        gz["needConfirmStepZero"] = true if remain == 0 else false
        module["gridZone"] = gz
        cur["module"] = module

    def rlv2_gridZoneReadStepZero(self):
        # 官服行为：清 needConfirm 标志并回显当前 gridZone 状态（不推进层）
        cur = self.player_data["rlv2"]["current"]
        module = cur["module"].copy()
        if "gridZone" not in module:
            return
        gz = dict(module["gridZone"])
        gz["needConfirmStepZero"] = false
        module["gridZone"] = gz
        cur["module"] = module

    def rlv2_moveAndBattleStart(self):
        super().rlv2_moveAndBattleStart()

        # 官服 rogue_6 战斗内容格式（capture_new 2026-10-05）：chestCnt/goldTrapCnt=0、
        # 带 isFailProtect、无 diceRoll/sanity 字段（该主题无骰子与理智机制）
        player = self.player_data["rlv2"]["current"]["player"]
        pending_plain = player["pending"].copy()
        if pending_plain and pending_plain[0]["type"] == "BATTLE":
            battle = dict(pending_plain[0]["content"]["battle"])
            battle.pop("diceRoll", None)
            battle.pop("sanity", None)
            battle["chestCnt"] = 0
            battle["goldTrapCnt"] = 0
            battle["isFailProtect"] = false
            pending_plain[0] = {
                "index": pending_plain[0]["index"],
                "type": "BATTLE",
                "content": {"battle": battle},
            }
            player["pending"] = pending_plain

    def rlv2_battleFinish(self):
        super().rlv2_battleFinish()

        # 官服语义：废品（SCRAP）通过战斗奖励掉落进 module.scrap.inventory
        # 沃土层（实托邦）：战斗胜利必掉随机零件（Wiki）
        if self._utopia_active() or random.random() < 0.4:
            self.append_scrap_to_battle_reward()

    def apply_scrap_gain(self, item_id, cnt):
        # 官服 wire 格式（capture_new）：{instId s_N, id, value, useCnt, ts}
        cur = self.player_data["rlv2"]["current"]
        module = cur["module"].copy()
        scrap = dict(module.get("scrap") or {})
        inventory = dict(scrap.get("inventory") or {})
        idx = 1
        while f"s_{idx}" in inventory:
            idx += 1
        inventory[f"s_{idx}"] = {
            "instId": f"s_{idx}",
            "id": item_id,
            "value": 1,
            "useCnt": 0,
            "ts": int(time.time()),
        }
        scrap["inventory"] = inventory
        module["scrap"] = scrap
        cur["module"] = module

    def append_scrap_to_battle_reward(self):
        player = self.player_data["rlv2"]["current"]["player"]
        pending_plain = player["pending"].copy()
        if not pending_plain or pending_plain[0]["type"] != "BATTLE_REWARD":
            return
        scrap_ids = [
            item_id
            for item_id, item_obj in const_json_loader[ROGUELIKE_TOPIC_TABLE][
                "details"
            ][self.theme_id]["items"]
            if "type" in item_obj and item_obj["type"] == "SCRAP"
        ]
        if not scrap_ids:
            return
        br = dict(pending_plain[0]["content"]["battleReward"])
        rewards = br.get("rewards") or []
        if not rewards:
            return
        first = dict(rewards[0])
        items = [dict(x) for x in (first.get("items") or [])]
        items.append(
            {"sub": len(items), "id": random.choice(scrap_ids), "count": 1}
        )
        first["items"] = items
        rewards[0] = first
        br["rewards"] = rewards
        pending_plain[0] = {
            "index": pending_plain[0]["index"],
            "type": "BATTLE_REWARD",
            "content": {"battleReward": br},
        }
        player["pending"] = pending_plain

    def mark_grid_node_cleared(self, zone_idx=None, node_idx=None):
        cur = self.player_data["rlv2"]["current"]
        module = cur["module"].copy()
        if "gridZone" not in module:
            return
        gz = dict(module["gridZone"])
        cursor = self.player_data["rlv2"]["current"]["player"]["cursor"]
        target_zone = cursor["zone"] if zone_idx is None else zone_idx
        zone_id = None
        for zid, zobj in cur["map"]["zones"]:
            if zobj["index"] == target_zone:
                zone_id = zobj["id"]
                break
        if zone_id is None or zone_id not in gz["zones"]:
            return
        target_node = (
            self.get_node_idx(cursor["position"]["x"], cursor["position"]["y"])
            if node_idx is None
            else str(node_idx)
        )
        zone_nodes = gz["zones"][zone_id]["nodes"]
        if target_node in zone_nodes:
            zone_nodes[target_node]["state"] = 2
        module["gridZone"] = gz
        cur["module"] = module

    def get_node_content_kind(self):
        # 严格基于已持久化节点与 zone_end 分发，避免模板与运行时坐标错位
        cursor = self.player_data["rlv2"]["current"]["player"]["cursor"]
        zone_idx = cursor["zone"]
        pos_raw = cursor["position"]
        pos_plain = pos_raw.copy() if hasattr(pos_raw, "copy") else pos_raw
        node_idx = self.get_node_idx(pos_plain["x"], pos_plain["y"])
        is_studio_custom, studio_kind = _resolve_studio_custom_node_kind(
            self.player_data, zone_idx, node_idx
        )
        if is_studio_custom:
            return studio_kind
        _, persisted_node = _find_persisted_zone_and_node(
            self.player_data, zone_idx, node_idx, pos_plain
        )
        if isinstance(persisted_node, dict):
            if persisted_node.get("stage"):
                return None
            saved_kind, _ = _split_template_content(persisted_node.get("_content_kind"))
            if saved_kind and saved_kind not in ("BATTLE", "BOSS"):
                return saved_kind
            node_type = persisted_node.get("type")
            if node_type in (1, 2, 4):
                return None
            if node_type in (8, 4096):
                return "SHOP"
            if node_type == 64:
                return "TREASURE"
            if node_type == 8192:
                return "PORTAL"
            if node_type == 8388608 or persisted_node.get("zone_end"):
                if node_type in (32, 512, 1024, 2048, 128, 16384, 32768, 65536):
                    return "SCENE"
                return "FINAL"
            if node_type in (32, 512, 1024, 2048, 128, 16384, 32768, 65536, 16):
                return "SCENE"
            if node_type == 256:
                return "SCENE"
            return None
        return None

    def push_scene_by_id(self, scene_id):
        scene_prefix = scene_id[len("scene_"):]
        if scene_prefix.endswith("_enter"):
            scene_prefix = scene_prefix[: -len("_enter")]
        choice_prefix = f"choice_{scene_prefix}"

        roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]
        all_choices = roguelike_topic_table["details"][self.theme_id]["choices"]

        choices_dict = {}
        choice_additional = {}
        for choice_id, choice_obj in all_choices:
            if not choice_id.startswith(choice_prefix):
                continue
            choices_dict[choice_id] = self.evaluate_choice_state(choice_id, choice_obj)
            choice_additional[choice_id] = self.compose_choice_additional(
                choice_id, choice_obj
            )

        if not choices_dict:
            return

        player = self.player_data["rlv2"]["current"]["player"]
        player["state"] = "PENDING"
        player["pending"] = [
            {
                "index": "e_30",
                "type": "SCENE",
                "content": {
                    "scene": {
                        "id": scene_id,
                        "choices": choices_dict,
                        "choiceAdditional": choice_additional,
                    }
                },
            }
        ]

    def push_final_scene(self):
        self.push_scene_by_id(f"scene_ro{self.get_theme_num_id()}_final1_enter")

    def push_event_scene(self):
        scenes = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"][self.theme_id][
            "choiceScenes"
        ]
        theme_prefix = f"scene_ro{self.get_theme_num_id()}_"
        candidates = [
            sid
            for sid, scene_obj in scenes
            if sid.startswith(theme_prefix) and "final" not in sid
        ]
        # 天空层：优先 sky 专属事件族（heaven/spring/lokk）
        cursor = self.player_data["rlv2"]["current"]["player"]["cursor"]
        if cursor["zone"] - 1000 == 1:
            sky = [
                sid
                for sid in candidates
                if any(
                    fam in sid
                    for fam in ("heaven", "spring", "lokk", "market")
                )
            ]
            if sky:
                candidates = sky
        if not candidates:
            return
        self.push_scene_by_id(random.choice(candidates))

    def rlv2_finishEvent(self):
        super().rlv2_finishEvent()
        # 官服行为（capture_new 2026-10-05）：开局只下发第 1 层，后续层在
        # zone_end 推进时懒生成；行动力 stepRemain=5，needConfirmStepZero=False
        # OverlayJson 对 dict 赋值是键级合并，必须先整体删除旧 map 再写入
        self.player_data["rlv2"]["current"]["map"] = DeltaJsonDeleteOp
        zone_obj = self.create_grid_template_zone(0)
        new_zones = {str(zone_obj["index"]): zone_obj}
        self.player_data["rlv2"]["current"]["map"] = {"zones": new_zones}

        self.player_data["rlv2"]["current"]["module"] = {
            # 官服 createGame scrap 初始格式（空背包、步行状态）
            "scrap": {
                "activeVehicle": {"isWalk": true},
                "inventory": {},
                "limit": 10,
            },
            "gridZone": self.build_grid_zone_module(new_zones),
            "weather": {
                "currentMain": "",
                "currentSub": "",
                "eye": "",
                "effectArea": {},
                "weatherStep": 0,
            },
        }
        self.player_data["rlv2"]["current"]["player"]["cursor"][
            "position"
        ] = self.get_zone_entrance_pos(0)

    def leave_node(self):
        # 官方网格图：先标记原层原节点为已清除，再在出口推进下一层
        player = self.player_data["rlv2"]["current"]["player"]
        orig_zone_idx = player["cursor"]["zone"]
        pos_raw = player["cursor"]["position"]
        pos_plain = pos_raw.copy() if hasattr(pos_raw, "copy") else pos_raw
        orig_node_idx = self.get_node_idx(pos_plain["x"], pos_plain["y"])
        zones = self.player_data["rlv2"]["current"]["map"]["zones"]
        _, node_obj = _find_persisted_zone_and_node(
            self.player_data, orig_zone_idx, orig_node_idx, pos_plain
        )
        if node_obj is None:
            return
        resolved_node_id = str(node_obj.get("index") or orig_node_idx)
        self.mark_grid_node_cleared(orig_zone_idx, resolved_node_id)

        if self._handle_studio_clear_run_on_win(orig_zone_idx, node_obj):
            return

        if "zone_end" in node_obj and node_obj["zone_end"]:
            if self._should_defer_to_studio_endless(orig_zone_idx, node_obj):
                return
            zone_num = orig_zone_idx - 1000 + 1
            new_zone_idx = self.get_zone_idx(zone_num)
            if str(new_zone_idx) not in zones:
                new_zone_obj = self.create_grid_template_zone(zone_num)
                zones[str(new_zone_idx)] = new_zone_obj
                # gridZone 模块同步登记新层节点状态（官服 wire 行为）
                module = self.player_data["rlv2"]["current"]["module"].copy()
                gz = dict(module.get("gridZone") or {})
                gz_zones = dict(gz.get("zones") or {})
                gz_zones[new_zone_obj["id"]] = {
                    "nodes": {
                        node_id: {"content": {}, "state": 0, "show": true}
                        for node_id in new_zone_obj["nodes"]
                    }
                }
                gz["zones"] = gz_zones
                gz["stepRemain"] = self.get_layer_steps(zone_num)
                gz["needConfirmStepZero"] = false
                module["gridZone"] = gz
                self.player_data["rlv2"]["current"]["module"] = module
            else:
                # 新层行动力重置（官服各层 5/5/6/7/8）
                module = self.player_data["rlv2"]["current"]["module"].copy()
                gz = dict(module.get("gridZone") or {})
                gz["stepRemain"] = self.get_layer_steps(zone_num)
                gz["needConfirmStepZero"] = false
                module["gridZone"] = gz
                self.player_data["rlv2"]["current"]["module"] = module
            player["cursor"]["zone"] = new_zone_idx
            player["cursor"]["position"] = self.get_zone_entrance_pos(zone_num)
            self._notify_leave_node_triggers(orig_zone_idx, node_obj, new_zone_idx)
            return
        # 非出口：光标原地不动
        self._notify_leave_node_triggers(orig_zone_idx, node_obj, None)

    def rlv2_finishBattleReward(self):
        super().rlv2_finishBattleReward()

    def get_stage_buff_lst(self, floor_difficulty):
        stage_id = self.request_json["stageId"]

        stage_floor = self.get_stage_floor(stage_id)

        stage_buff_lst = []

        floor_difficulty_rate = 1 + 0.01 * floor_difficulty

        stage_buff_lst += [
            {
                "key": "zone_into_buff",
                "blackboard": [
                    {"key": "buff", "valueStr": "global_buff_normal"},
                    {"key": "key", "valueStr": "enemy_atk_down"},
                    {"key": "atk", "value": floor_difficulty_rate},
                    {"key": "selector.profession", "valueStr": "none"},
                ],
            },
            {
                "key": "zone_into_buff",
                "blackboard": [
                    {"key": "buff", "valueStr": "global_buff_normal"},
                    {"key": "key", "valueStr": "enemy_max_hp_down"},
                    {"key": "max_hp", "value": floor_difficulty_rate},
                    {"key": "selector.profession", "valueStr": "none"},
                ],
            },
        ]

        raidian_buff_lst = self.get_raidian_buff_lst(stage_floor)
        stage_buff_lst += raidian_buff_lst

        return stage_buff_lst

    def get_raidian_buff_lst(self, stage_floor):
        raidian_buff_lst = []

        if stage_floor > 1:
            stage_floor -= 1

            raidian_buff_lst += [
                {
                    "key": "char_attribute_add",
                    "blackboard": [
                        {"key": "max_deploy_count", "value": 2},
                        {
                            "key": "selector.char",
                            "valueStr": "enemy_1196_msfyin_2|enemy_1200_msfjin_2|enemy_1202_msfzhi_2|enemy_1208_msfji_2|enemy_1210_msfden_2|enemy_1198_msfshu_2",
                        },
                        {"key": "selector.profession", "valueStr": "none"},
                    ],
                },
            ]
        return raidian_buff_lst



def get_rlv2_manager(player_data, request_json, response, theme_id=None):
    if theme_id is None:
        theme_id = player_data["rlv2"]["current"]["game"]["theme"]
    if theme_id == "rogue_1":
        return Rlv2Theme1BasicManager(player_data, theme_id, request_json, response)
    if theme_id == "rogue_2":
        return Rlv2Theme2BasicManager(player_data, theme_id, request_json, response)
    if theme_id == "rogue_3":
        return Rlv2Theme3BasicManager(player_data, theme_id, request_json, response)
    if theme_id == "rogue_4":
        return Rlv2Theme4BasicManager(player_data, theme_id, request_json, response)
    if theme_id == "rogue_5":
        return Rlv2Theme5BasicManager(player_data, theme_id, request_json, response)
    if theme_id == "rogue_6":
        return Rlv2Theme6BasicManager(player_data, theme_id, request_json, response)
    return Rlv2BasicManager(player_data, theme_id, request_json, response)


@router.post("/rlv2/createGame")
@player_data_decorator
async def rlv2_createGame(player_data, request: Request):
    request_json = await request.json()
    response = {}

    mode = request_json.get("mode")
    raw_mode_grade = request_json.get("modeGrade")
    theme_id = request_json.get("theme")

    if not isinstance(mode, str) or not isinstance(theme_id, str):
        return Response(status_code=400)
    try:
        mode_grade = _parse_strict_int(raw_mode_grade, "modeGrade")
    except ValueError:
        return Response(status_code=400)

    # 只放行数据表里有初始配置的模式（月度小队/挑战模式在部分主题可用）
    roguelike_topic_table = const_json_loader[ROGUELIKE_TOPIC_TABLE]
    if theme_id not in roguelike_topic_table["details"]:
        return Response(status_code=404)

    has_init = false
    for init_idx_i, init_obj_i in roguelike_topic_table["details"][theme_id]["init"]:
        if init_obj_i["modeId"] == mode and init_obj_i["modeGrade"] == mode_grade:
            has_init = true
            break

    if not has_init:
        return Response(status_code=404)

    rlv2_manager = get_rlv2_manager(player_data, request_json, response, theme_id=theme_id)

    rlv2_manager.rlv2_createGame()
    _invoke_studio_hook("on_rlv2_create_game", player_data, theme_id)

    return response


@router.post("/rlv2/giveUpGame")
@player_data_decorator
async def rlv2_giveUpGame(player_data, request: Request):
    request_json = await request.json()
    response = {"result": "ok"}

    # 已经处于非活跃/放弃状态时直接返回，避免空引用
    if not _is_active_rlv2_run(player_data):
        return response

    # Studio D3: 放弃对局前自动归档当前地图与战报
    try:
        from ..admin import studio_director

        studio_director.auto_archive_if_active(player_data, outcome="give_up")
    except Exception:
        pass

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    rlv2_manager.rlv2_giveUpGame()

    return response


@router.post("/rlv2/chooseInitialRelic")
@player_data_decorator
async def rlv2_chooseInitialRelic(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    rlv2_manager.rlv2_chooseInitialRelic()

    return response


@router.post("/rlv2/chooseInitialRecruitSet")
@player_data_decorator
async def rlv2_chooseInitialRecruitSet(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    rlv2_manager.rlv2_chooseInitialRecruitSet()

    return response


@router.post("/rlv2/finishEvent")
@player_data_decorator
async def rlv2_finishEvent(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    rlv2_manager.rlv2_finishEvent()
    _invoke_studio_hook("on_rlv2_finish_event", player_data)
    _fire_director_run_start_if_needed(player_data)

    return response


def _get_cursor_zone_safe(player_data) -> int:
    try:
        return int(player_data["rlv2"]["current"]["player"]["cursor"]["zone"] or 0)
    except Exception:
        return 0


def _invoke_director_triggers(player_data, event: str, context: dict | None = None):
    try:
        from ..admin import studio_director

        studio_director.evaluate_director_triggers(player_data, event, context=context)
    except Exception:
        pass


def _fire_director_run_start_if_needed(player_data):
    try:
        cur = player_data["rlv2"]["current"]
        cur_game = cur["game"]
        if cur_game is None:
            return
        if "_studio_run_started" in cur_game and cur_game["_studio_run_started"]:
            return
        cur_zone = _get_cursor_zone_safe(player_data)
        cur_game["_studio_run_started"] = true
        cur_game["_studio_last_entered_zone"] = cur_zone
        _invoke_director_triggers(player_data, "run_start", {"zone": cur_zone})
    except Exception:
        pass


def _check_and_fire_enter_zone(player_data, prev_zone: int):
    try:
        cur_zone = _get_cursor_zone_safe(player_data)
        if cur_zone <= 0 or cur_zone == prev_zone:
            return
        cur_game = player_data["rlv2"]["current"]["game"]
        if cur_game is not None:
            last_entered = (
                int(cur_game["_studio_last_entered_zone"])
                if "_studio_last_entered_zone" in cur_game
                and cur_game["_studio_last_entered_zone"] is not None
                else 0
            )
            if last_entered == cur_zone:
                return
            cur_game["_studio_last_entered_zone"] = cur_zone
        _invoke_director_triggers(player_data, "enter_zone", {"zone": cur_zone})
    except Exception:
        pass


def _maybe_auto_sl(player_data, reason: str):
    try:
        if not const_json_loader[CONFIG_JSON].get("auto_sl", False):
            return
        from ..admin.snapshots import maybe_auto_snapshot

        maybe_auto_snapshot(player_data, reason)
    except Exception:
        pass


def _invoke_studio_hook(hook_name: str, *args):
    try:
        from ..admin import studio_roguelike

        if not studio_roguelike.is_studio_hooks_active():
            return
        fn = getattr(studio_roguelike, hook_name, None)
        if fn is not None:
            fn(*args)
    except Exception:
        pass


def _invoke_story_hook(hook_name: str, *args):
    try:
        from ..admin import studio_stories

        if not studio_stories.is_story_hook_active():
            if not (
                hook_name == "on_rlv2_move_to_story"
                and args
                and studio_stories.get_cursor_node_story_id(args[0])
            ):
                return
        fn = getattr(studio_stories, hook_name, None)
        if fn is not None:
            fn(*args)
    except Exception:
        pass


def _try_story_select_choice(player_data, request_json, rlv2_manager) -> bool:
    try:
        from ..admin import studio_stories

        choice_id = request_json.get("choice")
        if not choice_id:
            return False
        return bool(
            studio_stories.on_rlv2_select_choice_story(
                player_data, str(choice_id), rlv2_manager
            )
        )
    except Exception:
        return False


def _resolve_studio_custom_node_kind(player_data, zone_idx, node_idx):
    try:
        zones = player_data["rlv2"]["current"]["map"]["zones"]
        zone_key = str(zone_idx)
        if zone_key not in zones:
            return False, None
        raw_zone = zones[zone_key]
        zone_obj = raw_zone.copy() if hasattr(raw_zone, "copy") else raw_zone
        if not isinstance(zone_obj, dict):
            return False, None
        nodes = zone_obj.get("nodes") or {}
        node_obj = nodes.get(str(node_idx))
        is_custom_zone = bool(zone_obj.get("_studio_custom"))
        is_custom_node = isinstance(node_obj, dict) and bool(
            node_obj.get("_studio_spliced")
            or node_obj.get("_studio_patched")
            or node_obj.get("_studio_story_id")
        )
        if not is_custom_zone and not is_custom_node:
            return False, None
        if not isinstance(node_obj, dict):
            return True, None
        node_type = node_obj.get("type")
        if node_type in (32, 512, 1024, 16, 128, 2048, 16384, 32768, 65536):
            return True, "SCENE"
        if node_type in (8, 4096):
            return True, "SHOP"
        if node_type == 64:
            return True, "TREASURE"
        if node_type == 8192:
            return True, "PORTAL"
        if node_type == 8388608:
            return True, "FINAL"
        if node_obj.get("zone_end") and node_type not in (1, 2, 4):
            return True, "FINAL"
        return True, None
    except Exception:
        return False, None


def _infer_battle_is_win(player_data, request_json) -> bool:
    """Require an explicit win indicator; empty/missing/undecodable payloads do NOT win."""
    try:
        raw_data = request_json.get("data") if isinstance(request_json, dict) else None
        payload = None
        if isinstance(raw_data, dict):
            payload = raw_data
        elif isinstance(raw_data, str) and raw_data.strip():
            from ..util.helper import decode_battle_log

            decoded = decode_battle_log(player_data, raw_data)
            if isinstance(decoded, dict):
                payload = decoded
        if not isinstance(payload, dict) or not payload:
            return False
        if payload.get("isFail"):
            return False
        if "completeState" in payload:
            cs = payload["completeState"]
            if isinstance(cs, bool):
                return False
            return int(cs) >= 2
        if payload.get("isWin") is True or payload.get("victory") is True:
            return True
    except Exception:
        return False
    return False


def build_special_rlv2_char_obj(player_data, char_id: str, inst_id: str, free: bool = True) -> dict:
    """Build a fully maxed E2 rlv2 troop char entry for special/elite operators."""
    char_obj = _find_troop_char_by_char_id(player_data, char_id)
    if char_obj is None:
        raise KeyError(f"Operator '{char_id}' not found in player troop.chars")
    char_obj = deepcopy(char_obj)
    char_obj.update(
        {
            "instId": str(inst_id),
            "type": "FREE" if free else "NORMAL",
            "upgradeLimited": false,
            "upgradePhase": 1,
            "isUpgrade": true,
            "isCure": false,
            "population": 0,
            "charBuff": [],
            "troopInstId": "0",
        }
    )
    return char_obj


@router.post("/rlv2/moveTo")
@player_data_decorator
async def rlv2_moveTo(player_data, request: Request):
    request_json = await request.json()
    response = {}

    _maybe_auto_sl(player_data, "moveTo")
    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    rlv2_manager.rlv2_moveTo()
    if not getattr(rlv2_manager, "_advanced_on_move_to", False):
        try:
            from ..admin import studio_director

            studio_director.apply_node_custom_rewards_on_move_to(
                player_data, rlv2_manager.theme_id
            )
        except Exception:
            pass
        _invoke_studio_hook("on_rlv2_move_to", player_data)
        _invoke_story_hook("on_rlv2_move_to_story", player_data)

    return response


@router.post("/rlv2/shopAction")
@player_data_decorator
async def rlv2_shopAction(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    rlv2_manager.rlv2_shopAction()

    return response


@router.post("/rlv2/refreshShop")
@player_data_decorator
async def rlv2_refreshShop(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    rlv2_manager.rlv2_refreshShop()

    return response


@router.post("/rlv2/bankPut")
@player_data_decorator
async def rlv2_bankPut(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    rlv2_manager.rlv2_bankPut()

    return response


@router.post("/rlv2/bankWithdraw")
@player_data_decorator
async def rlv2_bankWithdraw(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    rlv2_manager.rlv2_bankWithdraw()

    return response


@router.post("/rlv2/chooseBattleReward")
@player_data_decorator
async def rlv2_chooseBattleReward(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    rlv2_manager.rlv2_chooseBattleReward()

    return response


@router.post("/rlv2/activeRecruitTicket")
@player_data_decorator
async def rlv2_activeRecruitTicket(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    rlv2_manager.rlv2_activeRecruitTicket()

    return response


@router.post("/rlv2/copper/confirmDraw")
@player_data_decorator
async def rlv2_copperConfirmDraw(player_data, request: Request):
    request_json = await request.json()
    response = {}
    prev_zone = _get_cursor_zone_safe(player_data)
    rlv2_manager = get_rlv2_manager(player_data, request_json, response)
    if hasattr(rlv2_manager, "rlv2_copperConfirmDraw"):
        rlv2_manager.rlv2_copperConfirmDraw()
    try:
        cur_game = player_data["rlv2"]["current"]["game"]
        if cur_game is not None and "_studio_endless_pending" in cur_game and cur_game["_studio_endless_pending"]:
            _invoke_studio_hook("on_rlv2_finish_battle_reward", player_data, rlv2_manager)
    except Exception:
        pass
    _check_and_fire_enter_zone(player_data, prev_zone)
    return response


@router.post("/rlv2/copper/change")
@player_data_decorator
async def rlv2_copperChange(player_data, request: Request):
    request_json = await request.json()
    response = {}
    rlv2_manager = get_rlv2_manager(player_data, request_json, response)
    if hasattr(rlv2_manager, "rlv2_copperChange"):
        rlv2_manager.rlv2_copperChange()
    return response


@router.post("/rlv2/stashRecruitTicket")
@player_data_decorator
async def rlv2_stashRecruitTicket(player_data, request: Request):
    request_json = await request.json()
    response = {}
    rlv2_manager = get_rlv2_manager(player_data, request_json, response)
    if hasattr(rlv2_manager, "rlv2_stashRecruitTicket"):
        rlv2_manager.rlv2_stashRecruitTicket()
    return response


@router.post("/rlv2/useStashedTicket")
@player_data_decorator
async def rlv2_useStashedTicket(player_data, request: Request):
    request_json = await request.json()
    response = {}
    rlv2_manager = get_rlv2_manager(player_data, request_json, response)
    if hasattr(rlv2_manager, "rlv2_useStashedTicket"):
        rlv2_manager.rlv2_useStashedTicket()
    return response


@router.post("/rlv2/loseFragment")
@player_data_decorator
async def rlv2_loseFragment(player_data, request: Request):
    request_json = await request.json()
    response = {}
    rlv2_manager = get_rlv2_manager(player_data, request_json, response)
    if hasattr(rlv2_manager, "rlv2_loseFragment"):
        rlv2_manager.rlv2_loseFragment()
    return response


@router.post("/rlv2/upgradeNode")
@player_data_decorator
async def rlv2_upgradeNode(player_data, request: Request):
    request_json = await request.json()
    response = {}
    rlv2_manager = get_rlv2_manager(player_data, request_json, response)
    if hasattr(rlv2_manager, "rlv2_upgradeNode"):
        rlv2_manager.rlv2_upgradeNode()
    return response


@router.post("/rlv2/gameSettle")
@player_data_decorator
async def rlv2_gameSettle(player_data, request: Request):
    request_json = await request.json()
    response = {}

    cur = player_data["rlv2"]["current"]
    cur_plain = cur.copy() if cur is not None and hasattr(cur, "copy") else (cur or {})
    if not _is_active_rlv2_run(player_data):
        # 幂等重放：若本局已结算，直接返回上次定稿 brief
        saved_brief = None
        try:
            extra_save = getattr(player_data, "extra_save", None)
            if extra_save is not None and isinstance(extra_save.save_obj, dict):
                saved_brief = deepcopy(extra_save.save_obj.get("_rlv2_last_settled_brief"))
        except Exception:
            saved_brief = None
        if not isinstance(saved_brief, dict):
            rec = cur_plain.get("record") if isinstance(cur_plain, dict) else None
            if isinstance(rec, dict) and isinstance(rec.get("brief"), dict):
                saved_brief = deepcopy(rec["brief"])
        if isinstance(saved_brief, dict):
            response["game"] = {"brief": saved_brief}
            return response

    game = cur_plain.get("game") if isinstance(cur_plain, dict) and isinstance(cur_plain.get("game"), dict) else {}
    rec_plain = cur_plain.get("record") if isinstance(cur_plain, dict) and isinstance(cur_plain.get("record"), dict) else {}
    existing_brief = rec_plain.get("brief") if isinstance(rec_plain.get("brief"), dict) else None

    brief = None
    try:
        from ..admin import studio_director

        is_victory = bool(game.get("_studio_victory")) or (
            isinstance(existing_brief, dict) and existing_brief.get("success") == 1
        )
        studio_director.auto_archive_if_active(
            player_data,
            outcome="victory" if is_victory else "give_up",
        )
        brief = studio_director.build_victory_settle_brief(player_data)
    except Exception:
        brief = None

    if brief is None:
        player_plain = cur_plain.get("player") if isinstance(cur_plain, dict) and isinstance(cur_plain.get("player"), dict) else {}
        prop = player_plain.get("property") if isinstance(player_plain.get("property"), dict) else {}
        inv_plain = cur_plain.get("inventory") if isinstance(cur_plain, dict) and isinstance(cur_plain.get("inventory"), dict) else {}
        relics_plain = inv_plain.get("relic") if isinstance(inv_plain.get("relic"), dict) else {}
        band_id = null
        for relic_obj in relics_plain.values():
            if isinstance(relic_obj, dict):
                rid = str(relic_obj.get("id") or "")
                if "_band_" in rid:
                    band_id = rid
                    break

        ts_now = int(time.time())
        brief = {
            "level": max(1, int(game.get("modeGrade", 0) or 0) + 1),
            "over": true,
            "success": 0,
            "ending": "",
            "theme": game.get("theme"),
            "mode": game.get("mode"),
            "predefined": null,
            "band": band_id,
            "startTs": game.get("start", ts_now - 600),
            "endTs": ts_now,
            "endZoneId": "zone_1",
            "endProperty": {
                "hp": (prop.get("hp") or {}).get("current", 0) if prop else 0,
                "gold": prop.get("gold", 0) if prop else 0,
                "populationCost": (prop.get("population") or {}).get("cost", 0) if prop else 0,
                "populationMax": (prop.get("population") or {}).get("max", 0) if prop else 0,
            },
            "innerMission": false,
            "innerMissionProcess": null,
            "innerMissionProcessAddition": null,
            "modeGrade": int(game.get("modeGrade", 0) or 0),
            "outerMission": false,
            "troop": [],
        }

    # 显式收尾本局：释放临时覆盖、清空 current 并保存定稿 brief 以保证重复调用幂等
    _cleanup_transient_run_overrides(player_data)
    try:
        extra_save = getattr(player_data, "extra_save", None)
        if extra_save is not None and isinstance(extra_save.save_obj, dict):
            extra_save.save_obj["_rlv2_last_settled_brief"] = deepcopy(brief)
    except Exception:
        pass
    _replace_rlv2_current(
        player_data,
        {
            "player": null,
            "map": null,
            "troop": null,
            "inventory": null,
            "game": null,
            "buff": null,
            "module": null,
            "record": {"brief": deepcopy(brief)},
        },
    )

    response["game"] = {"brief": brief}
    return response


@router.post("/rlv2/confirmPredict")
@player_data_decorator
async def rlv2_noop_confirmPredict(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    if hasattr(rlv2_manager, "rlv2_confirmPredict"):
        getattr(rlv2_manager, "rlv2_confirmPredict")()

    return response


@router.post("/rlv2/diceChoice")
@player_data_decorator
async def rlv2_noop_diceChoice(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    if hasattr(rlv2_manager, "rlv2_diceChoice"):
        rlv2_manager.rlv2_diceChoice()

    return response


@router.post("/rlv2/useInspiration")
@player_data_decorator
async def rlv2_noop_useInspiration(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    if hasattr(rlv2_manager, "rlv2_useInspiration"):
        getattr(rlv2_manager, "rlv2_useInspiration")()

    return response


@router.post("/rlv2/useTotem")
@player_data_decorator
async def rlv2_noop_useTotem(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    if hasattr(rlv2_manager, "rlv2_useTotem"):
        getattr(rlv2_manager, "rlv2_useTotem")()

    return response


@router.post("/rlv2/setSeed")
@player_data_decorator
async def rlv2_noop_setSeed(player_data, request: Request):
    request_json = await request.json()
    response = {}

    if not _is_active_rlv2_run(player_data):
        present, seed = _extract_request_seed(request_json)
        if not present:
            seed = ""
        try:
            extra_save = getattr(player_data, "extra_save", None)
            if extra_save is not None and isinstance(extra_save.save_obj, dict):
                extra_save.save_obj["_rlv2_player_seed"] = seed
        except Exception:
            pass
        response["seed"] = seed
        return response

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    if hasattr(rlv2_manager, "rlv2_setSeed"):
        getattr(rlv2_manager, "rlv2_setSeed")()

    return response


@router.post("/rlv2/setTroopCarry")
@player_data_decorator
async def rlv2_noop_setTroopCarry(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    if hasattr(rlv2_manager, "rlv2_setTroopCarry"):
        getattr(rlv2_manager, "rlv2_setTroopCarry")()

    return response


@router.post("/rlv2/shopBattleStart")
@player_data_decorator
async def rlv2_noop_shopBattleStart(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    if hasattr(rlv2_manager, "rlv2_shopBattleStart"):
        getattr(rlv2_manager, "rlv2_shopBattleStart")()

    return response


@router.post("/rlv2/expeditionChoice")
@player_data_decorator
async def rlv2_noop_expeditionChoice(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    if hasattr(rlv2_manager, "rlv2_expeditionChoice"):
        getattr(rlv2_manager, "rlv2_expeditionChoice")()

    return response


@router.post("/rlv2/confirmTraderReturn")
@player_data_decorator
async def rlv2_noop_confirmTraderReturn(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    if hasattr(rlv2_manager, "rlv2_confirmTraderReturn"):
        getattr(rlv2_manager, "rlv2_confirmTraderReturn")()

    return response


@router.post("/rlv2/rerollNode")
@player_data_decorator
async def rlv2_noop_rerollNode(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    if hasattr(rlv2_manager, "rlv2_rerollNode"):
        getattr(rlv2_manager, "rlv2_rerollNode")()

    return response


@router.post("/rlv2/sacrificeChoice")
@player_data_decorator
async def rlv2_noop_sacrificeChoice(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    if hasattr(rlv2_manager, "rlv2_sacrificeChoice"):
        getattr(rlv2_manager, "rlv2_sacrificeChoice")()

    return response


@router.post("/rlv2/alchemy")
@player_data_decorator
async def rlv2_noop_alchemy(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    if hasattr(rlv2_manager, "rlv2_alchemy"):
        getattr(rlv2_manager, "rlv2_alchemy")()

    return response


@router.post("/rlv2/alchemyReward")
@player_data_decorator
async def rlv2_noop_alchemyReward(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    if hasattr(rlv2_manager, "rlv2_alchemyReward"):
        getattr(rlv2_manager, "rlv2_alchemyReward")()

    return response


@router.post("/rlv2/getTicketAssistList")
@player_data_decorator
async def rlv2_noop_getTicketAssistList(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    if hasattr(rlv2_manager, "rlv2_getTicketAssistList"):
        getattr(rlv2_manager, "rlv2_getTicketAssistList")()

    return response


@router.post("/rlv2/chooseInitialExploreTool")
@player_data_decorator
async def rlv2_noop_chooseInitialExploreTool(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    if hasattr(rlv2_manager, "rlv2_chooseInitialExploreTool"):
        getattr(rlv2_manager, "rlv2_chooseInitialExploreTool")()

    return response


@router.post("/rlv2/readEndingChange")
@player_data_decorator
async def rlv2_noop_readEndingChange(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    if hasattr(rlv2_manager, "rlv2_readEndingChange"):
        getattr(rlv2_manager, "rlv2_readEndingChange")()

    return response


@router.post("/rlv2/loseFragment")
@player_data_decorator
async def rlv2_noop_loseFragment(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    if hasattr(rlv2_manager, "rlv2_loseFragment"):
        getattr(rlv2_manager, "rlv2_loseFragment")()

    return response


@router.post("/rlv2/moveAndBattleStart")
@player_data_decorator
async def rlv2_moveAndBattleStart(player_data, request: Request):
    request_json = await request.json()
    response = {}

    _maybe_auto_sl(player_data, "moveAndBattleStart")
    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    rlv2_manager.rlv2_moveAndBattleStart()

    return response


@router.post("/rlv2/battleFinish")
@player_data_decorator
async def rlv2_battleFinish(player_data, request: Request):
    request_json = await request.json()
    response = {}

    if "data" in request_json and isinstance(request_json["data"], str) and request_json["data"]:
        log_battle_log_if_necessary(player_data, request_json["data"])

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    rlv2_manager.rlv2_battleFinish()
    if getattr(rlv2_manager, "_battle_processed", False):
        _invoke_studio_hook(
            "on_rlv2_battle_finish",
            player_data,
            bool(getattr(rlv2_manager, "_battle_won", False)),
        )

    return response


@router.post("/rlv2/finishBattleReward")
@player_data_decorator
async def rlv2_finishBattleReward(player_data, request: Request):
    request_json = await request.json()
    response = {}

    prev_zone = _get_cursor_zone_safe(player_data)
    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    rlv2_manager.rlv2_finishBattleReward()
    if getattr(rlv2_manager, "_reward_finished", False):
        _invoke_studio_hook("on_rlv2_finish_battle_reward", player_data, rlv2_manager)
    _check_and_fire_enter_zone(player_data, prev_zone)

    return response


@router.post("/rlv2/recruitChar")
@player_data_decorator
async def rlv2_recruitChar(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    rlv2_manager.rlv2_recruitChar()

    return response


@router.post("/rlv2/closeRecruitTicket")
@player_data_decorator
async def rlv2_closeRecruitTicket(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    rlv2_manager.rlv2_closeRecruitTicket()

    return response


@router.post("/rlv2/selectChoice")
@player_data_decorator
async def rlv2_selectChoice(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    if _try_story_select_choice(player_data, request_json, rlv2_manager):
        return response

    rlv2_manager.rlv2_selectChoice()

    return response


@router.post("/rlv2/setPinned")
@player_data_decorator
async def rlv2_setPinned(player_data, request: Request):
    request_json = await request.json()

    theme_id = request_json["id"]

    player_data["rlv2"]["pinned"] = theme_id

    response = {}
    return response


@router.post("/rlv2/gridZone/moveAndBattleStart")
@player_data_decorator
async def rlv2_gridZone_moveAndBattleStart(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    rlv2_manager.rlv2_gridZone_moveAndBattleStart()

    return response


@router.post("/rlv2/gridZone/moveTo")
@player_data_decorator
async def rlv2_gridZone_moveTo(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    rlv2_manager.rlv2_gridZone_moveTo()
    try:
        from ..admin import studio_director

        studio_director.apply_node_custom_rewards_on_move_to(
            player_data, rlv2_manager.theme_id
        )
    except Exception:
        pass
    _invoke_studio_hook("on_rlv2_move_to", player_data)
    _invoke_story_hook("on_rlv2_move_to_story", player_data)

    return response


@router.post("/rlv2/gridZone/readStepZero")
@player_data_decorator
async def rlv2_gridZone_readStepZero(player_data, request: Request):
    request_json = await request.json()
    response = {}

    rlv2_manager = get_rlv2_manager(player_data, request_json, response)

    if hasattr(rlv2_manager, "rlv2_gridZoneReadStepZero"):
        rlv2_manager.rlv2_gridZoneReadStepZero()


    return response
