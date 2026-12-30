"""Unit tests for scripts/verify-client-symbols.py using synthetic IL2CPP metadata."""
from __future__ import annotations

import importlib.util
import struct
import sys
from pathlib import Path

import pytest

SCRIPT_PATH = Path(__file__).resolve().parents[2] / "scripts" / "verify-client-symbols.py"


def _load_sentinel():
    spec = importlib.util.spec_from_file_location("verify_client_symbols", SCRIPT_PATH)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


sentinel = _load_sentinel()


def _build_synthetic_v29_metadata(
    classes: list[dict],
    *,
    version: int = 29,
    extended_92: bool = False,
) -> bytes:
    """Build a valid synthetic v29 global-metadata.dat in memory.

    Each item in ``classes`` is a dict:
      name, namespace, byval, parent, declaring, methods=[(name, argc), ...], nested=[td_idx, ...]
    """
    string_buf = bytearray()
    string_cache: dict[str, int] = {}

    def add_str(s: str) -> int:
        if s in string_cache:
            return string_cache[s]
        idx = len(string_buf)
        string_buf.extend(s.encode("utf-8"))
        string_buf.append(0)
        string_cache[s] = idx
        return idx

    add_str("")  # reserve offset 0 as empty string

    methods_buf = bytearray()
    nested_buf = bytearray()
    typedefs_buf = bytearray()
    method_idx = 0
    nested_idx = 0

    for td_i, cls in enumerate(classes):
        name_i = add_str(cls["name"])
        ns_i = add_str(cls.get("namespace", ""))
        methods = cls.get("methods", [])
        nested = cls.get("nested", [])

        m_start = method_idx if methods else -1
        for m_name, argc in methods:
            m_ni = add_str(m_name)
            methods_buf.extend(
                struct.pack("<IiiiiIHHHH", m_ni, td_i, 0, -1, -1, 0x06000001 + method_idx, 0x0086, 0, 0xFFFF, argc)
            )
            method_idx += 1

        n_start = nested_idx if nested else -1
        for nt_i in nested:
            nested_buf.extend(struct.pack("<i", nt_i))
            nested_idx += 1

        ints = [
            name_i,
            ns_i,
            cls.get("byval", 100 + td_i),
            cls.get("declaring", -1),
            cls.get("parent", -1),
            cls.get("element", cls.get("byval", 100 + td_i)),
            -1,  # genericContainerIndex
            0,  # flags
            -1,  # fieldStart
            m_start,
            -1,  # eventStart
            -1,  # propertyStart
            n_start,
            -1,  # interfacesStart
            -1,  # vtableStart
            -1,  # interfaceOffsetsStart
        ]
        typedefs_buf.extend(struct.pack("<16i", *ints))
        if extended_92:
            typedefs_buf.extend(struct.pack("<I", 0))  # Arknights v2.8.01 extra u32
        typedefs_buf.extend(
            struct.pack("<8H", len(methods), 0, 0, 0, len(nested), 0, 0, 0)
        )
        typedefs_buf.extend(struct.pack("<II", 0, 0x02000001 + td_i))

    header_size = 68 * 4 if extended_92 else 64 * 4
    cursor = header_size

    def place(blob: bytes) -> tuple[int, int]:
        nonlocal cursor
        off = cursor
        cursor += len(blob)
        return off, len(blob)

    s_off, s_sz = place(bytes(string_buf))
    m_off, m_sz = place(bytes(methods_buf))
    n_off, n_sz = place(bytes(nested_buf))
    t_off, t_sz = place(bytes(typedefs_buf))

    header = [0] * (header_size // 4)
    header[0] = sentinel.METADATA_SANITY
    header[1] = version
    header[6], header[7] = s_off, s_sz
    header[12], header[13] = m_off, m_sz
    header[32], header[33] = n_off, n_sz
    header[40], header[41] = t_off, t_sz

    return struct.pack(f"<{len(header)}I", *header) + bytes(string_buf) + bytes(methods_buf) + bytes(nested_buf) + bytes(typedefs_buf)


@pytest.mark.parametrize("extended_92", [False, True])
def test_parse_synthetic_v29_classes_nested_and_inheritance(extended_92: bool):
    raw = _build_synthetic_v29_metadata(
        [
            {
                "name": "Deck",
                "namespace": "Torappu.Battle",
                "byval": 10,
                "methods": [],
                "nested": [1, 2],
            },
            {
                "name": "Card",
                "namespace": "",
                "byval": 11,
                "declaring": 10,
                "methods": [("get_cost", 0), ("get_respawnRemainingTime", 0)],
            },
            {
                "name": "TokenCard",
                "namespace": "",
                "byval": 12,
                "declaring": 10,
                "methods": [("get_maxDeployCnt", 0)],
            },
            {
                "name": "Texture",
                "namespace": "UnityEngine",
                "byval": 20,
                "methods": [("get_width", 0), ("get_height", 0)],
            },
            {
                "name": "Texture2D",
                "namespace": "UnityEngine",
                "byval": 21,
                "parent": 20,
                "methods": [(".ctor", 2)],
            },
            {
                "name": "UnityWebRequest",
                "namespace": "UnityEngine.Networking",
                "byval": 30,
                "methods": [("set_url", 1), ("Get", 1)],
            },
        ],
        extended_92=extended_92,
    )

    meta = sentinel.parse_il2cpp_metadata(raw)
    assert meta.version == 29
    assert meta.typedef_layout == ("ext_92" if extended_92 else "std_88")
    assert meta.method_stride == 32
    assert len(meta.type_defs) == 6

    # Nested type resolution
    ok, cls_name, _ = meta.find_method("Torappu.Battle.Deck+Card", "get_cost", 0)
    assert ok and cls_name == "Card"
    ok, _, detail = meta.find_method("Torappu.Battle.Deck+Card", "get_cost", 1)
    assert not ok and "arity mismatch" in detail
    ok, _, _ = meta.find_method("Torappu.Battle.Deck+TokenCard", "get_maxDeployCnt", 0)
    assert ok

    # Parent inheritance walk
    ok, found_cls, detail = meta.find_method("UnityEngine.Texture2D", "get_width", 0)
    assert ok and found_cls == "UnityEngine.Texture" and "inherited from" in detail
    ok, _, _ = meta.find_method("UnityEngine.Texture2D", ".ctor", 2)
    assert ok

    # Missing class and missing method
    ok, _, detail = meta.find_method("Torappu.DoesNotExist", "Foo", 0)
    assert not ok and detail == "class not found"
    ok, _, detail = meta.find_method("UnityEngine.Networking.UnityWebRequest", "InternalSetUrl", 1)
    assert not ok and detail == "method not found"


def test_parse_rejects_bad_magic_and_version_and_truncation():
    with pytest.raises(ValueError, match="too small"):
        sentinel.parse_il2cpp_metadata(b"\x00" * 16)

    bad_magic = bytearray(42 * 4)
    struct.pack_into("<II", bad_magic, 0, 0xDEADBEEF, 29)
    with pytest.raises(ValueError, match="sanity"):
        sentinel.parse_il2cpp_metadata(bytes(bad_magic))

    bad_ver = bytearray(42 * 4)
    struct.pack_into("<II", bad_ver, 0, sentinel.METADATA_SANITY, 99)
    with pytest.raises(ValueError, match="version"):
        sentinel.parse_il2cpp_metadata(bytes(bad_ver))

    oob = bytearray(42 * 4)
    struct.pack_into("<II", oob, 0, sentinel.METADATA_SANITY, 29)
    struct.pack_into("<II", oob, 6 * 4, 42 * 4, 9999)
    with pytest.raises(ValueError, match="out of bounds"):
        sentinel.parse_il2cpp_metadata(bytes(oob))


def test_nested_declaring_fallback_without_nested_table():
    raw = _build_synthetic_v29_metadata(
        [
            {
                "name": "CertificateHandlerFactory",
                "namespace": "Torappu.Network.Certificate",
                "byval": 500,
                "methods": [("CheckDomainProtected", 1)],
                "nested": [],  # intentionally omit nestedTypes array entry
            },
            {
                "name": "BouncyCastleCertVerifyer",
                "namespace": "",
                "byval": 501,
                "declaring": 500,
                "methods": [("IsValid", 2)],
            },
        ]
    )
    meta = sentinel.parse_il2cpp_metadata(raw)
    ok, _, _ = meta.find_method(
        "Torappu.Network.Certificate.CertificateHandlerFactory+BouncyCastleCertVerifyer",
        "IsValid",
        2,
    )
    assert ok


def test_formatters_and_discover_game_dir(tmp_path: Path):
    fake_exe = tmp_path / "game" / "Arknights.exe"
    fake_exe.parent.mkdir()
    fake_exe.write_bytes(b"")
    (tmp_path / "ak_exe_filepath.txt").write_text(str(fake_exe), encoding="utf-8")
    assert sentinel.discover_game_dir(tmp_path) == fake_exe.parent

    report = sentinel.verify_game_dir(fake_exe.parent)
    assert report["ok"] is False
    assert report["summary"]["required_missed"] > 0
    txt = sentinel.format_text(report, quiet=True)
    assert "[FAIL]" in txt and "[MISS]" in txt
    md = sentinel.format_markdown(report)
    assert "# Arknights Client Symbol Sentinel Report" in md
    assert "| Group | Pass | Miss | Req Miss | Total |" in md


def test_verify_game_dir_full_il2cpp_synthetic(tmp_path: Path, monkeypatch):
    # Populate a synthetic global-metadata.dat matching every required IL2CPP_SPECS target
    # (using fallback set_url(1) for InternalSetUrl(1) to verify fallback awareness).
    class_map: dict[str, dict] = {}
    nested_children: dict[str, list[str]] = {}

    def ensure_cls(spec_cls: str) -> dict:
        if spec_cls in class_map:
            return class_map[spec_cls]
        if "+" in spec_cls:
            parent_spec, child_name = spec_cls.rsplit("+", 1)
            ensure_cls(parent_spec)
            nested_children.setdefault(parent_spec, []).append(spec_cls)
            entry = {"name": child_name, "namespace": "", "methods": [], "nested": []}
        elif "." in spec_cls:
            ns, nm = spec_cls.rsplit(".", 1)
            entry = {"name": nm, "namespace": ns, "methods": [], "nested": []}
        else:
            entry = {"name": spec_cls, "namespace": "", "methods": [], "nested": []}
        class_map[spec_cls] = entry
        return entry

    for specs in sentinel.IL2CPP_SPECS.values():
        for sp in specs:
            cls_entry = ensure_cls(sp["class"])
            if sp["method"] is None:
                continue
            if sp["method"] == "InternalSetUrl":
                cls_entry["methods"].append(("set_url", 1))
            else:
                pair = (sp["method"], sp["argc"] or 0)
                if pair not in cls_entry["methods"]:
                    cls_entry["methods"].append(pair)

    ordered_keys = list(class_map.keys())
    idx_of = {k: i for i, k in enumerate(ordered_keys)}
    classes = []
    for k in ordered_keys:
        entry = dict(class_map[k])
        entry["byval"] = 1000 + idx_of[k]
        if "+" in k:
            parent_spec = k.rsplit("+", 1)[0]
            entry["declaring"] = 1000 + idx_of[parent_spec]
        entry["nested"] = [idx_of[ch] for ch in nested_children.get(k, [])]
        classes.append(entry)

    meta_bytes = _build_synthetic_v29_metadata(classes, extended_92=False)
    meta_path = tmp_path / "Arknights_Data" / "il2cpp_data" / "Metadata" / "global-metadata.dat"
    meta_path.parent.mkdir(parents=True)
    meta_path.write_bytes(meta_bytes)

    # Stub native PE exports so the test stays 100% independent of game binaries
    all_native = {
        "Qt5Core.dll": {e["symbol"] for e in sentinel.NATIVE_EXPORTS if e["dll"] == "Qt5Core.dll"},
        "Qt5Network.dll": {e["symbol"] for e in sentinel.NATIVE_EXPORTS if e["dll"] == "Qt5Network.dll"},
        "libcurl.dll": {"curl_easy_setopt"},
    }
    # Use the alternate toUtf8 mangling to prove fallback support
    all_native["Qt5Core.dll"].discard("?toUtf8@QString@@QEGBA?AVQByteArray@@XZ")
    all_native["Qt5Core.dll"].add("?toUtf8@QString@@QEBA?AVQByteArray@@XZ")

    for dll_name in all_native:
        (tmp_path / dll_name).write_bytes(b"MZ")

    monkeypatch.setattr(sentinel, "parse_pe_exports", lambda p: all_native[p.name])
    monkeypatch.setattr(sentinel, "inspect_patch_dll", lambda p: {"path": str(p), "exists": False, "imports": [], "highlighted_imports": []})

    report = sentinel.verify_game_dir(tmp_path)
    assert report["ok"] is True, sentinel.format_text(report, quiet=True)
    assert report["summary"]["required_missed"] == 0
    assert report["groups"]["net_redirect"]["required_missed"] == 0
    assert report["groups"]["illust_fallback"]["required_missed"] == 0
    assert report["groups"]["battle_trainer"]["required_missed"] == 0
    assert report["groups"]["studio_s1"]["required_missed"] == 0
    assert report["groups"]["studio_s1"]["passed"] == len(sentinel.IL2CPP_SPECS["studio_s1"])
    assert len(sentinel.IL2CPP_SPECS["studio_s3"]) == 13
    assert report["groups"]["studio_s3"]["required_missed"] == 0
    assert report["groups"]["studio_s3"]["passed"] == len(sentinel.IL2CPP_SPECS["studio_s3"])
    assert len(sentinel.IL2CPP_SPECS["studio_s4_preview"]) == 2
    assert report["groups"]["studio_s4_preview"]["required_missed"] == 0
    assert report["groups"]["studio_s4_preview"]["passed"] == len(sentinel.IL2CPP_SPECS["studio_s4_preview"])
    assert len(sentinel.IL2CPP_SPECS["studio_s5"]) == 11
    assert report["groups"]["studio_s5"]["required_missed"] == 0
    assert report["groups"]["studio_s5"]["passed"] == len(sentinel.IL2CPP_SPECS["studio_s5"])


def test_studio_optional_vs_required_missing(tmp_path: Path, monkeypatch):
    # Include studio_s1, studio_s3, and studio_s5 required symbols; omit studio_s4_preview to confirm optional misses keep req_miss=0
    studio_classes = [
        {
            "name": "Attributes",
            "namespace": "Torappu.Battle",
            "byval": 2001,
            "methods": [
                ("GetRawValue", 1),
                ("GetValue", 1),
                ("OverwriteRawData", 3),
                ("AddModifierToSingleAttribute", 2),
                ("MarkAttributeDirty", 1),
            ],
        },
        {
            "name": "Modifier",
            "namespace": "Torappu.Battle",
            "byval": 2002,
            "methods": [
                ("get_source", 0),
                ("get_originalSource", 0),
                ("get_target", 0),
                ("get_finalDelta", 0),
                ("get_isCancelled", 0),
                ("get_isHeal", 0),
                ("get_isElementHeal", 0),
                ("get_damageType", 0),
            ],
        },
        {
            "name": "Character",
            "namespace": "Torappu.Battle",
            "byval": 2003,
            "methods": [
                ("get_characterId", 0),
                ("get_isPlayerCharacter", 0),
                ("get_isToken", 0),
                ("get_data", 0),
                ("get_createdTime", 0),
            ],
        },
        {
            "name": "Token",
            "namespace": "Torappu.Battle",
            "byval": 2022,
            "methods": [("get_isEnemySideToken", 0)],
        },
        {
            "name": "Unit",
            "namespace": "Torappu.Battle",
            "byval": 2023,
            "methods": [("FetchHost", 0)],
        },
        {
            "name": "BObject",
            "namespace": "Torappu.Battle",
            "byval": 2024,
            "methods": [("get_instanceUid", 0)],
        },
        {
            "name": "Entity",
            "namespace": "Torappu.Battle",
            "byval": 2004,
            "methods": [("get_id", 0), ("get_hp", 0), ("get_maxHp", 0), ("get_attributes", 0)],
        },
        {
            "name": "Enemy",
            "namespace": "Torappu.Battle",
            "byval": 2027,
            "methods": [("get_data", 0), ("get_isBoss", 0)],
        },
        {
            "name": "BattleController",
            "namespace": "Torappu.Battle",
            "byval": 2005,
            "methods": [
                ("OnUnitBorn", 1),
                ("OnCharacterFinished", 2),
                ("get_fixedPlayTime", 0),
                ("get_fixedFrameCnt", 0),
                ("get_isPausedOrNotPlaying", 0),
            ],
        },
        {"name": "BattleCharacterData", "namespace": "Torappu.Battle", "byval": 2025, "methods": []},
        {"name": "BattleEntityData", "namespace": "Torappu.Battle", "byval": 2026, "methods": []},
        {"name": "AttributeType", "namespace": "Torappu", "byval": 2006, "methods": []},
        {"name": "DamageType", "namespace": "Torappu.Battle", "byval": 2007, "methods": []},
        {
            "name": "RoguelikeChoiceScene",
            "namespace": "Torappu.UI.Roguelike",
            "byval": 2008,
            "methods": [
                ("get_sceneId", 0),
                ("get_dialogTitle", 0),
                ("get_dialogContent", 0),
                ("get_choiceCount", 0),
                ("GetChoice", 1),
            ],
        },
        {
            "name": "RoguelikeDefaultChoiceModel",
            "namespace": "Torappu.UI.Roguelike",
            "byval": 2009,
            "methods": [
                ("get_choiceData", 0),
                ("get_choiceTitle", 0),
                ("get_choiceContent", 0),
                ("get_choiceHint", 0),
            ],
        },
        {"name": "RoguelikeChoiceSceneData", "namespace": "Torappu", "byval": 2010, "methods": []},
        {"name": "RoguelikeChoiceData", "namespace": "Torappu", "byval": 2011, "methods": []},
        {"name": "RoguelikeTopicDetail", "namespace": "Torappu", "byval": 2012, "methods": []},
        {"name": "CharacterData", "namespace": "Torappu", "byval": 2013, "methods": []},
        {
            "name": "LevelUtils",
            "namespace": "Torappu.Battle",
            "byval": 2014,
            "methods": [
                ("LoadLevel", 1),
                ("ParseLevelData", 1),
                ("_LoadLevelTextAsset", 2),
                ("GetSceneName", 1),
            ],
        },
        {
            "name": "ResourceRouter",
            "namespace": "Torappu.Battle",
            "byval": 2015,
            "methods": [("GetLevelDataPath", 2)],
        },
        {
            "name": "TextAsset",
            "namespace": "UnityEngine",
            "byval": 2016,
            "methods": [(".ctor", 1)],
        },
        {
            "name": "JsonConvert",
            "namespace": "Newtonsoft.Json",
            "byval": 2017,
            "methods": [("DeserializeObject", 2)],
        },
        {"name": "LevelData", "namespace": "Torappu", "byval": 2018, "methods": []},
        {"name": "MapData", "namespace": "Torappu", "byval": 2019, "methods": []},
        {"name": "TileData", "namespace": "Torappu", "byval": 2020, "methods": []},
        {"name": "RouteData", "namespace": "Torappu", "byval": 2021, "methods": []},
    ]
    meta_bytes = _build_synthetic_v29_metadata(studio_classes, extended_92=True)
    meta_path = tmp_path / "Arknights_Data" / "il2cpp_data" / "Metadata" / "global-metadata.dat"
    meta_path.parent.mkdir(parents=True)
    meta_path.write_bytes(meta_bytes)

    monkeypatch.setattr(sentinel, "inspect_patch_dll", lambda p: {"path": str(p), "exists": False, "imports": [], "highlighted_imports": []})
    report = sentinel.verify_game_dir(tmp_path)

    assert report["groups"]["studio_s1"]["passed"] == len(sentinel.IL2CPP_SPECS["studio_s1"])
    assert report["groups"]["studio_s1"]["required_missed"] == 0
    assert report["groups"]["studio_s3"]["total"] == 13
    assert report["groups"]["studio_s3"]["passed"] == 13
    assert report["groups"]["studio_s3"]["required_missed"] == 0
    assert report["groups"]["studio_s5"]["total"] == 11
    assert report["groups"]["studio_s5"]["passed"] == 11
    assert report["groups"]["studio_s5"]["required_missed"] == 0
    assert report["groups"]["studio_s4_preview"]["total"] == 2
    assert report["groups"]["studio_s4_preview"]["missed"] == 2
    assert report["groups"]["studio_s4_preview"]["required_missed"] == 0
    # Other groups are intentionally absent here, so overall report fails only due to required misses outside studio_s4_preview
    assert report["ok"] is False
    expected_req_missed = sum(
        g["required_missed"] for name, g in report["groups"].items() if name != "studio_s4_preview"
    )
    assert report["summary"]["required_missed"] == expected_req_missed
    txt = sentinel.format_text(report, quiet=True)
    assert "[OPT-MISS] studio_s4_preview: Torappu.UI.Roguelike.RoguelikeChoiceView::Render(2)" in txt
    assert "[OPT-MISS] studio_s4_preview: Torappu.UI.Roguelike.RoguelikeChoiceItemView::Setup(4)" in txt


def test_method_stride_36_disambiguated_when_288_bytes_divisible_by_32():
    """T3-P2-14: 8 methods x 36 bytes = 288 bytes (also divisible by 32) must pick stride 36."""
    string_buf = bytearray(b"\x00")
    string_cache: dict[str, int] = {"": 0}

    def add_str(s: str) -> int:
        if s in string_cache:
            return string_cache[s]
        idx = len(string_buf)
        string_buf.extend(s.encode("utf-8") + b"\x00")
        string_cache[s] = idx
        return idx

    classes = [
        {
            "name": "Alpha",
            "namespace": "Torappu.Test",
            "byval": 100,
            "methods": [("M0", 0), ("M1", 1), ("M2", 2), ("M3", 0)],
        },
        {
            "name": "Beta",
            "namespace": "Torappu.Test",
            "byval": 101,
            "methods": [("N0", 1), ("N1", 2), ("N2", 3), ("N3", 0)],
        },
    ]
    methods_buf = bytearray()
    typedefs_buf = bytearray()
    method_idx = 0
    for td_i, cls in enumerate(classes):
        name_i = add_str(cls["name"])
        ns_i = add_str(cls["namespace"])
        m_start = method_idx
        for m_name, argc in cls["methods"]:
            m_ni = add_str(m_name)
            # Real IL2CPP 36-byte method layout: <IiiiiiIHHHH (customAttributeIndex before token)
            methods_buf.extend(
                struct.pack(
                    "<IiiiiiIHHHH",
                    m_ni,
                    td_i,
                    0,
                    -1,
                    -1,
                    -1,
                    0x06000001 + method_idx,
                    0x0086,
                    0,
                    0xFFFF,
                    argc,
                )
            )
            method_idx += 1
        ints = [
            name_i, ns_i, cls["byval"], -1, -1, cls["byval"],
            -1, 0, -1, m_start, -1, -1, -1, -1, -1, -1,
        ]
        typedefs_buf.extend(struct.pack("<16i", *ints))
        typedefs_buf.extend(struct.pack("<8H", len(cls["methods"]), 0, 0, 0, 0, 0, 0, 0))
        typedefs_buf.extend(struct.pack("<II", 0, 0x02000001 + td_i))

    assert len(methods_buf) == 8 * 36 == 288  # divisible by BOTH 32 and 36!
    header_size = 64 * 4
    cursor = header_size
    s_off, s_sz = cursor, len(string_buf)
    cursor += s_sz
    m_off, m_sz = cursor, len(methods_buf)
    cursor += m_sz
    t_off, t_sz = cursor, len(typedefs_buf)
    header = [0] * 64
    header[0] = sentinel.METADATA_SANITY
    header[1] = 29
    header[6], header[7] = s_off, s_sz
    header[12], header[13] = m_off, m_sz
    header[40], header[41] = t_off, t_sz
    raw = struct.pack("<64I", *header) + bytes(string_buf) + bytes(methods_buf) + bytes(typedefs_buf)

    meta = sentinel.parse_il2cpp_metadata(raw)
    assert meta.method_stride == 36
    assert meta.find_method("Torappu.Test.Alpha", "M2", 2)[0] is True
    assert meta.find_method("Torappu.Test.Beta", "N2", 3)[0] is True


def test_summary_hooks_counts_and_legacy_frida_detection(tmp_path: Path, monkeypatch):
    # discover_game_dir must ignore removed client/ak_exe_filepath.txt
    legacy_dir = tmp_path / "client"
    legacy_dir.mkdir()
    fake_game = tmp_path / "game"
    fake_game.mkdir()
    (fake_game / "Arknights.exe").write_bytes(b"")
    (legacy_dir / "ak_exe_filepath.txt").write_text(str(fake_game / "Arknights.exe"), encoding="utf-8")
    assert sentinel.discover_game_dir(tmp_path) is None

    # inspect_patch_dll separates ak_bootstrap.dll from legacy florida-17.9.1.dll
    fake_dll = fake_game / "hgdownloadsdk.dll"
    fake_dll.write_bytes(b"MZ")

    class _FakeImp:
        def __init__(self, name: str) -> None:
            self.name = name

    class _FakePe:
        imports = [_FakeImp("KERNEL32.dll"), _FakeImp("ak_bootstrap.dll"), _FakeImp("florida-17.9.1.dll")]

    class _FakePEModule:
        @staticmethod
        def parse(_path):
            return _FakePe()

    class _FakeLief:
        PE = _FakePEModule

    monkeypatch.setattr(sentinel, "lief", _FakeLief)
    dll_info = sentinel.inspect_patch_dll(fake_dll)
    assert dll_info["highlighted_imports"] == ["ak_bootstrap.dll"]
    assert dll_info["legacy_imports"] == ["florida-17.9.1.dll"]

    # hooks_passed / hooks_total reflect all items with "hook" in role (hook & helper+hook)
    report = sentinel.verify_game_dir(fake_game)
    expected_hooks_total = sum(
        1
        for specs in sentinel.IL2CPP_SPECS.values()
        for sp in specs
        if "hook" in sp["role"]
    )
    assert report["summary"]["hooks_total"] == expected_hooks_total
    assert report["summary"]["hooks_passed"] == 0
    assert report["summary"]["total"] == report["summary"]["passed"] + report["summary"]["missed"]
