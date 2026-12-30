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


def test_sanitize_variant_key_collision_resistant():
    k_plain = ext.sanitize_variant_key("char_002_amiya_1")
    k_plus = ext.sanitize_variant_key("char_002_amiya_1+")
    k_word_plus = ext.sanitize_variant_key("char_002_amiya_1_plus")
    assert k_plain == "char_002_amiya_1"
    assert k_plus != k_plain
    assert k_plus != k_word_plus
    assert k_plus.startswith("char_002_amiya_1_plus_")
    assert re.fullmatch(r"[A-Za-z0-9._-]+", k_plus)


def test_charart_cache_rejects_duplicate_filenames(tmp_path: Path):
    d = tmp_path / "char_002_amiya"
    d.mkdir(parents=True)
    (d / "char_002_amiya_1.png").write_bytes(b"png")
    dup_mf = {
        "schema_version": ext.SCHEMA_VERSION,
        "id": "char_002_amiya",
        "safe_id": "char_002_amiya",
        "default_variant": "char_002_amiya_1",
        "variants": [
            {"key": "char_002_amiya_1", "label": "精英一", "file": "char_002_amiya_1.png", "width": 10, "height": 10},
            {"key": "char_002_amiya_1_alt", "label": "精英一+", "file": "CHAR_002_AMIYA_1.PNG", "width": 10, "height": 10},
        ],
    }
    (d / "manifest.json").write_text(json.dumps(dup_mf), encoding="utf-8")
    assert ext._is_charart_cache_valid(d) is None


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


def test_decompress_lz4ak_rejects_truncated_and_unbounded():
    # T2-P1-1: truncated block (output shorter than declared uncompressed_size)
    with pytest.raises(ValueError, match="mismatch"):
        ext.decompress_lz4ak(b"\x01A", 4)
    # Valid exact-size literals-only block succeeds
    assert ext.decompress_lz4ak(b"\x01A", 1) == b"A"
    # Negative and oversized uncompressed_size rejected before allocation
    with pytest.raises(ValueError, match="invalid uncompressed_size"):
        ext.decompress_lz4ak(b"", -1)
    with pytest.raises(ValueError, match="invalid uncompressed_size"):
        ext.decompress_lz4ak(b"\x01A", ext.MAX_LZ4AK_UNCOMPRESSED_SIZE + 1)
    # Unterminated literal length extension
    with pytest.raises(ValueError, match="unterminated literal"):
        ext.decompress_lz4ak(b"\x0f\xff", 300)
    # Unterminated match length extension
    with pytest.raises(ValueError, match="unterminated match"):
        ext.decompress_lz4ak(b"\xf1A\x00\x01\xff", 300)
    # Truncated match sequence at end of block (non-zero match nibble, no offset bytes)
    with pytest.raises(ValueError, match="truncated match"):
        ext.decompress_lz4ak(b"\x11A", 1)


def test_parse_spine_validation_rejects_malformed_and_accepts_bundled():
    # T2-P2-3: binary with only hash + version must be rejected
    with pytest.raises(ValueError):
        ext.parse_spine38_skel_meta(b"\x02h\x043.8")
    # Truncated string length beyond buffer must raise
    with pytest.raises(ValueError):
        ext.parse_spine38_skel_meta(b"\x20abc")
    # Malformed JSON or missing mandatory fields must raise
    with pytest.raises(ValueError):
        ext.parse_spine_json_meta(b"{bad json")
    with pytest.raises(ValueError):
        ext.parse_spine_json_meta(b'{"skeleton": {"spine": "3.8.99"}, "bones": []}')
    # Valid minimal JSON skeleton succeeds
    ok_json = ext.parse_spine_json_meta(
        b'{"skeleton": {"spine": "3.8.99", "hash": "abc"}, "bones": [{"name": "root"}], "animations": {"Idle": {}}}'
    )
    assert ok_json["version"] == "3.8.99"
    assert ok_json["animations"] == ["Idle"]

    # Bundled real Spine 3.8 binary skeleton parses cleanly
    bundled_skel = (
        REPO_ROOT
        / "ak-launcher-ui"
        / "assets"
        / "bundled_cache"
        / "dynchars"
        / "char_1037_amiya3_sale__13"
        / "model.skel"
    )
    if bundled_skel.is_file():
        meta = ext.parse_spine38_skel_meta(bundled_skel.read_bytes())
        assert meta["version"].startswith("3.8")
        assert len(meta["animations"]) >= 1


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

    # T2-P1-2: mixed-generation atlas referencing a different texture than manifest invalidates cache
    (d / "model.atlas").write_text("page_0.othergen.png\n", encoding="utf-8")
    assert ext._is_dynchar_cache_valid(d) is None


