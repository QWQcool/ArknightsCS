"""Copyright-table-free contract tests for D1-D3 Live Roguelike Director,
Run Map Archives, Report Cards, Branching SL Timeline Tree, Custom Operator
Combo Validator, and S2xS3xS5 Campaign Mod Packs (runs cleanly on CI without
res/excel/ or fastapi)."""

from __future__ import annotations

from copy import deepcopy
import time

import pytest

from openbachelors.admin import battle_reports as br_mod
from openbachelors.admin import snapshots as snap_mod
from openbachelors.admin import studio_bundle as sb_mod
from openbachelors.admin import studio_chars as sc_mod
from openbachelors.admin import studio_director as sd_mod
from openbachelors.admin import studio_levels as sl_mod
from openbachelors.admin import studio_roguelike as sr_mod
from openbachelors.admin import studio_stories as ss_mod
from openbachelors.admin import trainer_state as ts_mod


def _make_fake_rlv2_player_data(theme: str = "rogue_5", seed: str = "AK-TEST-1234") -> dict:
    """Minimal dict-backed PlayerData mimicking an active rlv2 run."""
    zone0 = sd_mod.build_zone_from_preset(theme, 1000, "official_diamond", seed=seed)
    return {
        "rlv2": {
            "pinned": theme,
            "current": {
                "game": {
                    "theme": theme,
                    "mode": "NORMAL",
                    "modeGrade": 3,
                    "start": int(time.time()) - 120,
                    "seed": seed,
                    "_studio_seed": seed,
                },
                "player": {
                    "state": "WAIT_MOVE",
                    "cursor": {"zone": 1000, "position": {"x": 0, "y": 0}},
                    "pending": [],
                    "toEnding": f"{theme}_ending_1",
                    "chgEnding": False,
                    "property": {
                        "gold": 25,
                        "hp": {"current": 10, "max": 12},
                        "shield": 2,
                        "capacity": 8,
                        "level": 3,
                        "exp": 5,
                        "population": {"cost": 2, "max": 10},
                    },
                },
                "map": {"zones": {"1000": zone0}},
                "inventory": {
                    "relic": {
                        "r_0": {"index": "r_0", "id": f"{theme}_relic_legacy_1", "count": 1}
                    },
                    "recruit": {},
                },
                "troop": {
                    "chars": {
                        "1": {
                            "instId": "1",
                            "charId": "char_002_amiya",
                            "evolvePhase": 2,
                            "level": 80,
                        }
                    }
                },
                "record": {"brief": None},
                "module": {},
            },
        }
    }


@pytest.fixture()
def isolated_director_env(tmp_path, monkeypatch):
    reports_dir = tmp_path / "battle_reports"
    packs_dir = tmp_path / "roguelike_packs"
    stories_dir = tmp_path / "story_packs"
    chars_dir = tmp_path / "custom_chars"
    levels_dir = tmp_path / "custom_levels"
    archives_dir = tmp_path / "run_archives"
    snaps_dir = tmp_path / "rlv2_snapshots"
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
    monkeypatch.setattr(sd_mod, "RUN_ARCHIVES_DIR", archives_dir)
    monkeypatch.setattr(sd_mod, "DIRECTOR_TRIGGERS_PATH", tmp_path / "director_triggers.json")
    monkeypatch.setattr(snap_mod, "SNAPSHOTS_ROOT", snaps_dir)
    monkeypatch.setattr(sb_mod, "_use_mod_sandbox", lambda: False)

    old_trainer_path = ts_mod.trainer_state_store._path
    ts_mod.trainer_state_store.set_path(trainer_path)

    yield {
        "tmp_path": tmp_path,
        "archives_dir": archives_dir,
        "snaps_dir": snaps_dir,
        "packs_dir": packs_dir,
    }

    ts_mod.trainer_state_store.set_path(old_trainer_path)


