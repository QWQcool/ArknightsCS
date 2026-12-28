"""Copyright-table-free contract tests for Studio S2–S4 (runs cleanly without res/excel/)."""

from __future__ import annotations

import copy
import os
from pathlib import Path
import subprocess
import sys

import pytest

from openbachelors.admin import battle_reports as br_mod
from openbachelors.admin import studio_bundle as sb_mod
from openbachelors.admin import studio_chars as sc_mod
from openbachelors.admin import studio_levels as sl_mod
from openbachelors.admin import studio_roguelike as sr_mod
from openbachelors.admin import studio_stories as ss_mod
from openbachelors.admin import trainer_state as ts_mod


@pytest.fixture()
def offline_studio_dirs(tmp_path, monkeypatch):
    reports_dir = tmp_path / "battle_reports"
    packs_dir = tmp_path / "roguelike_packs"
    stories_dir = tmp_path / "story_packs"
    chars_dir = tmp_path / "custom_chars"
    levels_dir = tmp_path / "custom_levels"
    level_runtime_path = tmp_path / "level_runtime.json"
    sim_config_path = tmp_path / "simulator_bridge.json"
    story_state_path = tmp_path / "story_state.json"
    tech_path = tmp_path / "tech_tree.json"
    rules_path = tmp_path / "runtime_rules.json"
    mods_path = tmp_path / "operator_mods.json"
    trainer_path = tmp_path / "trainer_state.json"

    monkeypatch.setattr(br_mod, "BATTLE_REPORTS_DIR", reports_dir)
    monkeypatch.setattr(sr_mod, "STUDIO_PACKS_DIR", packs_dir)
    monkeypatch.setattr(sr_mod, "TECH_TREE_PATH", tech_path)
    monkeypatch.setattr(sr_mod, "STUDIO_RULES_PATH", rules_path)
    monkeypatch.setattr(ss_mod, "STUDIO_STORIES_DIR", stories_dir)
    monkeypatch.setattr(ss_mod, "STORY_STATE_PATH", story_state_path)
    monkeypatch.setattr(sc_mod, "STUDIO_CHARS_DIR", chars_dir)
    monkeypatch.setattr(sl_mod, "STUDIO_LEVELS_DIR", levels_dir)
    monkeypatch.setattr(sl_mod, "LEVEL_RUNTIME_PATH", level_runtime_path)
    monkeypatch.setattr(sl_mod, "SIMULATOR_CONFIG_PATH", sim_config_path)
    monkeypatch.setattr(sb_mod, "OPERATOR_MODS_PATH", mods_path)
    old_trainer_path = ts_mod.trainer_state_store._path
    ts_mod.trainer_state_store.set_path(trainer_path)

    # Also ensure bundle tests don't invoke mod_sandbox against repo files
    monkeypatch.setattr(sb_mod, "_use_mod_sandbox", lambda: False)

    yield {
        "tmp_path": tmp_path,
        "reports_dir": reports_dir,
        "packs_dir": packs_dir,
        "stories_dir": stories_dir,
        "chars_dir": chars_dir,
        "levels_dir": levels_dir,
        "level_runtime_path": level_runtime_path,
        "sim_config_path": sim_config_path,
        "story_state_path": story_state_path,
        "tech_path": tech_path,
        "rules_path": rules_path,
        "mods_path": mods_path,
        "trainer_path": trainer_path,
    }

    ts_mod.trainer_state_store.set_path(old_trainer_path)


def test_render_story_template_tokens_and_unknowns():
    ctx = {
        "captain": "阿米娅博士",
        "gold": 42,
        "hope": 7,
        "hp": 15,
        "shield": 3,
        "zone": "1002",
        "theme": "rogue_5",
    }
    tpl = (
        "{{captain}}|{{ gold }}|{{hope}}|{{hp}}|{{shield}}|"
        "{{zone}}|{{theme}}|{{unknown_token}}"
    )
    rendered = ss_mod.render_story_template(tpl, ctx)
    assert rendered == "阿米娅博士|42|7|15|3|1002|rogue_5|{{unknown_token}}"


