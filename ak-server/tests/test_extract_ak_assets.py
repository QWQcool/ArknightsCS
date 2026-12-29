"""Offline, copyright-table-free unit tests for `scripts/extract-ak-assets.py`."""

from __future__ import annotations

import importlib.util
import json
import re
from pathlib import Path

import pytest

try:
    from PIL import Image
except ImportError:
    Image = None

HAS_PIL = Image is not None
requires_pil = pytest.mark.skipif(not HAS_PIL, reason="Pillow not installed in bare CI")

REPO_ROOT = Path(__file__).resolve().parents[2]
EXTRACTOR_PATH = REPO_ROOT / "scripts" / "extract-ak-assets.py"
SPINE_WEBGL_PATH = REPO_ROOT / "ak-launcher-ui" / "vendor" / "spine-webgl.js"


def _load_extractor_module():
    spec = importlib.util.spec_from_file_location("extract_ak_assets", EXTRACTOR_PATH)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


ext = _load_extractor_module()


# ---------------------------------------------------------------------------
# 1. ID Sanitization & Traversal Defense
# ---------------------------------------------------------------------------

def test_sanitize_id_valid_and_hash_escaped():
    assert ext.sanitize_id("char_1037_amiya3_sale#13") == "char_1037_amiya3_sale__13"
    assert ext.sanitize_id("bg_lonetrail_1") == "bg_lonetrail_1"
    assert ext.sanitize_id("char_002_amiya_1+") == "char_002_amiya_1"


@pytest.mark.parametrize(
    "bad_id",
    [
        "",
        "   ",
        "../secret",
        "foo/bar",
        "foo\\bar",
        ".hidden",
        "char_002\x00amiya",
        "a" * 129,
        "###",
    ],
)
def test_sanitize_id_rejects_traversal_and_invalid(bad_id: str):
    if bad_id == "###":
        # Replacing '#' with '__' yields '______' which strips to '' -> rejected
        with pytest.raises(ValueError):
            ext.sanitize_id(bad_id)
    else:
        with pytest.raises(ValueError):
            ext.sanitize_id(bad_id)


# ---------------------------------------------------------------------------
# 2. Split RGB + [alpha] Compositing & PMA Detection
# ---------------------------------------------------------------------------

@requires_pil
def test_merge_rgb_alpha_resizes_half_res_mask():
    rgb = Image.new("RGB", (16, 16), (200, 120, 60))
    # Half-resolution 8x8 mask: left half opaque (255), right half transparent (0)
    mask = Image.new("RGB", (8, 8), (0, 0, 0))
    for y in range(8):
        for x in range(4):
            mask.putpixel((x, y), (255, 255, 255))

    merged = ext.merge_rgb_alpha(rgb, mask)
    assert merged.mode == "RGBA"
    assert merged.size == (16, 16)
    # Far-left pixel must be opaque, far-right must be transparent
    assert merged.getpixel((1, 8)) == (200, 120, 60, 255)
    assert merged.getpixel((14, 8)) == (200, 120, 60, 0)


@requires_pil
def test_merge_rgb_alpha_without_mask_is_opaque_rgba():
    rgb = Image.new("RGB", (8, 8), (10, 20, 30))
    merged = ext.merge_rgb_alpha(rgb, None)
    assert merged.mode == "RGBA"
    assert merged.getpixel((0, 0)) == (10, 20, 30, 255)


@requires_pil
def test_detect_pma_distinguishes_straight_and_premultiplied():
    straight = Image.new("RGBA", (32, 32), (240, 220, 200, 80))
    assert ext.detect_pma(straight) is False

    pma = Image.new("RGBA", (32, 32), (60, 50, 40, 100))
    assert ext.detect_pma(pma) is True


# ---------------------------------------------------------------------------
# 3. Perceived Luminance & Adaptive Terra Glass Tone Classifier
# ---------------------------------------------------------------------------

def test_glass_tone_classifier_thresholds():
    assert ext.classify_glass_tone(183.19) == "light"
    assert ext.classify_glass_tone(125.0) == "light"
    assert ext.classify_glass_tone(124.9) == "dark"
    assert ext.classify_glass_tone(43.47) == "dark"