def test_five_official_zone_presets_and_seed_determinism(isolated_director_env):
    presets = sd_mod.list_zone_presets("rogue_5")
    ids = [p["id"] for p in presets]
    assert ids == [
        "official_diamond",
        "official_wide_explore",
        "official_elite_gauntlet",
        "official_trade_haven",
        "official_boss_express",
    ]

    z_a = sd_mod.build_zone_from_preset("rogue_5", 1001, "official_diamond", seed="SEED-XYZ")
    z_b = sd_mod.build_zone_from_preset("rogue_5", 1001, "official_diamond", seed="SEED-XYZ")
    assert z_a == z_b

    # Theme-aware shop type: rogue_1 uses 8, rogue_5 uses 4096
    r1_trade = sd_mod.build_zone_from_preset("rogue_1", 1000, "official_trade_haven", seed="S1")
    r5_trade = sd_mod.build_zone_from_preset("rogue_5", 1000, "official_trade_haven", seed="S1")
    r1_types = {n["type"] for n in r1_trade["nodes"].values()}
    r5_types = {n["type"] for n in r5_trade["nodes"].values()}
    assert 8 in r1_types
    assert 4096 in r5_types

    # Boss express with instant-clear flag
    boss_z = sd_mod.build_zone_from_preset(
        "rogue_5",
        1001,
        "official_boss_express",
        seed="S-BOSS",
        clear_run_on_boss=True,
        ending_id="ro5_ending_3",
    )
    boss_nodes = [n for n in boss_z["nodes"].values() if n.get("type") == 4]
    assert boss_nodes
    assert all(n.get("_studio_clear_on_win") is True for n in boss_nodes)
    assert all(n.get("_studio_ending_id") == "ro5_ending_3" for n in boss_nodes)


def test_live_zone_surgery_hot_splice_custom_rewards_and_victory_settle(isolated_director_env):
    pd = _make_fake_rlv2_player_data("rogue_5", seed="AK-LIVE-0001")

    # 1. Inspect active run
    live = sd_mod.inspect_live_run(pd, "tester")
    assert live["active"] is True
    assert live["cursor"]["zone"] == 1000
    assert live["next_zone_idx"] == 1001
    assert len(live["presets"]) == 5
    assert len(live["available_endings"]) >= 1

    # 2. Customize Floor 2 while standing on Floor 1 (must NOT reset cursor or wipe Floor 1!)
    res_z2 = sd_mod.apply_zone_to_live_run(
        pd,
        1001,
        preset_id="official_wide_explore",
        seed="AK-LIVE-0001",
    )
    assert res_z2["ok"] is True
    assert res_z2["is_current_zone"] is False
    assert res_z2["needs_map_refresh"] is False
    assert pd["rlv2"]["current"]["player"]["cursor"]["zone"] == 1000
    assert "1000" in pd["rlv2"]["current"]["map"]["zones"]
    assert "1001" in pd["rlv2"]["current"]["map"]["zones"]

    # 3. Hot-splice an instant-clear final Boss shortcut right onto Floor 1!
    sp = sd_mod.splice_node_into_live_run(
        pd,
        zone_idx=1000,
        from_node_id="0",
        template="boss_shortcut",
        node_spec={
            "clear_run_on_win": True,
            "ending_id": "ro5_ending_3",
            "custom_rewards": {
                "gold": 60,
                "hope": 4,
                "hp": 2,
                "shield": 5,
                "relics": ["rogue_5_relic_legacy_1"],
                "tickets": ["rogue_5_recruit_ticket_warrior_sp"],
                "replace_default_rewards": True,
            },
        },
    )
    assert sp["ok"] is True
    assert sp["is_current_zone"] is True
    assert sp["needs_map_refresh"] is True
    new_nid = sp["new_node_id"]
    z0_nodes = pd["rlv2"]["current"]["map"]["zones"]["1000"]["nodes"]
    assert new_nid in z0_nodes
    spliced_node = z0_nodes[new_nid]
    assert spliced_node["_studio_clear_on_win"] is True
    assert spliced_node["_studio_spliced"] is True
    # Confirm edge from "0" -> spliced_node.pos exists
    assert any(
        e["x"] == spliced_node["pos"]["x"] and e["y"] == spliced_node["pos"]["y"]
        for e in z0_nodes["0"]["next"]
    )

    # 4. Patch node and move cursor onto spliced Boss node, test custom rewards + victory settle
    patched = sd_mod.patch_live_node(
        pd,
        zone_idx=1000,
        node_id=new_nid,
        patch={"story_pack_id": "my_story_1", "custom_level_id": "my_lvl_1"},
    )
    assert patched["node"]["story_pack_id"] == "my_story_1"
    assert patched["node"]["custom_level_id"] == "my_lvl_1"

    pd["rlv2"]["current"]["player"]["cursor"]["position"] = dict(spliced_node["pos"])
    default_opts = [{"index": 0, "items": [{"sub": 0, "id": "rogue_5_gold", "count": 2}], "done": 0}]
    updated_opts = sd_mod.apply_node_custom_rewards_on_battle_finish(pd, "rogue_5", default_opts)
    item_ids = [it["id"] for grp in updated_opts for it in grp.get("items", [])]
    assert "rogue_5_relic_legacy_1" in item_ids
    assert "rogue_5_recruit_ticket_warrior_sp" in item_ids
    assert pd["rlv2"]["current"]["player"]["property"]["shield"] >= 7  # 2 + 5

    # 5. Trigger clear_run_on_win -> requires confirmed battle win (T3-P1-1), then WAIT_SETTLE + real brief + auto-archive!
    assert sd_mod.handle_clear_run_on_win(pd, 1000, spliced_node) is False
    pd["rlv2"]["current"]["game"]["_studio_last_battle_result"] = {
        "win": True,
        "zone": 1000,
        "node_id": new_nid,
        "consumed": False,
    }
    cleared = sd_mod.handle_clear_run_on_win(pd, 1000, spliced_node)
    assert cleared is True
    # Consumed once: repeated call must not re-trigger
    assert sd_mod.handle_clear_run_on_win(pd, 1000, spliced_node) is False
    assert pd["rlv2"]["current"]["player"]["state"] == "WAIT_SETTLE"
    brief = pd["rlv2"]["current"]["record"]["brief"]
    assert brief["over"] is True
    assert brief["success"] == 1
    assert brief["ending"] == "ro5_ending_3"

    archives = sd_mod.list_run_archives()
    assert archives["total"] >= 1