def test_validate_story_pack_valid_and_rejections():
    valid = {
        "schema": "akstory/v1",
        "id": "offline_demo_01",
        "name": "离线测试剧情",
        "theme": "rogue_5",
        "entry_scene_id": "scene_a",
        "scenes": [
            {
                "scene_id": "scene_a",
                "title": "入口",
                "body": "你好，{{captain}}",
                "choices": [
                    {
                        "choice_id": "go_b",
                        "label": "前往 B",
                        "cond": {"min_gold": 5},
                        "effects": [
                            {"type": "add_gold", "value": -5},
                            {"type": "set_flag", "value": "visited_b"},
                        ],
                        "next_scene_id": "scene_b",
                    },
                    {
                        "choice_id": "leave",
                        "label": "离开",
                        "effects": [{"type": "add_hope", "value": 1}],
                    },
                ],
            },
            {
                "scene_id": "scene_b",
                "title": "密室",
                "body": "结束",
                "choices": [
                    {
                        "choice_id": "take",
                        "label": "领取",
                        "cond": {"require_flag": "visited_b"},
                        "effects": [
                            {"type": "add_hp", "value": 2},
                            {"type": "add_shield", "value": 3},
                            {"type": "grant_relic", "relic_id": "mock_relic_1"},
                            {"type": "grant_random_relic", "count": 1},
                            {"type": "grant_special_op", "char_id": "char_618_acrbot"},
                        ],
                    }
                ],
            },
        ],
    }
    norm = ss_mod.validate_story_pack(valid)
    assert norm["schema"] == "akstory/v1"
    assert norm["scenes"][0]["choices"][0]["effects"][1] == {
        "type": "set_flag",
        "flag": "visited_b",
        "value": True,
    }

    # Built-in stories must always validate cleanly
    builtins = ss_mod.list_stories()["stories"]
    assert {s["id"] for s in builtins} >= set(ss_mod.BUILTIN_STORY_IDS)

    # Rejections
    bad_schema = copy.deepcopy(valid)
    bad_schema["schema"] = "akstory/v9"
    with pytest.raises(ValueError, match="schema"):
        ss_mod.validate_story_pack(bad_schema)

    bad_slug = copy.deepcopy(valid)
    bad_slug["id"] = "../evil"
    with pytest.raises(ValueError, match="id"):
        ss_mod.validate_story_pack(bad_slug)

    dup_scene = copy.deepcopy(valid)
    dup_scene["scenes"][1]["scene_id"] = "scene_a"
    with pytest.raises(ValueError, match="Duplicate scene_id"):
        ss_mod.validate_story_pack(dup_scene)

    dup_choice = copy.deepcopy(valid)
    dup_choice["scenes"][0]["choices"][1]["choice_id"] = "go_b"
    with pytest.raises(ValueError, match="Duplicate choice_id"):
        ss_mod.validate_story_pack(dup_choice)

    bad_next = copy.deepcopy(valid)
    bad_next["scenes"][0]["choices"][0]["next_scene_id"] = "missing_scene"
    with pytest.raises(ValueError, match="missing next_scene_id"):
        ss_mod.validate_story_pack(bad_next)

    bad_eff = copy.deepcopy(valid)
    bad_eff["scenes"][0]["choices"][0]["effects"] = [{"type": "hack_server"}]
    with pytest.raises(ValueError, match="Unsupported effect"):
        ss_mod.validate_story_pack(bad_eff)


def test_validate_custom_char_pack_valid_and_clamping():
    raw = {
        "schema": "akchar/v1",
        "id": "offline_hero",
        "custom_name": "离线原型",
        "title": "测试干员",
        "desc": "用于离线契约验证",
        "base_char_id": "char_618_acrbot",
        "illust_png": "hero.png",
        "grafted_skills": ["sk_a", "sk_b", "sk_c"],
        "stats": {
            "atk_mult": 999.0,  # clamped to 50.0
            "hp_mult": 0.01,  # clamped to 0.1
            "cost_delta": -500,  # clamped to -99
            "init_sp_add": 999,  # clamped to 200
        },
    }
    norm = sc_mod.validate_custom_char_pack(raw)
    assert norm["schema"] == "akchar/v1"
    assert norm["stats"]["atk_mult"] == 50.0
    assert norm["stats"]["hp_mult"] == 0.1
    assert norm["stats"]["cost_delta"] == -99
    assert norm["stats"]["init_sp_add"] == 200

    # Built-in prototypes validate
    chars = sc_mod.list_custom_chars()["chars"]
    assert {c["id"] for c in chars} >= set(sc_mod.BUILTIN_CHAR_IDS)

    # Rejections
    bad_schema = {**raw, "schema": "akchar/v2"}
    with pytest.raises(ValueError, match="schema"):
        sc_mod.validate_custom_char_pack(bad_schema)

    bad_base = {**raw, "base_char_id": "npc_001"}
    with pytest.raises(ValueError, match="base_char_id"):
        sc_mod.validate_custom_char_pack(bad_base)

    bad_png = {**raw, "illust_png": "../secret.png"}
    with pytest.raises(ValueError, match="illust_png"):
        sc_mod.validate_custom_char_pack(bad_png)

    too_many_skills = {**raw, "grafted_skills": ["s1", "s2", "s3", "s4"]}
    with pytest.raises(ValueError, match="at most 3"):
        sc_mod.validate_custom_char_pack(too_many_skills)


def test_tech_tree_20_node_branch_invariants(offline_studio_dirs):
    tree = sr_mod.get_tech_tree()
    assert tree["ok"] is True
    assert tree["total"] == 20
    assert tree["enabled_count"] == 0
    counts: dict[str, int] = {}
    seen_ids: set[str] = set()
    for node in tree["nodes"]:
        assert node["id"] not in seen_ids
        seen_ids.add(node["id"])
        counts[node["branch"]] = counts.get(node["branch"], 0) + 1
    assert counts == {"economy": 5, "recruit": 5, "combat": 5, "explore": 5}