@requires_pil
def test_luma_and_glass_tone_classifier():
    bright = Image.new("RGB", (64, 36), (220, 232, 246))
    luma_bright = ext.compute_avg_luma(bright)
    assert luma_bright > 210.0
    assert ext.classify_glass_tone(luma_bright) == "light"

    dark = Image.new("RGB", (64, 36), (18, 26, 44))
    luma_dark = ext.compute_avg_luma(dark)
    assert luma_dark < 40.0
    assert ext.classify_glass_tone(luma_dark) == "dark"


# ---------------------------------------------------------------------------
# 4. LZ4AK Decompressor (Token Nibble Swap + Big-Endian Match Offset)
# ---------------------------------------------------------------------------

def test_decompress_lz4ak_literals_and_overlapping_rle():
    # Encode "ABCDABCDXXXXXXXXXX":
    # Seq 1: lit_len=4 ("ABCD"), match_len_nib=0 (+4=4), offset=4 (BE 0x00, 0x04) -> "ABCDABCD"
    # Seq 2: lit_len=1 ("X"), match_len_nib=5 (+4=9), offset=1 (BE 0x00, 0x01) -> "X"*10
    compressed = bytes(
        [
            (0 << 4) | 4,  # token1: match=0, lit=4
            *b"ABCD",
            0x00,
            0x04,  # BE offset 4
            (5 << 4) | 1,  # token2: match=5 (+4=9), lit=1
            *b"X",
            0x00,
            0x01,  # BE offset 1 (overlapping RLE)
        ]
    )
    decoded = ext.decompress_lz4ak(compressed, 18)
    assert decoded == b"ABCDABCDXXXXXXXXXX"


def test_decompress_lz4ak_rejects_bad_offset():
    bad = bytes([(0 << 4) | 2, *b"AB", 0x00, 0x09])  # offset 9 > op 2
    with pytest.raises(ValueError):
        ext.decompress_lz4ak(bad, 10)


# ---------------------------------------------------------------------------
# 5. Atlas Page Parsing & Rewriting + Animation Classification
# ---------------------------------------------------------------------------

def test_rewrite_atlas_pages_multi_page():
    atlas = (
        "\ndyn_illust_char_2023_ling.png\n"
        "size: 2048,2048\n"
        "format: RGBA8888\n"
        "part_a\n"
        "  rotate: false\n"
        "\n"
        "dyn_illust_char_2023_ling2.png\n"
        "size: 1024,1024\n"
        "format: RGBA8888\n"
        "part_b\n"
        "  rotate: true\n"
    )
    pages = ext._parse_atlas_pages(atlas)
    assert len(pages) == 2
    assert pages[0][1] == "dyn_illust_char_2023_ling.png"
    assert pages[0][2] == (2048, 2048)
    assert pages[1][1] == "dyn_illust_char_2023_ling2.png"
    assert pages[1][2] == (1024, 1024)

    rewritten = ext._rewrite_atlas_pages(atlas, ["page_0.png", "page_1.png"])
    assert "page_0.png\nsize: 2048,2048" in rewritten
    assert "page_1.png\nsize: 1024,1024" in rewritten
    assert "part_a" in rewritten and "part_b" in rewritten


def test_classify_animations():
    assert ext.classify_animations(["Idle", "Interact", "Special"]) == (
        "Idle",
        None,
        ["Interact", "Special"],
    )
    assert ext.classify_animations(["Start", "Idle", "Interact"]) == (
        "Idle",
        "Start",
        ["Interact", "Start"],
    )
    assert ext.classify_animations([]) == ("Idle", None, [])


# ---------------------------------------------------------------------------
# 6. Catalog Without `res/excel/` & Synthetic Mock Bundle Tree
# ---------------------------------------------------------------------------

def test_catalog_missing_game_dir(tmp_path: Path):
    res = ext.cmd_catalog(str(tmp_path / "does_not_exist"), tmp_path / "cache", None)
    assert res["ok"] is True
    assert res["available"] is False
    assert res["reason"] == "game_not_found"
    assert res["dynchars"] == []
    assert res["chararts"] == []
    assert res["home_bgs"] == []