def test_rogue6_gridzone_sync_and_archive_convert_pack_report_card(isolated_director_env):
    pd = _make_fake_rlv2_player_data("rogue_6", seed="AK-R6-9999")
    pd["rlv2"]["current"]["module"] = {"gridZone": {"zones": {}, "stepRemain": 5}}

    res = sd_mod.apply_zone_to_live_run(pd, 1001, preset_id="official_elite_gauntlet", seed="AK-R6-9999")
    assert res["ok"] is True
    gz_zones = pd["rlv2"]["current"]["module"]["gridZone"]["zones"]
    assert res["zone"]["id"] in gz_zones
    assert len(gz_zones[res["zone"]["id"]]["nodes"]) == res["node_count"]

    # Add a battle report matching a real stage inside the archived rogue_6 zones
    zone_stages = [
        n["stage"]
        for z in pd["rlv2"]["current"]["map"]["zones"].values()
        for n in z["nodes"].values()
        if n.get("stage")
    ]
    assert zone_stages
    # Add a battle report scoped to this player & run (T3-P2-9) plus an unrelated player report
    pd["rlv2"]["current"]["game"]["_studio_run_id"] = "run_r6_9999"
    pd["rlv2"]["current"]["game"]["_studio_fought_stages"] = [zone_stages[0]]
    br_mod.save_battle_report(
        {
            "stage_id": zone_stages[0],
            "mode": "rlv2",
            "duration_sec": 45.0,
            "victory": True,
            "player_id": "tester",
            "run_id": "run_r6_9999",
            "operators": [
                {"char_id": "char_002_amiya", "damage": 32000, "dps": 711.1},
                {"char_id": "char_504_rguard", "damage": 18000, "dps": 400.0},
            ],
        }
    )
    br_mod.save_battle_report(
        {
            "stage_id": zone_stages[0],
            "mode": "rlv2",
            "duration_sec": 20.0,
            "victory": True,
            "player_id": "other_player",
            "run_id": "other_run",
            "operators": [{"char_id": "char_002_amiya", "damage": 999999, "dps": 50000.0}],
        }
    )

    arch = sd_mod.archive_run_from_player_data(
        pd,
        player_id="tester",
        title="R6 神种子留档",
        outcome="victory",
        ending_id="ro6_ending_1",
    )
    aid = arch["id"]

    card = sd_mod.get_archive_report_card(aid)
    assert card["archive_id"] == aid
    assert card["seed"] == "AK-R6-9999"
    assert card["zones_count"] == 2
    assert card["dps_summary"]["battles_count"] >= 1

    # Convert archived run into editable .akrogue.json Studio pack!
    conv = sd_mod.convert_archive_to_pack(aid, pack_id="from_r6_archive", name="R6 二创包")
    assert conv["ok"] is True
    loaded_pack = sr_mod.get_pack("from_r6_archive")
    assert loaded_pack["seed"] == "AK-R6-9999"
    assert loaded_pack["source_archive_id"] == aid
    assert len(loaded_pack["zones"]) == 2

    # Replay archive in both modes
    rep_seed = sd_mod.replay_archive(aid, pd, mode="set_seed_only")
    assert rep_seed["ok"] is True
    assert sr_mod.get_studio_rules()["custom_seed"] == "AK-R6-9999"

    # Path traversal protection
    with pytest.raises(ValueError):
        sd_mod.get_run_archive("../evil")