def test_bundle_sha256_tamper_and_merge_overwrite_conflicts(offline_studio_dirs):
    # Canonical SHA256 must be invariant to key order
    p1 = {"b": 2, "a": {"y": 1, "x": "测试"}}
    p2 = {"a": {"x": "测试", "y": 1}, "b": 2}
    assert sb_mod.compute_bundle_sha256(p1) == sb_mod.compute_bundle_sha256(p2)

    pack = {
        "id": "offline_pack_1",
        "name": "Offline Pack V1",
        "theme": "rogue_5",
        "zones": [
            {
                "zone_index": 1,
                "nodes": [{"x": 0, "y": 0, "type": "SHOP", "next": []}],
            }
        ],
    }
    story = {
        "schema": "akstory/v1",
        "id": "offline_story_1",
        "name": "Offline Story V1",
        "theme": "rogue_5",
        "entry_scene_id": "s1",
        "scenes": [
            {
                "scene_id": "s1",
                "title": "S1",
                "body": "hi {{captain}}",
                "choices": [{"choice_id": "c1", "label": "ok"}],
            }
        ],
    }
    char_prof = {
        "schema": "akchar/v1",
        "id": "offline_char_1",
        "custom_name": "Offline Char V1",
        "base_char_id": "char_618_acrbot",
        "grafted_skills": ["skchr_acrbot_1"],
        "stats": {"atk_mult": 2.0},
    }
    payload = {
        "roguelike_packs": [pack],
        "story_packs": [story],
        "custom_chars": [char_prof],
        "operator_mods": {"char_002_amiya": {"atk_mult": 2.5}},
        "tech_tree_enabled_ids": ["eco_start_gold_30"],
        "runtime_rules": {"endless_mode": True, "custom_seed": "ci_seed"},
    }
    bundle = {
        "schema": "akbundle/v1",
        "name": "CI Test Bundle",
        "exported_at": 1700000000,
        "sha256": sb_mod.compute_bundle_sha256(payload),
        "payload": payload,
    }

    # Tampered digest fails validation and refuses import
    tampered = copy.deepcopy(bundle)
    tampered["payload"]["runtime_rules"]["custom_seed"] = "hacked"
    t_audit = sb_mod.validate_studio_bundle(tampered)
    assert t_audit["ok"] is False
    assert t_audit["sha256_ok"] is False
    t_imp = sb_mod.import_studio_bundle(tampered, mode="overwrite")
    assert t_imp["ok"] is False
    assert not offline_studio_dirs["stories_dir"].exists()

    # Dry run writes nothing
    dry = sb_mod.import_studio_bundle(bundle, mode="merge", dry_run=True)
    assert dry["ok"] is True
    assert dry["dry_run"] is True
    assert dry["reload_queued"] is False
    assert not offline_studio_dirs["packs_dir"].exists()

    # Real import (merge) writes all sections
    imp1 = sb_mod.import_studio_bundle(bundle, mode="merge", trigger_reload=False)
    assert imp1["ok"] is True
    assert imp1["imported"]["roguelike_packs"] == ["offline_pack_1"]
    assert imp1["imported"]["story_packs"] == ["offline_story_1"]
    assert imp1["imported"]["custom_chars"] == ["offline_char_1"]
    assert imp1["imported"]["operator_mods"] == ["char_002_amiya"]
    assert sr_mod.get_studio_rules()["custom_seed"] == "ci_seed"
    assert "eco_start_gold_30" in sr_mod._load_enabled_tech_ids()

    # Modify incoming bundle + include builtin collision to audit conflicts
    v2_payload = copy.deepcopy(payload)
    v2_payload["story_packs"][0]["name"] = "Offline Story V2"
    v2_payload["custom_chars"][0]["custom_name"] = "Offline Char V2"
    v2_payload["story_packs"].append(copy.deepcopy(ss_mod.get_story("rhodes_night_archive")))
    v2_bundle = {
        "schema": "akbundle/v1",
        "name": "CI Test Bundle V2",
        "exported_at": 1700000001,
        "sha256": sb_mod.compute_bundle_sha256(v2_payload),
        "payload": v2_payload,
    }
    audit2 = sb_mod.validate_studio_bundle(v2_bundle)
    assert audit2["ok"] is True
    conflict_pairs = {(c["kind"], c["id"], c["reason"]) for c in audit2["conflicts"]}
    assert ("story_pack", "offline_story_1", "existing") in conflict_pairs
    assert ("story_pack", "rhodes_night_archive", "builtin") in conflict_pairs
    assert ("custom_char", "offline_char_1", "existing") in conflict_pairs

    # Merge skips colliding user IDs and builtins
    imp_merge = sb_mod.import_studio_bundle(v2_bundle, mode="merge", trigger_reload=False)
    assert "offline_story_1" in imp_merge["skipped"]["story_packs"]
    assert "rhodes_night_archive" in imp_merge["skipped"]["story_packs"]
    assert ss_mod.get_story("offline_story_1")["name"] == "Offline Story V1"

    # Overwrite updates user IDs but STILL refuses to overwrite builtins
    imp_ow = sb_mod.import_studio_bundle(v2_bundle, mode="overwrite", trigger_reload=False)
    assert "offline_story_1" in imp_ow["imported"]["story_packs"]
    assert "rhodes_night_archive" in imp_ow["skipped"]["story_packs"]
    assert ss_mod.get_story("offline_story_1")["name"] == "Offline Story V2"
    assert sc_mod.get_custom_char("offline_char_1")["custom_name"] == "Offline Char V2"