def test_audio_extension_detection_and_voice_subtitle_priority(tmp_path: Path):
    # T2-P2-5: magic-byte format detection
    assert ext._detect_audio_extension("CN_042.bin", b"RIFF\x24\x00\x00\x00WAVEfmt ") == ".wav"
    assert ext._detect_audio_extension("CN_042.wav", b"OggS\x00\x02") == ".ogg"
    assert ext._detect_audio_extension("CN_042.wav", b"\x00\x00\x00\x18ftypM4A ") == ".m4a"
    assert ext._detect_audio_extension("CN_042.bin", b"ID3\x03\x00") == ".mp3"
    with pytest.raises(ValueError):
        ext._detect_audio_extension("CN_042.unknown", b"\x00\x01\x02\x03")

    # T2-P2-6: prioritize source_char and fall back per missing voice ID
    excel = tmp_path / "excel"
    excel.mkdir()
    (excel / "charword_table.json").write_text(
        json.dumps(
            {
                "charWords": {
                    "a1": {
                        "charId": "char_002_amiya",
                        "wordKey": "char_002_amiya",
                        "voiceId": "CN_042",
                        "voiceTitle": "问候",
                        "voiceText": "普通阿米娅问候",
                    },
                    "b1": {
                        "charId": "char_1037_amiya3",
                        "wordKey": "char_1037_amiya3",
                        "voiceId": "CN_042",
                        "voiceTitle": "问候",
                        "voiceText": "医疗阿米娅问候",
                    },
                    "b2": {
                        "charId": "char_1037_amiya3",
                        "wordKey": "char_1037_amiya3",
                        "voiceId": "CN_099",
                        "voiceTitle": "特殊",
                        "voiceText": "仅医疗阿米娅台词",
                    },
                }
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    subs = ext._load_charwords(excel, ["char_002_amiya", "char_1037_amiya3"])
    assert subs["CN_042"]["text"] == "普通阿米娅问候"
    assert subs["CN_099"]["text"] == "仅医疗阿米娅台词"


@requires_pil
def test_crop_sprite_image_and_homebg_broken_sprite_fallback(tmp_path: Path, monkeypatch):
    # T2-P2-7: broken sprite with no fallback texture returns None rather than raising AttributeError
    class _BrokenSprite:
        m_Name = "bg_test_left"

        @property
        def image(self):
            raise RuntimeError("corrupt sprite")

    assert ext._crop_sprite_image(_BrokenSprite(), None) is None

    # Full homebg fallback to clean landscape texture when split sprites fail to decode
    ab_root = tmp_path / "ab"
    wrapper = ab_root / "arts" / "ui" / "homebackground" / "wrapper"
    wrapper.mkdir(parents=True)
    (wrapper / "bg_test.ab").write_bytes(b"stub")

    class _FakeType:
        def __init__(self, name: str):
            self.name = name

    class _FakeTex:
        def __init__(self, name: str, w: int, h: int, color: tuple[int, int, int]):
            self.m_Name = name
            self.m_Width = w
            self.m_Height = h
            self._color = color

        @property
        def image(self):
            return Image.new("RGB", (self.m_Width, self.m_Height), self._color)

    class _FakeObj:
        def __init__(self, type_name: str, payload):
            self.type = _FakeType(type_name)
            self._payload = payload

        def read(self):
            return self._payload

    class _FakeRightSprite(_BrokenSprite):
        m_Name = "bg_test_right"

    class _FakeEnv:
        objects = [
            _FakeObj("Sprite", _BrokenSprite()),
            _FakeObj("Sprite", _FakeRightSprite()),
            _FakeObj("Texture2D", _FakeTex("bg_landscape_clean", 640, 360, (100, 140, 180))),
        ]

    class _FakeUnityPy:
        @staticmethod
        def load(_path: str):
            return _FakeEnv()

    monkeypatch.setattr(ext, "_load_unitypy", lambda: _FakeUnityPy)
    cache_dir = tmp_path / "cache"
    res = ext.cmd_extract_homebg(str(ab_root), cache_dir, "bg_test", force=True)
    assert res["ok"] is True
    assert res["manifest"]["width"] == 640
    assert res["manifest"]["height"] == 360
    assert res["manifest"]["file"].startswith("bg.")
    assert res["rel_file"] == f"homebgs/bg_test/{res['manifest']['file']}"


def test_voice_extract_isolates_per_clip_failure_and_preserves_format(tmp_path: Path, monkeypatch):
    # T2-P2-5 + T2-P1-2: one broken AudioClip doesn't abort bundle; .ogg format preserved with generation suffix
    ab_root = tmp_path / "ab"
    (ab_root / "arts").mkdir(parents=True)
    vdir = ab_root / "audio" / "sound_beta_2" / "voice_cn"
    vdir.mkdir(parents=True)
    (vdir / "char_002_amiya.ab").write_bytes(b"stub")

    class _FakeType:
        name = "AudioClip"

    class _BrokenClip:
        m_Name = "CN_042"
        m_Length = 1.5

        @property
        def samples(self):
            raise RuntimeError("fmod decode failure")

    class _OggClip:
        m_Name = "CN_001"
        m_Length = 2.25
        samples = {"CN_001.ogg": b"OggS\x00\x02\x00\x00\x00\x00\x00\x00"}

    class _FakeObj:
        type = _FakeType()

        def __init__(self, clip):
            self._clip = clip

        def read(self):
            return self._clip

    class _FakeEnv:
        objects = [_FakeObj(_BrokenClip()), _FakeObj(_OggClip())]

    class _FakeUnityPy:
        @staticmethod
        def load(_path: str):
            return _FakeEnv()

    monkeypatch.setattr(ext, "_load_unitypy", lambda: _FakeUnityPy)
    cache_dir = tmp_path / "cache"
    res = ext.cmd_extract_voice(str(ab_root), cache_dir, "char_002_amiya", lang="cn", force=True)
    assert res["ok"] is True
    clips = res["manifest"]["clips"]
    assert len(clips) == 1
    assert clips[0]["voice_id"] == "CN_001"
    assert clips[0]["file"].endswith(".ogg")
    assert clips[0]["mime"] == "audio/ogg"
    assert (cache_dir / "voices" / "char_002_amiya_cn" / clips[0]["file"]).is_file()


@requires_pil
def test_charart_extract_preserves_distinct_plus_variant(tmp_path: Path, monkeypatch):
    # T2-P2-1: char_002_amiya_1 and char_002_amiya_1+ extract to distinct non-colliding files
    ab_root = tmp_path / "ab"
    (ab_root / "chararts").mkdir(parents=True)
    (ab_root / "chararts" / "char_002_amiya.ab").write_bytes(b"stub")

    class _FakeType:
        def __init__(self, name: str):
            self.name = name

    class _FakeTex:
        def __init__(self, name: str, color: tuple[int, int, int]):
            self.m_Name = name
            self.m_Width = 1024
            self.m_Height = 1024
            self._color = color

        @property
        def image(self):
            return Image.new("RGB", (64, 64), self._color)

    class _FakeObj:
        def __init__(self, tex):
            self.type = _FakeType("Texture2D")
            self._tex = tex

        def read(self):
            return self._tex

    class _FakeEnv:
        objects = [
            _FakeObj(_FakeTex("char_002_amiya_1", (200, 10, 10))),
            _FakeObj(_FakeTex("char_002_amiya_1+", (10, 200, 10))),
        ]

    class _FakeUnityPy:
        @staticmethod
        def load(_path: str):
            return _FakeEnv()

    monkeypatch.setattr(ext, "_load_unitypy", lambda: _FakeUnityPy)
    cache_dir = tmp_path / "cache"
    res = ext.cmd_extract_charart(str(ab_root), cache_dir, "char_002_amiya", force=True)
    variants = res["manifest"]["variants"]
    assert len(variants) == 2
    assert len({v["key"].lower() for v in variants}) == 2
    assert len({v["file"].lower() for v in variants}) == 2
    out_dir = cache_dir / "chararts" / "char_002_amiya"
    assert ext._is_charart_cache_valid(out_dir) is not None

    # T2-P1-2: failed re-extraction leaves previous valid generation & manifest intact
    prev_manifest = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
    prev_files = [v["file"] for v in prev_manifest["variants"]]

    class _FailingTex:
        m_Name = "char_002_amiya_1"
        m_Width = 1024
        m_Height = 1024

        @property
        def image(self):
            raise RuntimeError("simulated interrupted decode")

    class _FailingEnv:
        objects = [_FakeObj(_FailingTex())]

    class _FailingUnityPy:
        @staticmethod
        def load(_path: str):
            return _FailingEnv()

    monkeypatch.setattr(ext, "_load_unitypy", lambda: _FailingUnityPy)
    with pytest.raises(RuntimeError, match="simulated interrupted decode"):
        ext.cmd_extract_charart(str(ab_root), cache_dir, "char_002_amiya", force=True)

    # Previous manifest and its generation files remain untouched and valid
    after_mf = ext._is_charart_cache_valid(out_dir)
    assert after_mf == prev_manifest
    for f in prev_files:
        assert (out_dir / f).is_file()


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


# ---------------------------------------------------------------------------
# 9. Official Client BGM Catalog (`list-bgms`) & Extraction (`extract-bgm`)
# ---------------------------------------------------------------------------

def test_list_bgms_empty_when_no_music_bundles_downloaded(tmp_path: Path, capsys):
    game_root = tmp_path / "Arknights"
    (game_root / "Arknights_Data" / "StreamingAssets" / "AB" / "Windows" / "arts").mkdir(parents=True)
    fake_exe = game_root / "Arknights.exe"
    fake_exe.write_bytes(b"MZ")

    rc = ext.main(["list-bgms", "--exe", str(fake_exe)])
    assert rc == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload == {"ok": True, "count": 0, "bgms": []}


def test_list_bgms_case_insensitive_dirs_categories_priority_and_cap(tmp_path: Path, capsys):
    game_root = tmp_path / "Arknights"
    # Intentionally use mixed-case Audio/Sound_Beta_2/Music + BGM directory
    win_root = game_root / "Arknights_Data" / "StreamingAssets" / "AB" / "Windows"
    music_dir = win_root / "Audio" / "Sound_Beta_2" / "Music"
    bgm_extra = win_root / "BGM"
    se_ignored = win_root / "Audio" / "custom_se"
    voice_ignored = win_root / "Audio" / "Sound_Beta_2" / "voice_cn"

    (music_dir / "beta1_180603").mkdir(parents=True)
    (music_dir / "rogue_2").mkdir(parents=True)
    (music_dir / "act13side").mkdir(parents=True)
    (music_dir / "obt").mkdir(parents=True)
    bgm_extra.mkdir(parents=True)
    se_ignored.mkdir(parents=True)
    voice_ignored.mkdir(parents=True)

    (music_dir / "obt" / "empty.b0b65a.ab").write_bytes(b"silent")
    (music_dir / "beta1_180603" / "m_sys_void.cfe057.ab").write_bytes(b"stub")
    (music_dir / "beta1_180603" / "sys_title.112233.ab").write_bytes(b"stub")
    (music_dir / "rogue_2" / "m_sys_rglk2theme1.75330d.ab").write_bytes(b"stub")
    (music_dir / "rogue_2" / "m_bat_rglk2boss1.70d991.ab").write_bytes(b"stub")
    (music_dir / "act13side" / "m_sys_kazimierz2.cdbe44.ab").write_bytes(b"stub")
    (music_dir / "act13side" / "m_bat_bldkgt.171d97.ab").write_bytes(b"stub")
    (bgm_extra / "bg_laterano_1.2cd6fe.ab").write_bytes(b"stub")
    # Non-music bundles under audio/ must not pollute list-bgms
    (se_ignored / "se_click.ab").write_bytes(b"stub")
    (voice_ignored / "char_002_amiya.ab").write_bytes(b"stub")

    fake_exe = game_root / "Arknights.exe"
    fake_exe.write_bytes(b"MZ")

    rc = ext.main(["list-bgms", "--exe", str(fake_exe), "--excel-dir", str(tmp_path / "no_excel")])
    assert rc == 0
    res = json.loads(capsys.readouterr().out)
    assert res["ok"] is True
    assert res["count"] == 7
    by_id = {b["id"]: b for b in res["bgms"]}
    assert "empty" not in by_id
    assert "se_click" not in by_id
    assert "char_002_amiya" not in by_id

    assert by_id["sys_title"]["category"] == "lobby"
    assert by_id["m_sys_void"]["category"] == "lobby"
    assert by_id["bg_laterano_1"]["category"] == "lobby"
    assert by_id["m_sys_rglk2theme1"]["category"] == "roguelike"
    assert by_id["m_bat_rglk2boss1"]["category"] == "roguelike"
    assert by_id["m_sys_kazimierz2"]["category"] == "event"
    assert by_id["m_bat_bldkgt"]["category"] == "battle"

    # Iconic lobby/title tracks sort ahead of battle tracks
    ordered_ids = [b["id"] for b in res["bgms"]]
    assert set(ordered_ids[:3]) == {"bg_laterano_1", "m_sys_void", "sys_title"}
    assert by_id["m_sys_void"]["bundle_rel"].endswith("m_sys_void.cfe057.ab")

    # Verify cap enforcement when >200 bundles exist
    bulk_dir = music_dir / "bulk"
    bulk_dir.mkdir()
    for idx in range(210):
        (bulk_dir / f"m_bat_stage_{idx:03d}.ab").write_bytes(b"stub")
    capped_res = ext.cmd_list_bgms(str(game_root), excel_dir=tmp_path / "no_excel")
    assert capped_res["ok"] is True
    assert capped_res["count"] == 200
    assert len(capped_res["bgms"]) == 200


def test_extract_bgm_prefers_loop_detects_magic_caches_and_guards_paths(
    tmp_path: Path, monkeypatch, capsys
):
    game_root = tmp_path / "Arknights"
    music_dir = (
        game_root
        / "Arknights_Data"
        / "StreamingAssets"
        / "AB"
        / "Windows"
        / "audio"
        / "sound_beta_2"
        / "music"
        / "beta1_180603"
    )
    music_dir.mkdir(parents=True)
    (music_dir / "m_sys_void.cfe057.ab").write_bytes(b"stub")
    fake_exe = game_root / "Arknights.exe"
    fake_exe.write_bytes(b"MZ")

    class _FakeType:
        name = "AudioClip"

    class _IntroClip:
        m_Name = "m_sys_void_intro"
        m_Length = 34.0
        samples = {"m_sys_void_intro.wav": b"RIFF\x24\x00\x00\x00WAVEfmt "}

    class _LoopOggClip:
        m_Name = "m_sys_void_loop"
        m_Length = 128.0
        # Sample name says .wav, but magic bytes are OggS -> must detect .ogg and audio/ogg!
        samples = {"m_sys_void_loop.wav": b"OggS\x00\x02\x00\x00\x00\x00\x00\x00vorbis"}

    class _FakeObj:
        type = _FakeType()

        def __init__(self, clip):
            self._clip = clip

        def read(self):
            return self._clip

    load_calls: list[str] = []

    class _FakeEnv:
        objects = [_FakeObj(_IntroClip()), _FakeObj(_LoopOggClip())]

    class _FakeUnityPy:
        @staticmethod
        def load(path: str):
            load_calls.append(path)
            return _FakeEnv()

    monkeypatch.setattr(ext, "_load_unitypy", lambda: _FakeUnityPy)

    cache_dir = tmp_path / "cache"
    rc = ext.main(
        [
            "extract-bgm",
            "--exe",
            str(fake_exe),
            "--id",
            "m_sys_void",
            "--cache-dir",
            str(cache_dir),
            "--excel-dir",
            str(tmp_path / "no_excel"),
        ]
    )
    assert rc == 0
    out = json.loads(capsys.readouterr().out)
    assert out["ok"] is True
    assert out["id"] == "m_sys_void"
    assert out["safe_id"] == "m_sys_void"
    assert out["name"] == "Rhodes Island · Lobby (Void)"
    assert out["audio_file"].startswith("track.") and out["audio_file"].endswith(".ogg")
    assert out["mime"] == "audio/ogg"
    assert out["url_path"] == f"/cache/bgms/m_sys_void/{out['audio_file']}"
    assert len(load_calls) == 1

    bgm_cache_dir = cache_dir / "bgms" / "m_sys_void"
    track_path = bgm_cache_dir / out["audio_file"]
    mf_path = bgm_cache_dir / "manifest.json"
    assert track_path.is_file()
    assert track_path.read_bytes().startswith(b"OggS")

    mf = json.loads(mf_path.read_text(encoding="utf-8"))
    assert mf == {
        "schema": 1,
        "kind": "bgm",
        "id": "m_sys_void",
        "safe_id": "m_sys_void",
        "name": "Rhodes Island · Lobby (Void)",
        "audio_file": out["audio_file"],
        "mime": "audio/ogg",
    }

    # Cache-hit fast path does NOT reload UnityPy
    hit = ext.cmd_extract_bgm(str(fake_exe), cache_dir, "m_sys_void", force=False)
    assert hit["ok"] is True
    assert hit["cached"] is True
    assert hit["audio_file"] == out["audio_file"]
    assert hit["url_path"] == out["url_path"]
    assert len(load_calls) == 1

    # Traversal ID rejected cleanly
    rc_bad = ext.main(
        [
            "extract-bgm",
            "--game-dir",
            str(game_root),
            "--id",
            "../outside",
            "--cache-dir",
            str(cache_dir),
        ]
    )
    assert rc_bad == 1
    err_out = json.loads(capsys.readouterr().out)
    assert err_out["ok"] is False
    assert "invalid asset id" in err_out["error"]

    # Corrupting manifest invalidates cache
    mf["schema"] = 999
    mf_path.write_text(json.dumps(mf), encoding="utf-8")
    assert ext._is_bgm_cache_valid(bgm_cache_dir) is None