def test_branching_sl_timeline_tree(isolated_director_env):
    pd = _make_fake_rlv2_player_data("rogue_5", seed="AK-SL-TREE")

    s1 = snap_mod.save_snapshot("tester", pd, name="Floor1 Start", auto=False, branch_label="主线")
    pd["rlv2"]["current"]["player"]["property"]["gold"] = 50
    pd["rlv2"]["current"]["player"]["cursor"]["position"] = {"x": 1, "y": 0}
    s2 = snap_mod.save_snapshot("tester", pd, name="Branch A", auto=True, reason="moveTo")
    assert s2["parent_id"] == s1["id"]

    # Restore back to s1 -> HEAD moves to s1
    snap_mod.restore_snapshot("tester", s1["id"], pd)
    assert pd["rlv2"]["current"]["player"]["property"]["gold"] == 25

    # Advance into a new parallel branch B -> parent MUST be s1 (not s2!)
    pd["rlv2"]["current"]["player"]["property"]["gold"] = 88
    pd["rlv2"]["current"]["player"]["cursor"]["position"] = {"x": 1, "y": 1}
    s3 = snap_mod.save_snapshot("tester", pd, name="Branch B", auto=False, branch_label="隐藏线")
    assert s3["parent_id"] == s1["id"]

    tree = snap_mod.get_snapshot_tree("tester")
    assert tree["ok"] is True
    assert tree["head_id"] == s3["id"]
    by_id = {n["id"]: n for n in tree["nodes"]}
    assert set(by_id[s1["id"]]["children_ids"]) == {s2["id"], s3["id"]}
    assert by_id[s2["id"]]["depth"] == 1
    assert by_id[s3["id"]]["depth"] == 1
    assert by_id[s2["id"]]["branch_index"] != by_id[s3["id"]]["branch_index"]

    # Rename branch label
    renamed = snap_mod.update_snapshot_branch("tester", s3["id"], branch_label="终局速通线")
    assert renamed["branch_label"] == "终局速通线"

    # Deleting parent reparents children cleanly without orphaning
    assert snap_mod.delete_snapshot("tester", s1["id"]) is True
    tree_after = snap_mod.get_snapshot_tree("tester")
    by_id_after = {n["id"]: n for n in tree_after["nodes"]}
    assert by_id_after[s2["id"]]["parent_id"] is None
    assert by_id_after[s3["id"]]["parent_id"] is None