def test_validate_aklevel_compile_and_roundtrips():
    # Built-in starter levels validate cleanly offline
    levels = sl_mod.list_levels()["levels"]
    by_id = {lv["id"]: lv for lv in levels}
    assert set(sl_mod.BUILTIN_LEVEL_IDS).issubset(by_id.keys())
    gauntlet = by_id["rhodes_gauntlet_01"]
    assert gauntlet["rows"] == 6 and gauntlet["cols"] == 9
    assert len(gauntlet["routes"]) == 2

    # Compile to official Torappu.LevelData with inverted bottom-up route rows
    official = sl_mod.compile_aklevel_to_official_leveldata(
        gauntlet, level_id_override="Obt/Main/level_test_01"
    )
    assert official["levelId"] == "Obt/Main/level_test_01"
    assert set(official["mapData"].keys()) == {"map", "tiles", "blockEdges", "tags", "effects"}
    assert "predefines" in official and "randomSeed" in official
    assert len(official["mapData"]["map"]) == 6
    assert len(official["mapData"]["map"][0]) == 9

    # Visual top row map[0] matches tiles[0]
    top_keys = [official["mapData"]["tiles"][i]["tileKey"] for i in official["mapData"]["map"][0]]
    assert top_keys == gauntlet["tiles"][0]

    # Route row inversion: official_row = rows - 1 - visual_row
    r0 = official["routes"][0]
    assert r0["startPosition"] == {"row": 6 - 1 - 1, "col": 0}
    assert r0["endPosition"] == {"row": 6 - 1 - 2, "col": 8}
    assert r0["checkpoints"][0]["position"] == {"row": 6 - 1 - 1, "col": 6}
    r1 = official["routes"][1]
    assert r1["startPosition"] == {"row": 6 - 1 - 4, "col": 0}

    # enemyDbRefs carries overwrittenData iff multipliers differ from 1.0
    refs = {ref["id"]: ref for ref in official["enemyDbRefs"]}
    assert refs["enemy_1007_slime"]["overwrittenData"] is None
    ov = refs["enemy_1002_nsabr"]["overwrittenData"]
    assert ov is not None
    assert ov["attributes"]["maxHp"]["m_defined"] is True
    assert ov["attributes"]["atk"]["m_defined"] is True
    assert ov["attributes"]["def"]["m_defined"] is False
    assert ov["attributes"]["moveSpeed"]["m_defined"] is False

    # Official waves -> fragments -> actions structure
    assert len(official["waves"]) == 2
    assert all(
        act["actionType"] == "SPAWN"
        for w in official["waves"]
        for frag in w["fragments"]
        for act in frag["actions"]
    )

    # Roundtrip official -> aklevel/v1
    reimp = sl_mod.import_official_leveldata_to_aklevel(
        official, level_id="roundtrip_official", name="Roundtrip"
    )
    assert reimp["id"] == "roundtrip_official"
    assert reimp["rows"] == gauntlet["rows"] and reimp["cols"] == gauntlet["cols"]
    assert reimp["tiles"] == gauntlet["tiles"]
    assert reimp["options"] == gauntlet["options"]
    assert reimp["routes"][0]["start"] == gauntlet["routes"][0]["start"]
    assert reimp["routes"][0]["end"] == gauntlet["routes"][0]["end"]
    assert reimp["routes"][1]["start"] == gauntlet["routes"][1]["start"]
    assert reimp["routes"][0]["checkpoints"][0]["row"] == gauntlet["routes"][0]["checkpoints"][0]["row"]
    assert len(reimp["spawns"]) == len(gauntlet["spawns"])
    assert reimp["spawns"][0]["enemy_id"] == "enemy_1007_slime"
    assert reimp["spawns"][0]["count"] == 4

    # Clean-room arksim-v2 export strictly matches allowed keys & expands count > 1
    v2 = sl_mod.export_aklevel_to_arksim_v2(gauntlet)
    assert set(v2.keys()) == {"v", "id", "name", "meta", "stage", "spawns"}
    assert v2["v"] == 2
    assert set(v2["meta"].keys()) == {"difficulty", "tags", "note", "deployLimit", "lifeLimit"}
    assert set(v2["stage"].keys()) == {"rows", "rect", "routes"}
    assert v2["stage"]["rect"] == {"r0": 0, "r1": 5, "c0": 0, "c1": 8}
    assert all(set(sp.keys()) == {"id", "at", "enemy", "route"} for sp in v2["spawns"])
    # 4 + 3 + 3 + 2 = 12 expanded spawns
    assert len(v2["spawns"]) == 12
    slime_times = [sp["at"] for sp in v2["spawns"] if sp["enemy"] == "enemy_1007_slime"]
    assert slime_times == [2.0, 4.0, 6.0, 8.0]

    # Roundtrip arksim-v2 -> aklevel/v1
    reimp_v2 = sl_mod.import_arksim_v2_to_aklevel(v2, level_id="roundtrip_v2")
    assert reimp_v2["rows"] == 6 and reimp_v2["cols"] == 9
    assert reimp_v2["tiles"] == gauntlet["tiles"]
    assert len(reimp_v2["routes"]) == 2
    assert len(reimp_v2["spawns"]) == 12
    assert reimp_v2["options"]["characterLimit"] == gauntlet["options"]["characterLimit"]
    assert reimp_v2["options"]["maxLifePoint"] == gauntlet["options"]["maxLifePoint"]

    # Rejections
    bad_schema = copy.deepcopy(gauntlet)
    bad_schema["schema"] = "aklevel/v9"
    with pytest.raises(ValueError, match="schema"):
        sl_mod.validate_aklevel(bad_schema)

    bad_rows = copy.deepcopy(gauntlet)
    bad_rows["rows"] = 2
    with pytest.raises(ValueError, match="rows"):
        sl_mod.validate_aklevel(bad_rows)

    bad_tile = copy.deepcopy(gauntlet)
    bad_tile["tiles"][0][0] = "tile_lava"
    with pytest.raises(ValueError, match="Invalid tile key"):
        sl_mod.validate_aklevel(bad_tile)

    bad_route = copy.deepcopy(gauntlet)
    bad_route["spawns"][0]["route_index"] = 99
    with pytest.raises(ValueError, match="route_index"):
        sl_mod.validate_aklevel(bad_route)

    bad_cp = copy.deepcopy(gauntlet)
    bad_cp["routes"][0]["checkpoints"][0]["type"] = "TELEPORT"
    with pytest.raises(ValueError, match="MOVE or WAIT_FOR_SECONDS"):
        sl_mod.validate_aklevel(bad_cp)

    bad_mod = copy.deepcopy(gauntlet)
    bad_mod["spawns"][0]["mods"] = {"hp_mult": float("nan")}
    with pytest.raises(ValueError, match="Non-finite"):
        sl_mod.validate_aklevel(bad_mod)