def test_catalog_without_excel_and_with_persistent_overlay(tmp_path: Path):
    game_root = tmp_path / "Arknights"
    sa = game_root / "Arknights_Data" / "StreamingAssets" / "AB" / "Windows"
    pd = game_root / "Arknights_Data" / "PersistentData" / "Bundles"

    (sa / "arts" / "dynchars").mkdir(parents=True)
    (sa / "chararts").mkdir(parents=True)
    (sa / "arts" / "ui" / "homebackground" / "wrapper").mkdir(parents=True)
    (pd / "arts" / "ui" / "homebackground" / "wrapper").mkdir(parents=True)
    (pd / "audio" / "sound_beta_2" / "voice_cn").mkdir(parents=True)
    (pd / "audio" / "sound_beta_2" / "voice").mkdir(parents=True)

    # Create synthetic placeholder .ab files
    (sa / "arts" / "dynchars" / "char_1037_amiya3_sale#13.ab").write_bytes(b"stub")
    (sa / "arts" / "dynchars" / "char_1012_skadi2_2.ab").write_bytes(b"stub")
    (sa / "arts" / "dynchars" / "effect.ab").write_bytes(b"ignored")

    (sa / "chararts" / "char_1037_amiya3.ab").write_bytes(b"stub")
    (sa / "chararts" / "char_002_amiya.ab").write_bytes(b"stub")

    (sa / "arts" / "ui" / "homebackground" / "wrapper" / "bg_lonetrail_1.6b3a10.ab").write_bytes(b"stub")
    (sa / "arts" / "ui" / "homebackground" / "wrapper" / "bg_laterano_1.2cd6fe.ab").write_bytes(b"stub")
    (sa / "arts" / "ui" / "homebackground" / "home_background_icon_hub.43306b.ab").write_bytes(b"ignored")
    (pd / "arts" / "ui" / "homebackground" / "wrapper" / "bg_rhodes_flower_1.e23b3a.ab").write_bytes(b"stub")

    (pd / "audio" / "sound_beta_2" / "voice_cn" / "char_1037_amiya3.065715.ab").write_bytes(b"stub")
    (pd / "audio" / "sound_beta_2" / "voice" / "char_002_amiya.7e289e.ab").write_bytes(b"stub")

    # Pass an exe path to verify parent resolution, and non-existent excel_dir
    fake_exe = game_root / "Arknights.exe"
    fake_exe.write_bytes(b"MZ")

    res = ext.cmd_catalog(str(fake_exe), tmp_path / "cache", tmp_path / "no_excel")
    assert res["ok"] is True
    assert res["available"] is True
    assert res["default_dynchar_id"] == "char_1037_amiya3_sale#13"
    assert res["default_homebg_id"] == "bg_laterano_1"
    assert res["voice_langs"] == ["cn", "jp"]

    dyn_ids = [d["id"] for d in res["dynchars"]]
    assert dyn_ids == ["char_1037_amiya3_sale#13", "char_1012_skadi2_2"]
    assert res["dynchars"][0]["safe_id"] == "char_1037_amiya3_sale__13"
    assert res["dynchars"][0]["is_default"] is True

    hb_ids = [h["id"] for h in res["home_bgs"]]
    assert set(hb_ids) == {"bg_lonetrail_1", "bg_laterano_1", "bg_rhodes_flower_1"}
    assert hb_ids[0] == "bg_laterano_1"