def test_custom_char_combo_validator_and_campaign_pack(isolated_director_env):
    # 1. Custom operator combo validator
    ok_res = sc_mod.validate_custom_char_combo(
        {
            "base_char_id": "char_002_amiya",
            "name": "阿米娅·导演特化",
            "skills": ["skchr_amiya_2", "skchr_amiya_3"],
            "stats": {"max_hp": 2400, "atk": 950, "def": 260, "cost": 20},
        }
    )
    assert ok_res["ok"] is True
    assert ok_res["valid"] is True
    assert 0 <= ok_res["power_score"] <= 999
    assert ok_res["tier_label"] in ("标准均衡", "高难特化", "破格超模", "数值失控")

    bad_res = sc_mod.validate_custom_char_combo(
        {
            "base_char_id": "char_002_amiya",
            "skills": ["skchr_amiya_2", "skchr_amiya_2"],
            "stats": {"max_hp": -10, "atk": 9999},
        }
    )
    assert bad_res["valid"] is False
    assert len(bad_res["errors"]) >= 1
    assert len(bad_res["warnings"]) >= 1

    # 2. Unified S2 x S3 x S5 Campaign Mod Pack
    ss_mod.save_story(
        {
            "schema": "akstory/v1",
            "id": "camp_story_1",
            "name": "剧本开篇",
            "theme": "rogue_5",
            "entry_scene_id": "start",
            "scenes": [
                {
                    "scene_id": "start",
                    "title": "未知的岔路",
                    "body": "发现一条捷径",
                    "choices": [
                        {
                            "choice_id": "c1",
                            "label": "继续",
                            "effects": [{"type": "add_gold", "value": 10}],
                        }
                    ],
                }
            ],
        }
    )
    sample_lvl = deepcopy(sl_mod.get_level(next(iter(sl_mod.BUILTIN_LEVEL_IDS))))
    sample_lvl["id"] = "camp_level_1"
    sample_lvl["name"] = "剧本自制首领关"
    sample_lvl.pop("builtin", None)
    sl_mod.save_level(sample_lvl)
    sr_mod.save_pack(
        {
            "id": "camp_pack_1",
            "name": "自制肉鸽剧本",
            "theme": "rogue_5",
            "zones": [
                {
                    "id": "zone_1",
                    "index": 1000,
                    "nodes": [
                        {
                            "id": "0",
                            "x": 0,
                            "y": 0,
                            "type": "INCIDENT",
                            "next": ["100"],
                            "story_pack_id": "camp_story_1",
                        },
                        {
                            "id": "100",
                            "x": 1,
                            "y": 0,
                            "type": "BOSS",
                            "stage": "ro5_b_1",
                            "next": [],
                            "zone_end": True,
                            "clear_run_on_win": True,
                            "custom_level_id": "camp_level_1",
                            "custom_rewards": {"gold": 50, "hope": 5},
                        },
                    ],
                }
            ],
        }
    )

    insp = sb_mod.inspect_campaign("camp_pack_1")
    assert insp["ok"] is True
    assert insp["ready"] is True
    assert insp["story_ids"] == ["camp_story_1"]
    assert insp["level_ids"] == ["camp_level_1"]
    assert insp["custom_reward_nodes"] == 1
    assert insp["boss_clear_nodes"] == 1

    bundle = sb_mod.export_campaign_bundle("camp_pack_1", name="Test Campaign")
    assert bundle["bundle_type"] == "campaign"
    assert bundle["campaign_meta"]["entry_pack_id"] == "camp_pack_1"
    assert len(bundle["payload"]["roguelike_packs"]) == 1
    assert len(bundle["payload"]["story_packs"]) == 1
    assert len(bundle["payload"]["custom_levels"]) == 1

    # Activate into live run and confirm carrier binding + active_pack_id
    pd = _make_fake_rlv2_player_data("rogue_5")
    act = sb_mod.activate_campaign_bundle(bundle, player_data=pd, apply_live=True)
    assert act["ok"] is True
    assert sr_mod.get_studio_rules()["active_pack_id"] == "camp_pack_1"
    bindings = sl_mod.list_level_bindings()["bindings"]
    assert any(
        b.get("stage_id") == "ro5_b_1" and b.get("custom_level_id") == "camp_level_1"
        for b in bindings
    )