def test_bundle_custom_levels_audit_and_compat(offline_studio_dirs):
    custom_lv = copy.deepcopy(sl_mod.get_level("rhodes_gauntlet_01"))
    custom_lv["id"] = "offline_lv_1"
    custom_lv["name"] = "Offline Level V1"
    custom_lv["builtin"] = False

    # Backward-compatible bundle WITHOUT custom_levels still validates cleanly
    legacy_payload = {
        "roguelike_packs": [],
        "story_packs": [],
        "custom_chars": [],
        "operator_mods": {},
        "tech_tree_enabled_ids": [],
        "runtime_rules": {},
    }
    legacy_bundle = {
        "schema": "akbundle/v1",
        "name": "Legacy",
        "exported_at": 1700000000,
        "sha256": sb_mod.compute_bundle_sha256(legacy_payload),
        "payload": legacy_payload,
    }
    assert sb_mod.validate_studio_bundle(legacy_bundle)["ok"] is True

    # Bundle WITH custom_levels + builtin collision
    payload = {
        **legacy_payload,
        "custom_levels": [custom_lv, copy.deepcopy(sl_mod.get_level("boss_arena_patriot"))],
    }
    bundle = {
        "schema": "akbundle/v1",
        "name": "Level Bundle",
        "exported_at": 1700000001,
        "sha256": sb_mod.compute_bundle_sha256(payload),
        "payload": payload,
    }
    audit = sb_mod.validate_studio_bundle(bundle)
    assert audit["ok"] is True
    assert audit["counts"]["custom_levels"] == 2
    assert any(
        c["kind"] == "custom_level" and c["id"] == "boss_arena_patriot" and c["reason"] == "builtin"
        for c in audit["conflicts"]
    )
    imp = sb_mod.import_studio_bundle(bundle, mode="merge", trigger_reload=False)
    assert imp["imported"]["custom_levels"] == ["offline_lv_1"]
    assert imp["skipped"]["custom_levels"] == ["boss_arena_patriot"]

    # Overwrite updates user level but never overwrites builtin
    v2_lv = copy.deepcopy(custom_lv)
    v2_lv["name"] = "Offline Level V2"
    v2_payload = {**legacy_payload, "custom_levels": [v2_lv]}
    v2_bundle = {
        "schema": "akbundle/v1",
        "name": "Level Bundle V2",
        "exported_at": 1700000002,
        "sha256": sb_mod.compute_bundle_sha256(v2_payload),
        "payload": v2_payload,
    }
    imp_m = sb_mod.import_studio_bundle(v2_bundle, mode="merge", trigger_reload=False)
    assert imp_m["skipped"]["custom_levels"] == ["offline_lv_1"]
    assert sl_mod.get_level("offline_lv_1")["name"] == "Offline Level V1"

    imp_ow = sb_mod.import_studio_bundle(v2_bundle, mode="overwrite", trigger_reload=False)
    assert imp_ow["imported"]["custom_levels"] == ["offline_lv_1"]
    assert sl_mod.get_level("offline_lv_1")["name"] == "Offline Level V2"


