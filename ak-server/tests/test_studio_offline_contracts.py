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
from openbachelors.admin import studio_roguelike as sr_mod
from openbachelors.admin import studio_stories as ss_mod
from openbachelors.admin import trainer_state as ts_mod


@pytest.fixture()
def offline_studio_dirs(tmp_path, monkeypatch):
    reports_dir = tmp_path / "battle_reports"
    packs_dir = tmp_path / "roguelike_packs"
    stories_dir = tmp_path / "story_packs"
    chars_dir = tmp_path / "custom_chars"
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


def test_subprocess_import_without_res_excel(tmp_path):
    """Ensure S2–S4 modules never eagerly read res/excel/*.json at import time."""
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
        "from openbachelors.admin import studio_stories, studio_chars, studio_bundle, studio_roguelike\n"
        "sid, cids = studio_stories._bind_carrier('rogue_5', 2)\n"
        "assert sid.startswith('scene_ro5_mock_') and len(cids) == 2\n"
        "assert studio_chars.search_studio_skills('test')['total'] == 0\n"
        "assert studio_bundle.get_studio_runtime_payload()['ok'] is True\n"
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