def test_catalog_enriches_from_minimal_synthetic_excel(tmp_path: Path):
    ab = tmp_path / "ab"
    (ab / "arts" / "dynchars").mkdir(parents=True)
    (ab / "arts" / "dynchars" / "char_1037_amiya3_sale#13.ab").write_bytes(b"stub")
    (ab / "arts" / "ui" / "homebackground" / "wrapper").mkdir(parents=True)
    (ab / "arts" / "ui" / "homebackground" / "wrapper" / "bg_lonetrail_1.abc.ab").write_bytes(b"stub")

    excel = tmp_path / "excel"
    excel.mkdir()
    (excel / "char_patch_table.json").write_text(
        json.dumps(
            {
                "patchChars": {
                    "char_1037_amiya3": {
                        "name": "阿米娅",
                        "appellation": "Amiya",
                        "rarity": "TIER_5",
                        "profession": "MEDIC",
                    }
                }
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    (excel / "skin_table.json").write_text(
        json.dumps(
            {
                "charSkins": {
                    "char_1037_amiya3@sale#13": {
                        "charId": "char_1037_amiya3",
                        "dynIllustId": "dyn_illust_char_1037_amiya3_sale#13",
                        "displaySkin": {"skinName": "寰宇独奏", "skinGroupName": "测试系列"},
                    }
                }
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    (excel / "display_meta_table.json").write_text(
        json.dumps(
            {
                "homeBackgroundData": {
                    "homeBgDataList": [
                        {"bgId": "bg_lonetrail_1", "bgName": "星迹", "bgDes": "繁星", "bgType": "VARIABLE"}
                    ]
                }
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    res = ext.cmd_catalog(str(ab), tmp_path / "cache", excel)
    assert res["dynchars"][0]["name"] == "阿米娅(医疗)"
    assert res["dynchars"][0]["skin_name"] == "寰宇独奏"
    assert res["dynchars"][0]["label"] == "阿米娅(医疗) · 寰宇独奏"
    assert res["dynchars"][0]["rarity"] == 5
    assert res["home_bgs"][0]["name"] == "星迹"


# ---------------------------------------------------------------------------
# 7. Cache-Hit Fast Path & CLI Error Contract
# ---------------------------------------------------------------------------

def test_dynchar_cache_hit_fast_path(tmp_path: Path):
    cache_dir = tmp_path / "cache"
    d = cache_dir / "dynchars" / "char_1037_amiya3_sale__13"
    d.mkdir(parents=True)
    (d / "model.skel").write_bytes(b"skel")
    (d / "model.atlas").write_text("page_0.png\n", encoding="utf-8")
    (d / "page_0.png").write_bytes(b"png")
    mf = {
        "schema_version": ext.SCHEMA_VERSION,
        "id": "char_1037_amiya3_sale#13",
        "safe_id": "char_1037_amiya3_sale__13",
        "char_id": "char_1037_amiya3",
        "spine_version": "3.8.99",
        "format": "skel",
        "skel_file": "model.skel",
        "atlas_file": "model.atlas",
        "textures": ["page_0.png"],
        "pma": False,
        "scale": 1.0,
        "animations": ["Idle", "Interact"],
        "default_idle": "Idle",
        "start_anim": None,
        "interact_anims": ["Interact"],
    }
    (d / "manifest.json").write_text(json.dumps(mf), encoding="utf-8")

    res = ext.cmd_extract_dynchar(
        str(tmp_path / "unused_game"), cache_dir, "char_1037_amiya3_sale#13", force=False
    )
    assert res["ok"] is True
    assert res["cached"] is True
    assert res["rel_base"] == "dynchars/char_1037_amiya3_sale__13/"
    assert res["manifest"]["default_idle"] == "Idle"


def test_voice_cache_hit_includes_requested_lang_on_fallback(tmp_path: Path):
    cache_dir = tmp_path / "cache"
    d = cache_dir / "voices" / "char_1037_amiya3_jp"
    d.mkdir(parents=True)
    (d / "CN_042.wav").write_bytes(b"RIFF\x24\x00\x00\x00WAVE")
    mf = {
        "schema_version": ext.SCHEMA_VERSION,
        "char_id": "char_1037_amiya3",
        "source_char_id": "char_1037_amiya3",
        "lang": "cn",
        "clips": [
            {
                "key": "CN_042",
                "voice_id": "CN_042",
                "title": "问候",
                "text": "欢迎回家，博士。",
                "file": "CN_042.wav",
                "kind": "greeting",
                "duration": 2.0,
            }
        ],
    }
    (d / "manifest.json").write_text(json.dumps(mf), encoding="utf-8")

    res = ext.cmd_extract_voice(
        str(tmp_path / "unused_game"), cache_dir, "char_1037_amiya3", lang="jp", force=False
    )
    assert res["ok"] is True
    assert res["cached"] is True
    assert res["lang"] == "cn"
    assert res["requested_lang"] == "jp"
    assert res["rel_base"] == "voices/char_1037_amiya3_jp/"


def test_cli_returns_json_error_on_traversal_id(tmp_path: Path, capsys):
    rc = ext.main(
        [
            "extract-dynchar",
            "--game-dir",
            str(tmp_path),
            "--cache-dir",
            str(tmp_path / "cache"),
            "--id",
            "../../evil",
        ]
    )
    assert rc == 1
    out = json.loads(capsys.readouterr().out)
    assert out["ok"] is False
    assert "invalid asset id" in out["error"]


# ---------------------------------------------------------------------------
# 8. Bundled Spine WebGL Offline Hygiene Check
# ---------------------------------------------------------------------------

def test_vendored_spine_webgl_is_strictly_offline():
    assert SPINE_WEBGL_PATH.is_file(), "vendor/spine-webgl.js must be bundled"
    text = SPINE_WEBGL_PATH.read_text(encoding="utf-8")
    assert len(text) > 100_000
    assert re.search(r"https?://|xmlns", text, flags=re.IGNORECASE) is None