def test_director_triggers_validation_templates_once_per_run_and_bundle_roundtrip(
    isolated_director_env,
):
    # 1. Built-in templates listing & schema validation
    initial = sd_mod.list_director_triggers()
    assert initial["ok"] is True
    assert initial["rules"] == []
    assert [t["id"] for t in initial["templates"]] == [
        "tpl_floor2_treasure_blessing",
        "tpl_floor1_win_boss_express",
        "tpl_floor2_reshape_floor3",
    ]

    with pytest.raises(ValueError):
        sd_mod.validate_trigger_rule(
            {"id": "../bad", "name": "x", "when": {"event": "run_start"}, "then": [{"kind": "banner_note", "text": "hi"}]}
        )
    with pytest.raises(ValueError):
        sd_mod.validate_trigger_rule(
            {"id": "ok_id", "name": "x", "when": {"event": "bad_event"}, "then": [{"kind": "banner_note", "text": "hi"}]}
        )
    with pytest.raises(ValueError):
        sd_mod.validate_trigger_rule(
            {"id": "ok_id", "name": "x", "when": {"event": "enter_zone", "zone": 12}, "then": [{"kind": "banner_note", "text": "hi"}]}
        )
    with pytest.raises(ValueError):
        sd_mod.validate_trigger_rule(
            {"id": "ok_id", "name": "x", "when": {"event": "run_start"}, "then": []}
        )

    # 2. Instantiate all 3 built-in templates + custom relic-gated rule
    t1 = sd_mod.instantiate_trigger_template("tpl_floor2_treasure_blessing")["rule"]
    t2 = sd_mod.instantiate_trigger_template("tpl_floor1_win_boss_express")["rule"]
    t3 = sd_mod.instantiate_trigger_template("tpl_floor2_reshape_floor3")["rule"]
    assert t1["id"] == "tpl_floor2_treasure_blessing"
    assert t2["id"] == "tpl_floor1_win_boss_express"
    assert t3["id"] == "tpl_floor2_reshape_floor3"

    ss_mod.save_story(
        {
            "schema": "akstory/v1",
            "id": "trig_story_1",
            "name": "奇遇秘闻",
            "theme": "rogue_5",
            "entry_scene_id": "s1",
            "scenes": [
                {
                    "scene_id": "s1",
                    "title": "秘闻",
                    "body": "偶遇信使",
                    "choices": [{"choice_id": "c1", "label": "收下"}],
                }
            ],
        }
    )

    sd_mod.save_trigger_rule(
        {
            "id": "custom_node_complete_rule",
            "name": "首层奇遇完成切结局",
            "enabled": True,
            "theme": "rogue_5",
            "once_per_run": True,
            "description": "条件测试",
            "when": {
                "event": "node_complete",
                "zone": 1,
                "node_type": "INCIDENT",
                "has_relic": "rogue_5_relic_legacy_1",
                "min_gold": 20,
                "min_hope": 5,
            },
            "then": [
                {"kind": "set_ending", "ending_id": "ro5_ending_4"},
                {"kind": "trigger_story", "story_pack_id": "trig_story_1"},
                {"kind": "apply_zone_preset", "target_zone": 9, "preset_key": "official_diamond"},
            ],
        }
    )

    # 3. Evaluate on fake active run with zones 1000, 1001, 1002
    pd = _make_fake_rlv2_player_data("rogue_5", seed="TRIG-SEED-1")
    pd["rlv2"]["current"]["map"]["zones"]["1001"] = sd_mod.build_zone_from_preset(
        "rogue_5", 1001, "official_diamond", seed="TRIG-SEED-1"
    )
    pd["rlv2"]["current"]["map"]["zones"]["1002"] = sd_mod.build_zone_from_preset(
        "rogue_5", 1002, "official_diamond", seed="TRIG-SEED-1"
    )

    # Fire battle_win on Floor 1 -> splices boss shortcut!
    fired_w = sd_mod.evaluate_director_triggers(pd, "battle_win", {"zone": 1000})
    assert [e["rule_id"] for e in fired_w] == ["tpl_floor1_win_boss_express"]
    z0_nodes = pd["rlv2"]["current"]["map"]["zones"]["1000"]["nodes"]
    assert any(nd.get("_studio_spliced") and nd.get("_studio_clear_on_win") for nd in z0_nodes.values())

    # Deduplication: second battle_win on Floor 1 must NOT fire again (once_per_run=True)
    assert sd_mod.evaluate_director_triggers(pd, "battle_win", {"zone": 1000}) == []

    # Fire enter_zone on Floor 2 -> grants +18 gold / +6 hope AND reshapes Floor 3 to official_boon_garden!
    gold_before = pd["rlv2"]["current"]["player"]["property"]["gold"]
    pop_max_before = pd["rlv2"]["current"]["player"]["property"]["population"]["max"]
    pd["rlv2"]["current"]["player"]["cursor"]["zone"] = 1001
    fired_z2 = sd_mod.evaluate_director_triggers(pd, "enter_zone", {"zone": 1001})
    assert {e["rule_id"] for e in fired_z2} == {
        "tpl_floor2_treasure_blessing",
        "tpl_floor2_reshape_floor3",
    }
    assert pd["rlv2"]["current"]["player"]["property"]["gold"] == gold_before + 18
    assert pd["rlv2"]["current"]["player"]["property"]["population"]["max"] == pop_max_before + 6
    assert (
        pd["rlv2"]["current"]["map"]["zones"]["1002"]["_studio_preset_id"]
        == "official_boon_garden"
    )

    # Fire node_complete on Floor 1 INCIDENT -> switches ending, triggers story, and skips non-existent Floor 9 safely
    pd["rlv2"]["current"]["player"]["cursor"]["zone"] = 1000
    fired_nc = sd_mod.evaluate_director_triggers(
        pd, "node_complete", {"zone": 1, "node_type": 32}
    )
    assert [e["rule_id"] for e in fired_nc] == ["custom_node_complete_rule"]
    assert pd["rlv2"]["current"]["player"]["toEnding"] == "ro5_ending_4"
    assert ss_mod.get_story_state()["active_story_id"] == "trig_story_1"
    assert "1008" not in pd["rlv2"]["current"]["map"]["zones"]

    # Manual fire respects force=False vs force=True and inspect_live_run surfaces log
    no_fire = sd_mod.fire_trigger_rule_on_live_run(
        pd, "tpl_floor2_treasure_blessing", force=False
    )
    assert no_fire["fired"] is False
    yes_fire = sd_mod.fire_trigger_rule_on_live_run(
        pd, "tpl_floor2_treasure_blessing", force=True
    )
    assert yes_fire["fired"] is True
    live = sd_mod.inspect_live_run(pd, "tester")
    assert "tpl_floor2_treasure_blessing" in live["fired_triggers"]
    assert len(live["trigger_log"]) == 5

    # 4. Campaign bundle export -> clear -> activate round-trip with director_triggers
    sr_mod.save_pack(
        {
            "id": "trig_camp_pack",
            "name": "带触发器的剧本包",
            "theme": "rogue_5",
            "zones": [
                {
                    "id": "zone_1",
                    "index": 1000,
                    "nodes": [{"id": "0", "x": 0, "y": 0, "type": "SHOP", "next": [], "zone_end": True}],
                }
            ],
        }
    )
    camp_bundle = sb_mod.export_campaign_bundle("trig_camp_pack", name="Triggered Campaign")
    assert len(camp_bundle["payload"]["director_triggers"]) == 4
    assert "trig_story_1" in camp_bundle["campaign_meta"]["story_ids"]
    assert sb_mod.validate_studio_bundle(camp_bundle)["ok"] is True

    # Delete all saved trigger rules on disk, then re-import via activate_campaign_bundle
    for r_id in [r["id"] for r in sd_mod.get_saved_trigger_rules()]:
        sd_mod.delete_trigger_rule(r_id)
    assert sd_mod.get_saved_trigger_rules() == []

    act_res = sb_mod.activate_campaign_bundle(camp_bundle)
    assert act_res["ok"] is True
    restored_ids = {r["id"] for r in sd_mod.get_saved_trigger_rules()}
    assert "tpl_floor2_treasure_blessing" in restored_ids
    assert "custom_node_complete_rule" in restored_ids