def test_subprocess_import_without_res_excel(tmp_path):
    """Ensure S2–S5 modules never eagerly read res/excel/*.json at import time."""
    conf_dir = tmp_path / "conf"
    conf_dir.mkdir(parents=True, exist_ok=True)
    (conf_dir / "config.json").write_text('{"debug": false}', encoding="utf-8")

    repo_src = str((Path(__file__).resolve().parents[1] / "src").resolve())
    env = dict(os.environ)
    env["PYTHONPATH"] = repo_src
    env["PROD_FLAG"] = "1"
    code = (
        "from openbachelors.util.const_json_loader import const_json_loader\n"
        "assert not any('res/excel/' in k for k in const_json_loader.const_json_dict)\n"
        "from openbachelors.admin import studio_stories, studio_chars, studio_levels, studio_bundle, studio_roguelike\n"
        "sid, cids = studio_stories._bind_carrier('rogue_5', 2)\n"
        "assert sid.startswith('scene_ro5_mock_') and len(cids) == 2\n"
        "assert studio_chars.search_studio_skills('test')['total'] == 0\n"
        "assert studio_levels.search_studio_enemies('slime')['total'] == 0\n"
        "assert len(studio_levels.list_levels()['levels']) == 2\n"
        "assert studio_levels.get_level_runtime_payload()['ok'] is True\n"
        "assert studio_bundle.get_studio_runtime_payload()['ok'] is True\n"
        "from pathlib import Path\n"
        "base = Path.cwd() / 'studio'\n"
        "studio_roguelike.STUDIO_PACKS_DIR = base / 'packs'\n"
        "studio_stories.STUDIO_STORIES_DIR = base / 'stories'\n"
        "studio_chars.STUDIO_CHARS_DIR = base / 'chars'\n"
        "studio_levels.STUDIO_LEVELS_DIR = base / 'levels'\n"
        "studio_bundle.OPERATOR_MODS_PATH = base / 'operator_mods.json'\n"
        "empty_payload = {'roguelike_packs': [], 'story_packs': [], 'custom_chars': [], 'custom_levels': [], 'operator_mods': {}, 'tech_tree_enabled_ids': [], 'runtime_rules': {}}\n"
        "empty_bundle = {'schema': 'akbundle/v1', 'name': 'Offline', 'exported_at': 1, 'sha256': studio_bundle.compute_bundle_sha256(empty_payload), 'payload': empty_payload}\n"
        "assert studio_bundle.validate_studio_bundle(empty_bundle)['ok'] is True\n"
        "print('OFFLINE_OK')\n"
    )
    proc = subprocess.run(
        [sys.executable, "-c", code],
        cwd=str(tmp_path),
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert proc.returncode == 0, f"stdout={proc.stdout}\nstderr={proc.stderr}"
    assert "OFFLINE_OK" in proc.stdout


def test_subprocess_blocks_heavy_3p_deps(tmp_path):
    """Ensure offline admin/studio modules never import heavy 3P dependencies."""
    conf_dir = tmp_path / "conf"
    conf_dir.mkdir(parents=True, exist_ok=True)
    (conf_dir / "config.json").write_text('{"debug": false}', encoding="utf-8")

    repo_src = str((Path(__file__).resolve().parents[1] / "src").resolve())
    env = dict(os.environ)
    env["PYTHONPATH"] = repo_src
    env["PROD_FLAG"] = "1"
    code = (
        "import sys\n"
        "BLOCKED = ('pathvalidate', 'Crypto', 'aiofiles', 'httpx', 'fastapi', 'pydantic', 'psycopg')\n"
        "class _Blocker:\n"
        "    def find_spec(self, fullname, path, target=None):\n"
        "        top = fullname.split('.')[0]\n"
        "        if top in BLOCKED:\n"
        "            raise ImportError(f'Blocked heavy 3P dep in offline mode: {fullname}')\n"
        "        return None\n"
        "sys.meta_path.insert(0, _Blocker())\n"
        "import openbachelors.admin as adm\n"
        "from openbachelors.util import log_helper\n"
        "assert log_helper.IS_DEBUG is False\n"
        "from openbachelors.admin import (\n"
        "    special_ops, battle_reports, studio_roguelike,\n"
        "    studio_stories, studio_chars, studio_levels, studio_bundle,\n"
        ")\n"
        "assert special_ops.is_char_id('char_002_amiya') is True\n"
        "assert len(studio_levels.list_levels()['levels']) == 2\n"
        "assert len(studio_stories.list_stories()['stories']) >= 2\n"
        "assert len(studio_chars.list_custom_chars()['chars']) >= 2\n"
        "assert battle_reports.list_battle_reports()['ok'] is True\n"
        "assert studio_levels.get_level_runtime_payload()['ok'] is True\n"
        "assert studio_bundle.get_studio_runtime_payload()['ok'] is True\n"
        "assert 'get_special_ops_catalog' in adm.__all__\n"
        "print('NO_HEAVY_DEPS_OK')\n"
    )
    proc = subprocess.run(
        [sys.executable, "-c", code],
        cwd=str(tmp_path),
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert proc.returncode == 0, f"stdout={proc.stdout}\nstderr={proc.stderr}"
    assert "NO_HEAVY_DEPS_OK" in proc.stdout


def test_bundle_sha256_canonicalizes_integer_floats():
    """S-P1-11: Python 1.0/-1.0/-0.0 and browser JSON 1/-1/0 must hash identically."""
    py_payload = {
        "roguelike_packs": [],
        "story_packs": [],
        "custom_chars": [],
        "custom_levels": [
            {
                "id": "lv_hash_test",
                "options": {"cost_increase_time": 1.0, "init_dp": 10.0, "offset": -1.0, "zero": -0.0},
                "spawns": [{"hp_ratio": 1.0, "atk_ratio": 1.5}],
            }
        ],
    }
    js_payload = {
        "roguelike_packs": [],
        "story_packs": [],
        "custom_chars": [],
        "custom_levels": [
            {
                "id": "lv_hash_test",
                "options": {"cost_increase_time": 1, "init_dp": 10, "offset": -1, "zero": 0},
                "spawns": [{"hp_ratio": 1, "atk_ratio": 1.5}],
            }
        ],
    }
    assert sb_mod.compute_bundle_sha256(py_payload) == sb_mod.compute_bundle_sha256(js_payload)
    with pytest.raises(ValueError):
        sb_mod.compute_bundle_sha256({"bad": float("inf")})


def test_bundle_selective_export_omits_unselected_and_skips_on_overwrite(tmp_path, monkeypatch):
    """S-P2-18: Unselected sections are omitted from export payload and skipped on overwrite import."""
    monkeypatch.setattr(sr_mod, "STUDIO_PACKS_DIR", tmp_path / "packs")
    monkeypatch.setattr(sr_mod, "TECH_TREE_PATH", tmp_path / "tech_tree.json")
    monkeypatch.setattr(sr_mod, "STUDIO_RULES_PATH", tmp_path / "runtime_rules.json")
    monkeypatch.setattr(ss_mod, "STUDIO_STORIES_DIR", tmp_path / "stories")
    monkeypatch.setattr(ss_mod, "STORY_STATE_PATH", tmp_path / "story_state.json")
    monkeypatch.setattr(sc_mod, "STUDIO_CHARS_DIR", tmp_path / "chars")
    monkeypatch.setattr(sl_mod, "STUDIO_LEVELS_DIR", tmp_path / "levels")
    monkeypatch.setattr(sb_mod, "OPERATOR_MODS_PATH", tmp_path / "operator_mods.json")

    sr_mod.update_tech_tree(enabled_ids=["eco_start_gold_30", "cmb_start_shield_10"])
    sr_mod.update_studio_rules({"endless_mode": True, "custom_seed": "keep_me"})

    bundle = sb_mod.export_studio_bundle(
        name="Selective Export",
        include_builtin=False,
        include_mods=False,
        include_tech=False,
        include_rules=False,
    )
    payload = bundle["payload"]
    assert "operator_mods" not in payload
    assert "tech_tree_enabled_ids" not in payload
    assert "runtime_rules" not in payload
    assert sb_mod.validate_studio_bundle(bundle)["ok"] is True

    # Overwrite import MUST NOT clear existing tech tree or runtime rules when sections were omitted
    imp = sb_mod.import_studio_bundle(bundle, mode="overwrite", trigger_reload=False)
    assert imp["ok"] is True
    assert imp["imported"]["tech_tree_updated"] is False
    assert imp["imported"]["runtime_rules_updated"] is False
    assert sr_mod._load_enabled_tech_ids() == {"eco_start_gold_30", "cmb_start_shield_10"}
    assert sr_mod.get_studio_rules()["endless_mode"] is True
    assert sr_mod.get_studio_rules()["custom_seed"] == "keep_me"


def test_bundle_import_cross_file_rollback_on_failure(tmp_path, monkeypatch):
    """S-P1-12: Failure mid-import restores overwritten files and unlinks newly created files."""
    monkeypatch.setattr(sr_mod, "STUDIO_PACKS_DIR", tmp_path / "packs")
    monkeypatch.setattr(sr_mod, "TECH_TREE_PATH", tmp_path / "tech_tree.json")
    monkeypatch.setattr(sr_mod, "STUDIO_RULES_PATH", tmp_path / "runtime_rules.json")
    monkeypatch.setattr(ss_mod, "STUDIO_STORIES_DIR", tmp_path / "stories")
    monkeypatch.setattr(ss_mod, "STORY_STATE_PATH", tmp_path / "story_state.json")
    monkeypatch.setattr(sc_mod, "STUDIO_CHARS_DIR", tmp_path / "chars")
    monkeypatch.setattr(sl_mod, "STUDIO_LEVELS_DIR", tmp_path / "levels")
    monkeypatch.setattr(sb_mod, "OPERATOR_MODS_PATH", tmp_path / "operator_mods.json")

    orig_pack = sr_mod.save_pack(
        {
            "id": "rb_pack",
            "name": "Original Pack V1",
            "theme": "rogue_5",
            "zones": [
                {
                    "zone_index": 1,
                    "name": "Z1",
                    "nodes": [{"x": 0, "y": 0, "type": "SHOP", "next": [], "zone_end": True}],
                }
            ],
        }
    )
    updated_pack = copy.deepcopy(orig_pack)
    updated_pack["name"] = "Overwritten Pack V2"

    new_pack = copy.deepcopy(orig_pack)
    new_pack["id"] = "rb_pack_new"
    new_pack["name"] = "Brand New Pack"

    new_story = {
        "schema": "akstory/v1",
        "id": "rb_story_fail",
        "name": "Story That Fails Write",
        "theme": "rogue_5",
        "scenes": [
            {
                "scene_id": "s0",
                "title": "t",
                "body": "b",
                "choices": [{"choice_id": "c0", "label": "ok"}],
            }
        ],
    }

    payload = {
        "roguelike_packs": [updated_pack, new_pack],
        "story_packs": [new_story],
        "custom_chars": [],
        "custom_levels": [],
    }
    bundle = {
        "schema": "akbundle/v1",
        "name": "Rollback Test",
        "exported_at": 1700000000,
        "sha256": sb_mod.compute_bundle_sha256(payload),
        "payload": payload,
    }

    def _boom_save_story(_story):
        raise OSError("Simulated disk full during story write")

    monkeypatch.setattr(ss_mod, "save_story", _boom_save_story)

    with pytest.raises(OSError, match="Simulated disk full"):
        sb_mod.import_studio_bundle(bundle, mode="overwrite", trigger_reload=False)

    # Pre-existing pack must be rolled back to V1, and newly created pack must be removed
    assert sr_mod.get_pack("rb_pack")["name"] == "Original Pack V1"
    assert not sr_mod._pack_file("rb_pack_new").exists()
    assert not ss_mod._story_file("rb_story_fail").exists()


def test_battle_reports_reject_non_finite_overflow(tmp_path, monkeypatch):
    """S-P2-6: Overflowing derived totals/DPS must raise ValueError instead of writing Infinity."""
    from openbachelors.admin import battle_reports as br_mod

    monkeypatch.setattr(br_mod, "BATTLE_REPORTS_DIR", tmp_path / "battle_reports")

    # Two 1e308 entries overflow total_damage -> Infinity
    with pytest.raises(ValueError, match="Non-finite"):
        br_mod.save_battle_report(
            {
                "stage_id": "main_01-07",
                "duration_sec": 10.0,
                "operators": [
                    {"char_id": "char_002_amiya", "phys_dmg": 1e308},
                    {"char_id": "char_103_angel", "phys_dmg": 1e308},
                ],
            }
        )

    # 1e308 / 0.1 overflows dps -> Infinity
    with pytest.raises(ValueError, match="Non-finite"):
        br_mod.save_battle_report(
            {
                "stage_id": "main_01-07",
                "duration_sec": 0.0,
                "operators": [{"char_id": "char_002_amiya", "phys_dmg": 1e308}],
            }
        )

    assert list((tmp_path / "battle_reports").glob("*.json")) == []


def test_subprocess_offline_export_bundle_and_summary_without_res_excel(tmp_path):
    """S-P2-23: Real export_studio_bundle & get_studio_summary work without res/excel or heavy 3P deps."""
    conf_dir = tmp_path / "conf"
    conf_dir.mkdir(parents=True, exist_ok=True)
    (conf_dir / "config.json").write_text('{"debug": false}', encoding="utf-8")

    repo_src = str((Path(__file__).resolve().parents[1] / "src").resolve())
    env = dict(os.environ)
    env["PYTHONPATH"] = repo_src
    env["PROD_FLAG"] = "1"
    code = (
        "import sys\n"
        "from pathlib import Path\n"
        "BLOCKED = ('pathvalidate', 'Crypto', 'aiofiles', 'httpx', 'fastapi', 'pydantic', 'psycopg')\n"
        "class _Blocker:\n"
        "    def find_spec(self, fullname, path, target=None):\n"
        "        if fullname.split('.')[0] in BLOCKED:\n"
        "            raise ImportError(f'Blocked heavy 3P dep: {fullname}')\n"
        "        return None\n"
        "sys.meta_path.insert(0, _Blocker())\n"
        "from openbachelors.util import save_lock\n"
        "from openbachelors.admin import studio_roguelike, studio_stories, studio_chars, studio_levels, studio_bundle, battle_reports\n"
        "base = Path.cwd() / 'studio_offline'\n"
        "studio_roguelike.STUDIO_PACKS_DIR = base / 'packs'\n"
        "studio_roguelike.TECH_TREE_PATH = base / 'tech.json'\n"
        "studio_roguelike.STUDIO_RULES_PATH = base / 'rules.json'\n"
        "studio_stories.STUDIO_STORIES_DIR = base / 'stories'\n"
        "studio_stories.STORY_STATE_PATH = base / 'story_state.json'\n"
        "studio_chars.STUDIO_CHARS_DIR = base / 'chars'\n"
        "studio_levels.STUDIO_LEVELS_DIR = base / 'levels'\n"
        "studio_levels.LEVEL_RUNTIME_PATH = base / 'level_runtime.json'\n"
        "studio_bundle.OPERATOR_MODS_PATH = base / 'operator_mods.json'\n"
        "battle_reports.BATTLE_REPORTS_DIR = base / 'reports'\n"
        "studio_roguelike.save_pack({\n"
        "    'id': 'offline_custom_pack',\n"
        "    'name': 'Offline Pack',\n"
        "    'theme': 'rogue_5',\n"
        "    'zones': [{'zone_index': 1, 'name': 'Z1', 'nodes': [{'x': 0, 'y': 0, 'type': 'SHOP', 'next': [], 'zone_end': True}]}],\n"
        "})\n"
        "b_user = studio_bundle.export_studio_bundle(name='OfflineUser', include_builtin=False)\n"
        "assert b_user['schema'] == 'akbundle/v1'\n"
        "assert [p['id'] for p in b_user['payload']['roguelike_packs']] == ['offline_custom_pack']\n"
        "assert studio_bundle.validate_studio_bundle(b_user)['ok'] is True\n"
        "b_all = studio_bundle.export_studio_bundle(name='OfflineAll', include_builtin=True)\n"
        "assert studio_bundle.validate_studio_bundle(b_all)['ok'] is True\n"
        "summary = studio_bundle.get_studio_summary()\n"
        "assert summary['ok'] is True and summary['packs_count'] == 1\n"
        "with save_lock.player_save_lock('offline_u1', lock_dir=base / 'locks'):\n"
        "    with save_lock.player_save_lock('offline_u1', lock_dir=base / 'locks'):\n"
        "        pass\n"
        "print('OFFLINE_EXPORT_SUMMARY_OK')\n"
    )
    proc = subprocess.run(
        [sys.executable, "-c", code],
        cwd=str(tmp_path),
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert proc.returncode == 0, f"stdout={proc.stdout}\nstderr={proc.stderr}"
    assert "OFFLINE_EXPORT_SUMMARY_OK" in proc.stdout
