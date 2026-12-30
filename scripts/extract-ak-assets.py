#!/usr/bin/env python3
"""Zero-Config Local Arknights Asset Extractor for ArknightsCS Launcher.

Extracts official local Arknights PC client assets on demand into a local cache:
  - Dynamic Spine 3.8 characters (arts/dynchars/char_*.ab)
  - Static HD character portraits (chararts/char_*.ab)
  - Official home lobby backgrounds (arts/ui/homebackground/wrapper/bg_*.ab)
  - Official operator voice clips (audio/sound_beta_2/voice_cn/ & voice/)
  - Official client BGM tracks (audio/sound_beta_2/music/)

Always prints a single UTF-8 JSON object to stdout.
"""

from __future__ import annotations

import argparse
import contextlib
import hashlib
import json
import os
import re
import struct
import sys
import time
import traceback
import uuid
from pathlib import Path
from typing import TYPE_CHECKING, Any, ByteString, Iterator

if os.name == "nt":
    import msvcrt
else:
    import fcntl

if TYPE_CHECKING:
    from PIL import Image as PILImage

SCHEMA_VERSION = 1
MAX_LZ4AK_UNCOMPRESSED_SIZE = 128 * 1024 * 1024  # 128 MiB safety cap
ALLOWED_AUDIO_EXTENSIONS = frozenset({".wav", ".ogg", ".mp3", ".m4a", ".flac"})
AUDIO_MIME_BY_EXT = {
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".flac": "audio/flac",
}

DEFAULT_DYNCHAR_PREFS = [
    "char_1037_amiya3_sale#13",
    "char_1001_amiya2_sale#16",
    "char_1012_skadi2_2",
]

DEFAULT_HOMEBG_PREFS = [
    "bg_laterano_1",
    "bg_lonetrail_1",
    "bg_elitelounge_1",
    "bg_anniversary_1",
    "bg_rhodes_day",
]

PROFESSION_PATCH_TAG = {
    "MEDIC": "医疗",
    "WARRIOR": "近卫",
    "CASTER": "术师",
    "SNIPER": "狙击",
    "TANK": "重装",
    "SUPPORT": "辅助",
    "SPECIAL": "特种",
    "PIONEER": "先锋",
}

CURATED_VOICE_ORDER: list[tuple[str, str]] = [
    ("CN_042", "greeting"),
    ("CN_001", "greeting"),
    ("CN_034", "touch"),
    ("CN_036", "touch"),
    ("CN_002", "talk"),
    ("CN_003", "talk"),
    ("CN_004", "talk"),
    ("CN_007", "talk"),
    ("CN_008", "talk"),
    ("CN_010", "idle"),
    ("CN_011", "greeting"),
    ("CN_037", "title"),
]

_UNITYPY_PATCHED = False


# ---------------------------------------------------------------------------
# Arknights Custom LZ4AK Decompressor (UnityFS CompressionFlags.LZHAM = 4)
# ---------------------------------------------------------------------------

def decompress_lz4ak(data: ByteString, uncompressed_size: int) -> bytes:
    """Decompress an Arknights v2.5+ LZ4AK block (swapped token nibbles + BE offset)."""
    if (
        isinstance(uncompressed_size, bool)
        or not isinstance(uncompressed_size, int)
        or uncompressed_size < 0
        or uncompressed_size > MAX_LZ4AK_UNCOMPRESSED_SIZE
    ):
        raise ValueError(
            f"LZ4AK invalid uncompressed_size: {uncompressed_size!r} (max {MAX_LZ4AK_UNCOMPRESSED_SIZE})"
        )

    mv = memoryview(data)
    ip = 0
    end = len(mv)
    if uncompressed_size == 0:
        if end == 0 or (end == 1 and mv[0] == 0):
            return b""
        raise ValueError("LZ4AK non-empty block for zero uncompressed_size")

    out = bytearray(uncompressed_size)
    op = 0

    while ip < end:
        token = mv[ip]
        ip += 1
        lit_len = token & 0x0F
        match_len = (token >> 4) & 0x0F

        if lit_len == 15:
            while True:
                if ip >= end:
                    raise ValueError("LZ4AK unterminated literal length extension")
                b = mv[ip]
                ip += 1
                lit_len += b
                if op + lit_len > uncompressed_size:
                    raise ValueError(
                        f"LZ4AK literal length overflow: op={op}+{lit_len}>{uncompressed_size}"
                    )
                if b != 255:
                    break

        if lit_len:
            if ip + lit_len > end or op + lit_len > uncompressed_size:
                raise ValueError(
                    f"LZ4AK literal out of bounds: ip={ip}+{lit_len}/{end}, op={op}+{lit_len}/{uncompressed_size}"
                )
            out[op : op + lit_len] = mv[ip : ip + lit_len]
            op += lit_len
            ip += lit_len

        if ip >= end:
            if match_len != 0:
                raise ValueError("LZ4AK truncated match sequence at end of block")
            break

        if ip + 2 > end:
            raise ValueError("LZ4AK truncated match offset")
        offset = (mv[ip] << 8) | mv[ip + 1]
        ip += 2
        if offset == 0 or offset > op:
            raise ValueError(f"LZ4AK invalid match offset {offset} at op={op}")

        if match_len == 15:
            while True:
                if ip >= end:
                    raise ValueError("LZ4AK unterminated match length extension")
                b = mv[ip]
                ip += 1
                match_len += b
                if op + match_len + 4 > uncompressed_size:
                    raise ValueError(
                        f"LZ4AK match length overflow: op={op}+{match_len + 4}>{uncompressed_size}"
                    )
                if b != 255:
                    break
        match_len += 4

        if op + match_len > uncompressed_size:
            raise ValueError(
                f"LZ4AK match out of bounds: op={op}+{match_len}>{uncompressed_size}"
            )

        src = op - offset
        if offset >= match_len:
            out[op : op + match_len] = out[src : src + match_len]
            op += match_len
        else:
            rem = match_len
            while rem > 0:
                chunk = min(offset, rem)
                out[op : op + chunk] = out[src : src + chunk]
                op += chunk
                src += chunk
                rem -= chunk

    if op != uncompressed_size:
        raise ValueError(
            f"LZ4AK decoded size mismatch: got {op}, expected {uncompressed_size}"
        )

    return bytes(out)


def _load_unitypy():
    """Import UnityPy lazily and register Arknights LZ4AK block decompression."""
    global _UNITYPY_PATCHED
    import UnityPy  # type: ignore

    if not _UNITYPY_PATCHED:
        from UnityPy.enums.BundleFile import CompressionFlags  # type: ignore
        from UnityPy.helpers import CompressionHelper  # type: ignore

        CompressionHelper.DECOMPRESSION_MAP[CompressionFlags.LZHAM] = decompress_lz4ak
        _UNITYPY_PATCHED = True
    return UnityPy


# ---------------------------------------------------------------------------
# Safe IDs, Paths & Atomic I/O
# ---------------------------------------------------------------------------

def sanitize_id(raw_id: str) -> str:
    """Validate an asset ID against traversal and map it to a URL/FS-safe slug.

    Replaces `#` with `__` and any char outside `[A-Za-z0-9._-]` with `_` so
    filenames and `/cache/...` URLs never contain URL fragment characters.
    """
    if not isinstance(raw_id, str):
        raise ValueError("asset id must be a string")
    cleaned = raw_id.strip()
    if not cleaned or len(cleaned) > 128:
        raise ValueError("asset id is empty or too long")
    if (
        "\x00" in cleaned
        or "/" in cleaned
        or "\\" in cleaned
        or ".." in cleaned
        or cleaned.startswith(".")
    ):
        raise ValueError(f"invalid asset id: {raw_id!r}")
    slug = cleaned.replace("#", "__")
    slug = re.sub(r"[^A-Za-z0-9._-]+", "_", slug).strip("._")
    if not slug or ".." in slug:
        raise ValueError(f"invalid asset id after sanitization: {raw_id!r}")
    return slug


def sanitize_variant_key(raw_name: str) -> str:
    """Map an illustration/clip name to a collision-resistant URL/FS-safe key."""
    if not isinstance(raw_name, str):
        raise ValueError("variant name must be a string")
    cleaned = raw_name.strip()
    if not cleaned or len(cleaned) > 128:
        raise ValueError("variant name is empty or too long")
    if (
        "\x00" in cleaned
        or "/" in cleaned
        or "\\" in cleaned
        or ".." in cleaned
        or cleaned.startswith(".")
    ):
        raise ValueError(f"invalid variant name: {raw_name!r}")
    mapped = cleaned.replace("#", "__").replace("+", "_plus")
    base = re.sub(r"[^A-Za-z0-9._-]+", "_", mapped).strip("._")
    if not base or ".." in base:
        raise ValueError(f"invalid variant name after sanitization: {raw_name!r}")
    if base != cleaned:
        digest = hashlib.sha256(cleaned.encode("utf-8")).hexdigest()[:8]
        return f"{base}_{digest}"
    return base


def ensure_within(base: Path, target: Path) -> Path:
    base_res = base.resolve()
    target_res = target.resolve()
    if base_res != target_res and base_res not in target_res.parents:
        raise ValueError(f"path escapes cache root: {target}")
    return target_res


def _new_generation_token() -> str:
    return uuid.uuid4().hex[:10]


@contextlib.contextmanager
def _asset_cache_lock(cache_dir: Path, lock_key: str, timeout_sec: float = 60.0) -> Iterator[None]:
    """Acquire an exclusive cross-process lock for a canonical cache key."""
    locks_dir = ensure_within(cache_dir, cache_dir / ".locks")
    locks_dir.mkdir(parents=True, exist_ok=True)
    lock_digest = hashlib.sha256(lock_key.encode("utf-8")).hexdigest()[:16]
    lock_slug = re.sub(r"[^A-Za-z0-9._-]+", "_", lock_key).strip("._")[:48] or "asset"
    lock_path = ensure_within(locks_dir, locks_dir / f"{lock_slug}_{lock_digest}.lock")

    fd = os.open(str(lock_path), os.O_CREAT | os.O_RDWR)
    locked = False
    try:
        if os.name == "nt":
            os.lseek(fd, 0, os.SEEK_SET)
            if os.fstat(fd).st_size == 0:
                os.write(fd, b"1")
            deadline = time.monotonic() + timeout_sec
            while True:
                try:
                    os.lseek(fd, 0, os.SEEK_SET)
                    msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
                    locked = True
                    break
                except OSError:
                    if time.monotonic() >= deadline:
                        raise TimeoutError(f"Timed out waiting for asset cache lock: {lock_key}")
                    time.sleep(0.05)
        else:
            deadline = time.monotonic() + timeout_sec
            while True:
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    locked = True
                    break
                except OSError:
                    if time.monotonic() >= deadline:
                        raise TimeoutError(f"Timed out waiting for asset cache lock: {lock_key}")
                    time.sleep(0.05)
        yield
    finally:
        if locked:
            try:
                if os.name == "nt":
                    os.lseek(fd, 0, os.SEEK_SET)
                    msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
                else:
                    fcntl.flock(fd, fcntl.LOCK_UN)
            except OSError:
                pass
        try:
            os.close(fd)
        except OSError:
            pass


def _cleanup_stale_files(out_dir: Path, keep_names: set[str]) -> None:
    """Best-effort removal of superseded generation files and leftover temp files."""
    if not out_dir.is_dir():
        return
    keep_lower = {name.lower() for name in keep_names}
    keep_lower.add("manifest.json")
    for entry in out_dir.iterdir():
        if not entry.is_file():
            continue
        if entry.name.lower() in keep_lower:
            continue
        try:
            entry.unlink()
        except OSError:
            pass


def _cleanup_written_paths(paths: list[Path]) -> None:
    """Best-effort rollback of generation-scoped files if extraction fails before manifest publish."""
    for p in paths:
        try:
            if p.exists():
                p.unlink()
        except OSError:
            pass


def atomic_write_bytes(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp.{os.getpid()}.{uuid.uuid4().hex[:8]}")
    try:
        tmp.write_bytes(data)
        os.replace(tmp, path)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


def atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    raw = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
    atomic_write_bytes(path, raw)


def resolve_ab_roots(game_dir_arg: str) -> tuple[Path | None, Path | None, Path | None]:
    """Resolve (game_root, streaming_ab_root, persistent_ab_root) from exe/dir/AB path."""
    if not game_dir_arg:
        return None, None, None
    p = Path(game_dir_arg)
    if p.is_file():
        p = p.parent

    if not p.exists():
        return p, None, None

    # Direct AB root (e.g. .../AB/Windows or a mock AB root with arts/chararts/audio)
    has_ab_subdirs = any(
        d.is_dir() and d.name.lower() in ("arts", "chararts", "audio", "music", "bgm")
        for d in p.iterdir()
    )
    if has_ab_subdirs:
        streaming = p
        # Try to derive game_root & persistent root if standard layout
        game_root = p
        persistent: Path | None = None
        parts_lower = [x.lower() for x in p.parts]
        if "arknights_data" in parts_lower:
            idx = parts_lower.index("arknights_data")
            ak_data = Path(*p.parts[: idx + 1])
            game_root = ak_data.parent
            cand_pd = ak_data / "PersistentData" / "Bundles"
            if cand_pd.is_dir():
                persistent = cand_pd
        return game_root, streaming, persistent

    # Check Arknights_Data or game_root
    ak_data = p if p.name.lower() == "arknights_data" else (p / "Arknights_Data")
    if ak_data.is_dir():
        game_root = ak_data.parent
        streaming = ak_data / "StreamingAssets" / "AB" / "Windows"
        persistent = ak_data / "PersistentData" / "Bundles"
        return (
            game_root,
            streaming if streaming.is_dir() else None,
            persistent if persistent.is_dir() else None,
        )

    return p, None, None


def default_excel_dir() -> Path:
    return Path(__file__).resolve().parent.parent / "ak-server" / "res" / "excel"


# ---------------------------------------------------------------------------
# Image Helpers: Split RGB + [alpha] Compositing, PMA Check, Luma Glass Tone
# ---------------------------------------------------------------------------

def _load_pil_image():
    """Import Pillow lazily so offline CI and cache/catalog operations need no PIL."""
    from PIL import Image

    return Image


def merge_rgb_alpha(
    rgb_img: PILImage.Image, alpha_img: PILImage.Image | None
) -> PILImage.Image:
    """Composite an RGB/RGBA image with an optional Arknights `[alpha]` mask image.

    Arknights split-alpha masks store opacity in the RGB luminance channels (often
    at half resolution compared to the RGB texture).
    """
    Image = _load_pil_image()
    rgba = rgb_img.convert("RGBA")
    if alpha_img is None:
        return rgba

    mask_src = alpha_img
    resized_mask: PILImage.Image | None = None
    alpha_band: PILImage.Image | None = None
    rgb_mask: PILImage.Image | None = None
    try:
        if mask_src.size != rgba.size:
            resized_mask = mask_src.resize(rgba.size, Image.Resampling.BILINEAR)
            mask_src = resized_mask

        if mask_src.mode in ("L", "1"):
            alpha_band = mask_src.convert("L")
        else:
            # Arknights [alpha] DXT1/BC7 textures carry the grayscale mask in RGB channels.
            rgb_mask = mask_src.convert("RGB")
            alpha_band = rgb_mask.convert("L")

        rgba.putalpha(alpha_band)
        return rgba
    finally:
        if alpha_band is not None:
            alpha_band.close()
        if rgb_mask is not None:
            rgb_mask.close()
        if resized_mask is not None:
            resized_mask.close()


def detect_pma(img: PILImage.Image) -> bool:
    """Heuristically detect whether an RGBA Spine atlas texture uses premultiplied alpha."""
    needs_close = img.mode != "RGBA"
    rgba = img.convert("RGBA") if needs_close else img
    try:
        width, height = rgba.size
        total_px = width * height
        if total_px == 0:
            return False
        pixels = rgba.load()
        if pixels is None:
            return False
        stride = max(1, total_px // 4096)
        semi = 0
        exceed = 0
        for idx in range(0, total_px, stride):
            x = idx % width
            y = idx // width
            r, g, b, a = pixels[x, y]
            if 8 < a < 220:
                semi += 1
                if max(r, g, b) > a + 10:
                    exceed += 1
        if semi < 24:
            return False
        # Straight alpha routinely has RGB > alpha on anti-aliased bright edges.
        return exceed <= semi * 0.05
    finally:
        if needs_close:
            rgba.close()


def compute_avg_luma(img: PILImage.Image) -> float:
    """Compute average Rec.709 perceived luminance (0.0 .. 255.0)."""
    Image = _load_pil_image()
    small = img.convert("RGB")
    if small.width > 320 or small.height > 320:
        small = small.copy()
        small.thumbnail((320, 320), Image.Resampling.BILINEAR)
    raw = small.tobytes()
    n = len(raw) // 3
    if n == 0:
        return 0.0
    total = 0.0
    for i in range(0, len(raw), 3):
        total += 0.2126 * raw[i] + 0.7152 * raw[i + 1] + 0.0722 * raw[i + 2]
    return round(total / n, 2)


def classify_glass_tone(avg_luma: float, threshold: float = 125.0) -> str:
    """Map background perceived luminance to adaptive Terra Glass tone."""
    return "light" if avg_luma >= threshold else "dark"


# ---------------------------------------------------------------------------
# Pure-Python Spine 3.8 Binary (.skel) Metadata & Animation Name Reader
# ---------------------------------------------------------------------------

class _UnsupportedSpineTimelineError(Exception):
    """Raised when an optional animation timeline uses an unsupported type ID."""


class _Spine38Reader:
    def __init__(self, data: bytes):
        self.data = data
        self.pos = 0
        self.end = len(data)
        self.strings: list[str | None] = []

    def _ensure_available(self, n: int) -> None:
        if n < 0 or self.pos + n > self.end:
            raise ValueError(
                f"Spine binary truncated: need {n} bytes at offset {self.pos}/{self.end}"
            )

    def read_byte(self) -> int:
        self._ensure_available(1)
        b = self.data[self.pos]
        self.pos += 1
        return b

    def read_bool(self) -> bool:
        return self.read_byte() != 0

    def read_int32(self) -> int:
        self._ensure_available(4)
        v = struct.unpack_from(">i", self.data, self.pos)[0]
        self.pos += 4
        return v

    def read_float(self) -> float:
        self._ensure_available(4)
        v = struct.unpack_from(">f", self.data, self.pos)[0]
        self.pos += 4
        return v

    def read_short(self) -> int:
        self._ensure_available(2)
        v = struct.unpack_from(">H", self.data, self.pos)[0]
        self.pos += 2
        return v

    def read_varint(self, optimize_positive: bool = True) -> int:
        b = self.read_byte()
        res = b & 0x7F
        if b & 0x80:
            b = self.read_byte()
            res |= (b & 0x7F) << 7
            if b & 0x80:
                b = self.read_byte()
                res |= (b & 0x7F) << 14
                if b & 0x80:
                    b = self.read_byte()
                    res |= (b & 0x7F) << 21
                    if b & 0x80:
                        b = self.read_byte()
                        if b & 0x80:
                            raise ValueError("Spine binary varint overflow")
                        res |= (b & 0x7F) << 28
        if not optimize_positive:
            res = (res >> 1) ^ -(res & 1)
        return res

    def read_string(self) -> str | None:
        n = self.read_varint(True)
        if n == 0:
            return None
        if n == 1:
            return ""
        n -= 1
        self._ensure_available(n)
        raw = self.data[self.pos : self.pos + n]
        self.pos += n
        try:
            return raw.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ValueError(f"Spine binary invalid UTF-8 string: {exc}") from exc

    def read_string_ref(self) -> str | None:
        idx = self.read_varint(True)
        if idx == 0:
            return None
        if idx > len(self.strings):
            raise ValueError(
                f"Spine binary string ref out of bounds: {idx}/{len(self.strings)}"
            )
        return self.strings[idx - 1]

    def skip_bytes(self, n: int) -> None:
        self._ensure_available(n)
        self.pos += n

    def skip_float_array(self, n: int) -> None:
        if n < 0:
            raise ValueError(f"Spine binary negative float array length: {n}")
        self.skip_bytes(n * 4)

    def skip_short_array(self) -> None:
        n = self.read_varint(True)
        self.skip_bytes(n * 2)

    def skip_vertices(self, vertex_count: int) -> None:
        if vertex_count < 0:
            raise ValueError(f"Spine binary negative vertex count: {vertex_count}")
        if not self.read_bool():
            self.skip_float_array(vertex_count << 1)
            return
        for _ in range(vertex_count):
            bone_count = self.read_varint(True)
            for _ in range(bone_count):
                self.read_varint(True)
                self.skip_bytes(12)  # 3 floats

    def skip_curve(self) -> None:
        ctype = self.read_byte()
        if ctype in (0, 1):  # CURVE_LINEAR, CURVE_STEPPED
            return
        if ctype == 2:  # CURVE_BEZIER
            self.skip_bytes(16)  # 4 floats
            return
        raise ValueError(f"Spine binary invalid curve type: {ctype}")


def parse_spine_json_meta(data: bytes) -> dict[str, Any]:
    """Validate a Spine JSON skeleton and extract version and animation names."""
    if not data:
        raise ValueError("Spine JSON skeleton is empty")
    try:
        parsed = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError(f"Malformed Spine JSON skeleton: {exc}") from exc
    if not isinstance(parsed, dict):
        raise ValueError("Spine JSON root must be an object")

    skeleton = parsed.get("skeleton")
    if not isinstance(skeleton, dict):
        raise ValueError("Spine JSON missing mandatory 'skeleton' object")

    version = str(skeleton.get("spine") or "").strip()
    if version and not re.match(r"^\d+\.\d+", version):
        raise ValueError(f"Invalid Spine JSON version: {version!r}")

    bones = parsed.get("bones")
    if not isinstance(bones, list) or len(bones) == 0:
        raise ValueError("Spine JSON missing mandatory non-empty 'bones' array")

    slots = parsed.get("slots")
    if slots is not None and not isinstance(slots, list):
        raise ValueError("Spine JSON 'slots' must be an array")

    anims_obj = parsed.get("animations")
    if anims_obj is None:
        animations: list[str] = []
    elif isinstance(anims_obj, dict):
        animations = [str(k) for k in anims_obj.keys()]
    else:
        raise ValueError("Spine JSON 'animations' must be an object")

    return {
        "hash": str(skeleton.get("hash") or ""),
        "version": version or "3.8",
        "animations": animations,
    }


def parse_spine38_skel_meta(data: bytes) -> dict[str, Any]:
    """Validate and parse Spine 3.8 binary `.skel` header and animation names."""
    if not data:
        raise ValueError("Spine binary skeleton is empty")
    r = _Spine38Reader(data)
    skel_hash = r.read_string()
    version = r.read_string()
    if not version or not re.match(r"^\d+\.\d+", version.strip()):
        raise ValueError(f"Invalid Spine binary version header: {version!r}")

    meta: dict[str, Any] = {
        "hash": skel_hash or "",
        "version": version.strip(),
        "animations": [],
    }

    # Mandatory header + structural tables (never swallow structural errors)
    r.skip_bytes(16)  # x, y, width, height
    nonessential = r.read_bool()
    if nonessential:
        r.skip_bytes(4)  # fps
        r.read_string()  # imagesPath
        r.read_string()  # audioPath

    # Strings table
    n = r.read_varint(True)
    for _ in range(n):
        r.strings.append(r.read_string())

    # Bones (mandatory: every valid skeleton has at least a root bone)
    bone_count = r.read_varint(True)
    if bone_count == 0:
        raise ValueError("Spine binary skeleton has zero bones")
    for i in range(bone_count):
        r.read_string()
        if i != 0:
            parent_idx = r.read_varint(True)
            if parent_idx >= bone_count:
                raise ValueError(f"Spine binary invalid bone parent index: {parent_idx}")
        r.skip_bytes(32)  # 8 floats
        r.read_varint(True)  # transformMode
        r.read_bool()  # skinRequired
        if nonessential:
            r.skip_bytes(4)  # color

    # Slots
    slot_count_total = r.read_varint(True)
    for _ in range(slot_count_total):
        r.read_string()
        bone_idx = r.read_varint(True)
        if bone_idx >= bone_count:
            raise ValueError(f"Spine binary invalid slot bone index: {bone_idx}")
        r.skip_bytes(8)  # color, darkColor
        r.read_string_ref()
        r.read_varint(True)

    # IK constraints
    n = r.read_varint(True)
    for _ in range(n):
        r.read_string()
        r.read_varint(True)
        r.read_bool()
        nn = r.read_varint(True)
        for _ in range(nn):
            r.read_varint(True)
        r.read_varint(True)  # target
        r.skip_bytes(8)  # mix, softness
        r.skip_bytes(4)  # bendDirection, compress, stretch, uniform

    # Transform constraints
    n = r.read_varint(True)
    for _ in range(n):
        r.read_string()
        r.read_varint(True)
        r.read_bool()
        nn = r.read_varint(True)
        for _ in range(nn):
            r.read_varint(True)
        r.read_varint(True)  # target
        r.skip_bytes(2)  # local, relative
        r.skip_bytes(40)  # 10 floats

    # Path constraints
    n = r.read_varint(True)
    for _ in range(n):
        r.read_string()
        r.read_varint(True)
        r.read_bool()
        nn = r.read_varint(True)
        for _ in range(nn):
            r.read_varint(True)
        r.read_varint(True)  # target
        r.read_varint(True)  # positionMode
        r.read_varint(True)  # spacingMode
        r.read_varint(True)  # rotateMode
        r.skip_bytes(20)  # 5 floats

    # Skins (default + named)
    def skip_skin(default_skin: bool) -> None:
        if default_skin:
            slot_count = r.read_varint(True)
            if slot_count == 0:
                return
        else:
            r.read_string_ref()
            for _ in range(r.read_varint(True)):
                r.read_varint(True)
            for _ in range(r.read_varint(True)):
                r.read_varint(True)
            for _ in range(r.read_varint(True)):
                r.read_varint(True)
            for _ in range(r.read_varint(True)):
                r.read_varint(True)
            slot_count = r.read_varint(True)

        for _ in range(slot_count):
            r.read_varint(True)  # slotIndex
            for _ in range(r.read_varint(True)):
                r.read_string_ref()  # attachmentName
                r.read_string_ref()  # name
                atype = r.read_byte()
                if atype == 0:  # Region
                    r.read_string_ref()
                    r.skip_bytes(32)  # 7 floats + int32 color
                elif atype == 1:  # BoundingBox
                    vc = r.read_varint(True)
                    r.skip_vertices(vc)
                    if nonessential:
                        r.skip_bytes(4)
                elif atype == 2:  # Mesh
                    r.read_string_ref()
                    r.skip_bytes(4)  # color
                    vc = r.read_varint(True)
                    r.skip_float_array(vc << 1)
                    r.skip_short_array()
                    r.skip_vertices(vc)
                    r.read_varint(True)  # hullLength
                    if nonessential:
                        r.skip_short_array()
                        r.skip_bytes(8)  # width, height
                elif atype == 3:  # LinkedMesh
                    r.read_string_ref()
                    r.skip_bytes(4)  # color
                    r.read_string_ref()  # skinName
                    r.read_string_ref()  # parent
                    r.read_bool()  # inheritDeform
                    if nonessential:
                        r.skip_bytes(8)
                elif atype == 4:  # Path
                    r.skip_bytes(2)  # closed, constantSpeed
                    vc = r.read_varint(True)
                    r.skip_vertices(vc)
                    r.skip_float_array(vc // 3)
                    if nonessential:
                        r.skip_bytes(4)
                elif atype == 5:  # Point
                    r.skip_bytes(12)  # 3 floats
                    if nonessential:
                        r.skip_bytes(4)
                elif atype == 6:  # Clipping
                    r.read_varint(True)  # endSlotIndex
                    vc = r.read_varint(True)
                    r.skip_vertices(vc)
                    if nonessential:
                        r.skip_bytes(4)
                else:
                    raise ValueError(f"unknown attachment type {atype}")

    skip_skin(True)
    extra_skins = r.read_varint(True)
    for _ in range(extra_skins):
        skip_skin(False)

    # Events
    event_has_audio: list[bool] = []
    n = r.read_varint(True)
    for _ in range(n):
        r.read_string_ref()
        r.read_varint(False)
        r.skip_bytes(4)  # float
        r.read_string()
        audio_path = r.read_string()
        has_audio = audio_path is not None
        event_has_audio.append(has_audio)
        if has_audio:
            r.skip_bytes(8)  # volume, balance

    # Animations (corrupted/truncated input raises ValueError; unsupported optional timelines stop gracefully)
    anims: list[str] = []
    anim_count = r.read_varint(True)
    try:
        for _ in range(anim_count):
            anim_name = r.read_string() or ""
            anims.append(anim_name)

            # Slot timelines
            for _ in range(r.read_varint(True)):
                r.read_varint(True)  # slotIndex
                for _ in range(r.read_varint(True)):
                    tl_type = r.read_byte()
                    fc = r.read_varint(True)
                    if tl_type == 0:  # SLOT_ATTACHMENT
                        for _ in range(fc):
                            r.skip_bytes(4)
                            r.read_string_ref()
                    elif tl_type == 1:  # SLOT_COLOR
                        for fi in range(fc):
                            r.skip_bytes(8)  # float + int32
                            if fi < fc - 1:
                                r.skip_curve()
                    elif tl_type == 2:  # SLOT_TWO_COLOR
                        for fi in range(fc):
                            r.skip_bytes(12)  # float + 2 int32
                            if fi < fc - 1:
                                r.skip_curve()
                    else:
                        raise _UnsupportedSpineTimelineError(
                            f"unsupported slot timeline type {tl_type}"
                        )

            # Bone timelines
            for _ in range(r.read_varint(True)):
                r.read_varint(True)  # boneIndex
                for _ in range(r.read_varint(True)):
                    tl_type = r.read_byte()
                    fc = r.read_varint(True)
                    if tl_type == 0:  # BONE_ROTATE
                        for fi in range(fc):
                            r.skip_bytes(8)  # 2 floats
                            if fi < fc - 1:
                                r.skip_curve()
                    elif tl_type in (1, 2, 3):  # TRANSLATE / SCALE / SHEAR
                        for fi in range(fc):
                            r.skip_bytes(12)  # 3 floats
                            if fi < fc - 1:
                                r.skip_curve()
                    else:
                        raise _UnsupportedSpineTimelineError(
                            f"unsupported bone timeline type {tl_type}"
                        )

            # IK timelines
            for _ in range(r.read_varint(True)):
                r.read_varint(True)
                fc = r.read_varint(True)
                for fi in range(fc):
                    r.skip_bytes(15)  # 3 floats + byte + 2 bools
                    if fi < fc - 1:
                        r.skip_curve()

            # Transform timelines
            for _ in range(r.read_varint(True)):
                r.read_varint(True)
                fc = r.read_varint(True)
                for fi in range(fc):
                    r.skip_bytes(20)  # 5 floats
                    if fi < fc - 1:
                        r.skip_curve()

            # Path timelines
            for _ in range(r.read_varint(True)):
                r.read_varint(True)
                for _ in range(r.read_varint(True)):
                    tl_type = r.read_byte()
                    fc = r.read_varint(True)
                    if tl_type in (0, 1):
                        frame_bytes = 8
                    elif tl_type == 2:
                        frame_bytes = 12
                    else:
                        raise _UnsupportedSpineTimelineError(
                            f"unsupported path timeline type {tl_type}"
                        )
                    for fi in range(fc):
                        r.skip_bytes(frame_bytes)
                        if fi < fc - 1:
                            r.skip_curve()

            # Deform timelines
            for _ in range(r.read_varint(True)):
                r.read_varint(True)  # skinIndex
                for _ in range(r.read_varint(True)):
                    r.read_varint(True)  # slotIndex
                    for _ in range(r.read_varint(True)):
                        r.read_string_ref()  # attachmentName
                        fc = r.read_varint(True)
                        for fi in range(fc):
                            r.skip_bytes(4)  # time
                            end_count = r.read_varint(True)
                            if end_count != 0:
                                r.read_varint(True)  # start
                                r.skip_float_array(end_count)
                            if fi < fc - 1:
                                r.skip_curve()

            # DrawOrder timeline
            dc = r.read_varint(True)
            for _ in range(dc):
                r.skip_bytes(4)  # time
                oc = r.read_varint(True)
                for _ in range(oc):
                    r.read_varint(True)
                    r.read_varint(True)

            # Event timeline
            ec = r.read_varint(True)
            for _ in range(ec):
                r.skip_bytes(4)  # time
                ev_idx = r.read_varint(True)
                r.read_varint(False)
                r.skip_bytes(4)
                if r.read_bool():
                    r.read_string()
                if 0 <= ev_idx < len(event_has_audio) and event_has_audio[ev_idx]:
                    r.skip_bytes(8)
    except _UnsupportedSpineTimelineError:
        pass

    meta["animations"] = anims
    return meta


def classify_animations(animations: list[str]) -> tuple[str | None, str | None, list[str]]:
    """Determine (default_idle, start_anim, interact_anims) from Spine animation list."""
    if not animations:
        return "Idle", None, []

    lower_map = {a.lower(): a for a in animations}
    default_idle = (
        lower_map.get("idle")
        or lower_map.get("default")
        or lower_map.get("relax")
        or animations[0]
    )
    start_anim = lower_map.get("start")

    interact_anims: list[str] = []
    for pref in ("interact", "special", "start"):
        cand = lower_map.get(pref)
        if cand and cand != default_idle and cand not in interact_anims:
            interact_anims.append(cand)
    for a in animations:
        if a != default_idle and a not in interact_anims:
            interact_anims.append(a)

    return default_idle, start_anim, interact_anims


# ---------------------------------------------------------------------------
# Excel Metadata Loaders (100% Optional & Offline-Safe)
# ---------------------------------------------------------------------------

def _read_json_optional(path: Path) -> dict[str, Any]:
    if not path.is_file():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {}


def _parse_rarity(val: Any) -> int:
    if isinstance(val, int):
        return val
    if isinstance(val, str):
        m = re.search(r"(\d+)", val)
        if m:
            return int(m.group(1))
    return 0


def load_excel_metadata(excel_dir: Path | None) -> dict[str, Any]:
    """Load operator, patch-operator, skin, and homebg metadata if `res/excel/` exists."""
    chars: dict[str, dict[str, Any]] = {}
    dyn_skins: dict[str, dict[str, Any]] = {}
    home_bgs: dict[str, dict[str, Any]] = {}

    if not excel_dir or not excel_dir.is_dir():
        return {"chars": chars, "dyn_skins": dyn_skins, "home_bgs": home_bgs}

    ct = _read_json_optional(excel_dir / "character_table.json")
    for cid, entry in ct.items():
        if not isinstance(entry, dict) or not cid.startswith("char_"):
            continue
        chars[cid] = {
            "name": entry.get("name") or cid,
            "appellation": entry.get("appellation") or "",
            "rarity": _parse_rarity(entry.get("rarity")),
            "profession": entry.get("profession") or "",
        }

    cpt = _read_json_optional(excel_dir / "char_patch_table.json")
    for cid, entry in cpt.get("patchChars", {}).items():
        if not isinstance(entry, dict):
            continue
        base_name = entry.get("name") or cid
        prof = entry.get("profession") or ""
        tag = PROFESSION_PATCH_TAG.get(prof, "")
        display_name = f"{base_name}({tag})" if tag and tag not in base_name else base_name
        chars[cid] = {
            "name": display_name,
            "appellation": entry.get("appellation") or "",
            "rarity": _parse_rarity(entry.get("rarity")),
            "profession": prof,
        }

    st = _read_json_optional(excel_dir / "skin_table.json")
    for skin_id, entry in st.get("charSkins", {}).items():
        if not isinstance(entry, dict):
            continue
        dyn_id = entry.get("dynIllustId") or ""
        if dyn_id.startswith("dyn_illust_"):
            dyn_key = dyn_id[len("dyn_illust_") :]
        else:
            dyn_key = dyn_id
        disp = entry.get("displaySkin") or {}
        skin_info = {
            "char_id": entry.get("charId") or "",
            "skin_id": skin_id,
            "skin_name": disp.get("skinName") or "",
            "skin_group": disp.get("skinGroupName") or "",
            "model_name": disp.get("modelName") or "",
        }
        if dyn_key:
            dyn_skins[dyn_key] = skin_info
        portrait_id = entry.get("portraitId") or ""
        if portrait_id and portrait_id not in dyn_skins:
            dyn_skins[portrait_id] = skin_info

    dmt = _read_json_optional(excel_dir / "display_meta_table.json")
    for item in dmt.get("homeBackgroundData", {}).get("homeBgDataList", []):
        if not isinstance(item, dict):
            continue
        bg_id = item.get("bgId")
        if bg_id:
            home_bgs[bg_id] = {
                "name": item.get("bgName") or bg_id,
                "desc": item.get("bgDes") or "",
                "bg_type": item.get("bgType") or "BASE",
            }

    return {"chars": chars, "dyn_skins": dyn_skins, "home_bgs": home_bgs}


def infer_char_id_from_dynchar(dyn_id: str) -> str:
    """Derive base `char_XXXX_codename` from a dynchar bundle ID."""
    m = re.match(r"^(char_\d+_[a-zA-Z0-9]+)", dyn_id)
    return m.group(1) if m else dyn_id


def humanize_id(raw_id: str) -> str:
    cleaned = re.sub(r"^(bg_|char_\d+_)", "", raw_id)
    cleaned = cleaned.replace("#", " ").replace("_", " ").strip()
    return cleaned.title() if cleaned else raw_id


# ---------------------------------------------------------------------------
# Bundle Discovery Helpers (PersistentData overrides StreamingAssets)
# ---------------------------------------------------------------------------

def _iter_roots(streaming: Path | None, persistent: Path | None) -> list[Path]:
    """Return existing roots in base-first order so persistent overrides streaming."""
    roots: list[Path] = []
    if streaming and streaming.is_dir():
        roots.append(streaming)
    if persistent and persistent.is_dir():
        roots.append(persistent)
    return roots


def scan_dynchar_bundles(streaming: Path | None, persistent: Path | None) -> dict[str, Path]:
    found: dict[str, Path] = {}
    for root in _iter_roots(streaming, persistent):
        d = root / "arts" / "dynchars"
        if not d.is_dir():
            continue
        for f in sorted(d.glob("char_*.ab")):
            if f.is_file():
                found[f.stem] = f
    return found


def scan_charart_bundles(streaming: Path | None, persistent: Path | None) -> dict[str, Path]:
    found: dict[str, Path] = {}
    for root in _iter_roots(streaming, persistent):
        d = root / "chararts"
        if not d.is_dir():
            continue
        for f in sorted(d.glob("char_*.ab")):
            if f.is_file():
                found[f.stem] = f
    return found


def scan_homebg_bundles(streaming: Path | None, persistent: Path | None) -> dict[str, Path]:
    found: dict[str, Path] = {}
    for root in _iter_roots(streaming, persistent):
        for rel in (
            Path("arts") / "ui" / "homebackground" / "wrapper",
            Path("arts") / "ui" / "homebackground",
        ):
            d = root / rel
            if not d.is_dir():
                continue
            for f in sorted(d.glob("*.ab")):
                if not f.is_file():
                    continue
                low = f.name.lower()
                if "_hub" in low or low.startswith("home_background_"):
                    continue
                bg_id = f.name.split(".")[0]
                if bg_id:
                    found[bg_id] = f
    return found


def scan_voice_dirs(streaming: Path | None, persistent: Path | None) -> dict[str, list[Path]]:
    """Map normalized language code (`cn`, `jp`, ...) -> ordered list of voice bundle dirs (override first)."""
    lang_map: dict[str, list[Path]] = {}
    dir_to_lang = {
        "voice_cn": "cn",
        "voice": "jp",
        "voice_en": "en",
        "voice_kr": "kr",
        "voice_custom": "custom",
    }
    # Add persistent first so lookups prefer persistent over streaming
    for root in reversed(_iter_roots(streaming, persistent)):
        vroot = root / "audio" / "sound_beta_2"
        if not vroot.is_dir():
            continue
        for sub in sorted(vroot.iterdir()):
            if not sub.is_dir():
                continue
            lang = dir_to_lang.get(sub.name.lower())
            if not lang:
                continue
            if any(sub.glob("*.ab")):
                lang_map.setdefault(lang, []).append(sub)
    return lang_map


def find_voice_bundle(
    char_id: str, lang: str, voice_dirs: dict[str, list[Path]]
) -> tuple[Path | None, str]:
    """Locate the best voice `.ab` bundle for `char_id` in `lang` (falling back for alters/skins)."""
    dirs = voice_dirs.get(lang, [])
    if not dirs:
        return None, char_id

    base_char = infer_char_id_from_dynchar(char_id)
    candidates: list[str] = []
    for c in (char_id, base_char):
        if c and c not in candidates:
            candidates.append(c)
    # Alter Amiya fallback if dedicated voice bundle wasn't downloaded
    if base_char in ("char_1037_amiya3", "char_1001_amiya2"):
        candidates.append("char_002_amiya")

    for cand in candidates:
        for d in dirs:
            exact = d / f"{cand}.ab"
            if exact.is_file():
                return exact, cand
            # Hashed bundles: char_1037_amiya3.<hash>.ab
            matches = sorted(d.glob(f"{cand}.*.ab"))
            for m in matches:
                if m.name.split(".")[0] == cand:
                    return m, cand
    return None, char_id


# ---------------------------------------------------------------------------
# Subcommand 1: catalog
# ---------------------------------------------------------------------------

def cmd_catalog(
    game_dir_arg: str,
    cache_dir: Path,
    excel_dir: Path | None,
) -> dict[str, Any]:
    game_root, streaming, persistent = resolve_ab_roots(game_dir_arg)
    if not streaming and not persistent:
        return {
            "ok": True,
            "available": False,
            "reason": "game_not_found",
            "game_dir": str(game_root or game_dir_arg),
            "ab_root": None,
            "persistent_root": None,
            "default_dynchar_id": None,
            "default_homebg_id": None,
            "voice_langs": [],
            "dynchars": [],
            "chararts": [],
            "home_bgs": [],
        }

    meta = load_excel_metadata(excel_dir)
    chars_meta = meta["chars"]
    dyn_skins = meta["dyn_skins"]
    hb_meta = meta["home_bgs"]

    dyn_bundles = scan_dynchar_bundles(streaming, persistent)
    art_bundles = scan_charart_bundles(streaming, persistent)
    hb_bundles = scan_homebg_bundles(streaming, persistent)
    voice_dirs = scan_voice_dirs(streaming, persistent)

    # Pick defaults
    default_dyn: str | None = None
    for pref in DEFAULT_DYNCHAR_PREFS:
        if pref in dyn_bundles:
            default_dyn = pref
            break
    if not default_dyn:
        amiya_cands = [k for k in sorted(dyn_bundles) if "amiya" in k.lower()]
        default_dyn = amiya_cands[0] if amiya_cands else (next(iter(sorted(dyn_bundles)), None))

    default_hb: str | None = None
    for pref in DEFAULT_HOMEBG_PREFS:
        if pref in hb_bundles:
            default_hb = pref
            break
    if not default_hb:
        default_hb = next(iter(sorted(hb_bundles)), None)

    dynchars_list: list[dict[str, Any]] = []
    for dyn_id in sorted(dyn_bundles.keys()):
        skin_info = dyn_skins.get(dyn_id) or {}
        inferred_cid = infer_char_id_from_dynchar(dyn_id)
        if inferred_cid in chars_meta:
            cid = inferred_cid
        else:
            cid = skin_info.get("char_id") or inferred_cid
        cinfo = chars_meta.get(cid) or {}
        name = cinfo.get("name") or humanize_id(cid)
        appellation = cinfo.get("appellation") or ""
        skin_name = skin_info.get("skin_name") or ""
        skin_group = skin_info.get("skin_group") or ""
        if not skin_name and dyn_id.endswith("_2"):
            skin_name = "精英二动态"
        label = f"{name} · {skin_name}" if skin_name else name
        dynchars_list.append(
            {
                "id": dyn_id,
                "safe_id": sanitize_id(dyn_id),
                "char_id": cid,
                "name": name,
                "appellation": appellation,
                "skin_name": skin_name,
                "skin_group": skin_group,
                "label": label,
                "rarity": cinfo.get("rarity", 0),
                "profession": cinfo.get("profession", ""),
                "is_default": dyn_id == default_dyn,
            }
        )

    # Sort dynchars: default first, then rarity desc, then name
    dynchars_list.sort(key=lambda x: (0 if x["is_default"] else 1, -x["rarity"], x["label"], x["id"]))

    chararts_list: list[dict[str, Any]] = []
    for cid in sorted(art_bundles.keys()):
        cinfo = chars_meta.get(cid) or {}
        chararts_list.append(
            {
                "id": cid,
                "safe_id": sanitize_id(cid),
                "name": cinfo.get("name") or humanize_id(cid),
                "appellation": cinfo.get("appellation") or "",
                "rarity": cinfo.get("rarity", 0),
                "profession": cinfo.get("profession", ""),
            }
        )
    chararts_list.sort(key=lambda x: (-x["rarity"], x["name"], x["id"]))

    home_bgs_list: list[dict[str, Any]] = []
    for bg_id in sorted(hb_bundles.keys()):
        hinfo = hb_meta.get(bg_id) or {}
        home_bgs_list.append(
            {
                "id": bg_id,
                "safe_id": sanitize_id(bg_id),
                "name": hinfo.get("name") or humanize_id(bg_id),
                "desc": hinfo.get("desc") or "",
                "bg_type": hinfo.get("bg_type") or "BASE",
                "is_default": bg_id == default_hb,
            }
        )
    # Put preferred bright scenes first
    pref_rank = {bg: idx for idx, bg in enumerate(DEFAULT_HOMEBG_PREFS)}
    home_bgs_list.sort(key=lambda x: (pref_rank.get(x["id"], 999), x["name"], x["id"]))

    voice_langs = [lang for lang in ("cn", "jp", "en", "kr", "custom") if lang in voice_dirs]

    return {
        "ok": True,
        "available": True,
        "game_dir": str(game_root),
        "ab_root": str(streaming) if streaming else str(persistent),
        "persistent_root": str(persistent) if persistent else None,
        "default_dynchar_id": default_dyn,
        "default_homebg_id": default_hb,
        "voice_langs": voice_langs,
        "dynchars": dynchars_list,
        "chararts": chararts_list,
        "home_bgs": home_bgs_list,
    }


# ---------------------------------------------------------------------------
# Subcommand 2: extract-dynchar
# ---------------------------------------------------------------------------

def _read_textasset_bytes(obj_data: Any) -> bytes:
    script = getattr(obj_data, "m_Script", b"")
    if isinstance(script, (bytes, bytearray)):
        return bytes(script)
    return str(script).encode("utf-8", errors="surrogateescape")


def _parse_atlas_pages(atlas_text: str) -> list[tuple[int, str, tuple[int, int] | None]]:
    """Return list of `(line_idx, page_filename, (w, h) | None)` for each atlas page."""
    lines = atlas_text.splitlines()
    pages: list[tuple[int, str, tuple[int, int] | None]] = []
    prev_blank = True
    for i, line in enumerate(lines):
        stripped = line.strip()
        if not stripped:
            prev_blank = True
            continue
        if prev_blank:
            size_tuple: tuple[int, int] | None = None
            if i + 1 < len(lines):
                m = re.match(r"^\s*size\s*:\s*(\d+)\s*,\s*(\d+)\s*$", lines[i + 1])
                if m:
                    size_tuple = (int(m.group(1)), int(m.group(2)))
            pages.append((i, stripped, size_tuple))
            prev_blank = False
    return pages


def _rewrite_atlas_pages(atlas_text: str, new_names: list[str]) -> str:
    """Replace each page filename line in a Spine `.atlas` with URL-safe filenames."""
    lines = atlas_text.splitlines()
    pages = _parse_atlas_pages(atlas_text)
    for idx, (line_idx, _old_name, _sz) in enumerate(pages):
        if idx < len(new_names):
            lines[line_idx] = new_names[idx]
    return "\n".join(lines) + "\n"


def _is_dynchar_cache_valid(out_dir: Path) -> dict[str, Any] | None:
    mf_path = out_dir / "manifest.json"
    if not mf_path.is_file():
        return None
    try:
        mf = json.loads(mf_path.read_text(encoding="utf-8"))
        if mf.get("schema_version") != SCHEMA_VERSION:
            return None
        skel_file = mf.get("skel_file")
        atlas_file = mf.get("atlas_file")
        textures = mf.get("textures")
        if (
            not isinstance(skel_file, str)
            or not skel_file
            or not isinstance(atlas_file, str)
            or not atlas_file
            or not isinstance(textures, list)
            or not textures
        ):
            return None
        required = [skel_file, atlas_file] + list(textures)
        for rel in required:
            if not isinstance(rel, str) or not rel:
                return None
            fp = ensure_within(out_dir, out_dir / rel)
            if not fp.is_file() or fp.stat().st_size == 0:
                return None
        # Ensure atlas page declarations match manifest textures (guards mixed generations)
        atlas_path = ensure_within(out_dir, out_dir / atlas_file)
        atlas_pages = [page_name for _idx, page_name, _sz in _parse_atlas_pages(atlas_path.read_text(encoding="utf-8"))]
        if atlas_pages != list(textures):
            return None
        return mf
    except Exception:
        return None


def _score_skeleton_candidate(name: str, raw_len: int) -> tuple[int, int]:
    """Higher score = better primary character skeleton candidate."""
    low = name.lower()
    if low.startswith("dyn_illust_") and "_start" not in low:
        tier = 4
    elif low.startswith("sp_dyn_illust_"):
        tier = 3
    elif low.startswith("dyn_illust_"):
        tier = 2
    elif low.startswith("dyn_portrait_"):
        tier = 1
    else:
        tier = 0
    return (tier, raw_len)


def cmd_extract_dynchar(
    game_dir_arg: str,
    cache_dir: Path,
    dyn_id: str,
    force: bool = False,
) -> dict[str, Any]:
    safe_id = sanitize_id(dyn_id)
    rel_base = f"dynchars/{safe_id}/"
    out_dir = ensure_within(cache_dir, cache_dir / "dynchars" / safe_id)

    if not force:
        cached_mf = _is_dynchar_cache_valid(out_dir)
        if cached_mf is not None:
            return {
                "ok": True,
                "cached": True,
                "id": dyn_id,
                "safe_id": safe_id,
                "rel_base": rel_base,
                "manifest": cached_mf,
            }

    with _asset_cache_lock(cache_dir, f"dynchar:{safe_id}"):
        if not force:
            cached_mf = _is_dynchar_cache_valid(out_dir)
            if cached_mf is not None:
                return {
                    "ok": True,
                    "cached": True,
                    "id": dyn_id,
                    "safe_id": safe_id,
                    "rel_base": rel_base,
                    "manifest": cached_mf,
                }

        _, streaming, persistent = resolve_ab_roots(game_dir_arg)
        dyn_bundles = scan_dynchar_bundles(streaming, persistent)
        ab_path = dyn_bundles.get(dyn_id)
        if not ab_path or not ab_path.is_file():
            raise FileNotFoundError(f"Dynamic character bundle not found: {dyn_id}")

        UnityPy = _load_unitypy()
        env = UnityPy.load(str(ab_path))

        # Index objects by path_id for exact SkeletonData -> Atlas -> Material -> Texture2D traversal
        by_pid: dict[int, Any] = {}
        text_assets: dict[int, tuple[str, bytes]] = {}
        textures_by_pid: dict[int, Any] = {}
        textures_by_name: dict[str, list[Any]] = {}
        materials_by_pid: dict[int, Any] = {}
        mono_trees: dict[int, dict[str, Any]] = {}

        for obj in env.objects:
            by_pid[obj.path_id] = obj
            tn = obj.type.name
            if tn == "TextAsset":
                d = obj.read()
                text_assets[obj.path_id] = (d.m_Name or "", _read_textasset_bytes(d))
            elif tn == "Texture2D":
                d = obj.read()
                textures_by_pid[obj.path_id] = d
                textures_by_name.setdefault(d.m_Name or "", []).append(d)
            elif tn == "Material":
                materials_by_pid[obj.path_id] = obj.read()
            elif tn == "MonoBehaviour":
                try:
                    tt = obj.read_typetree()
                    if isinstance(tt, dict) and (
                        "skeletonJSON" in tt or "atlasFile" in tt or "atlasAssets" in tt
                    ):
                        mono_trees[obj.path_id] = tt
                except Exception:
                    pass

        # Discover all SkeletonDataAsset candidates via MonoBehaviour graph
        candidates: list[dict[str, Any]] = []
        for pid, tt in mono_trees.items():
            if "skeletonJSON" not in tt:
                continue
            skel_pid = (tt.get("skeletonJSON") or {}).get("m_PathID", 0)
            if skel_pid not in text_assets:
                continue
            skel_name, skel_bytes = text_assets[skel_pid]
            atlas_pids = [
                a.get("m_PathID", 0)
                for a in (tt.get("atlasAssets") or [])
                if isinstance(a, dict)
            ]
            atlas_pid = 0
            mat_pids: list[int] = []
            for apid in atlas_pids:
                att = mono_trees.get(apid)
                if att and "atlasFile" in att:
                    atlas_pid = (att.get("atlasFile") or {}).get("m_PathID", 0)
                    mat_pids = [
                        m.get("m_PathID", 0)
                        for m in (att.get("materials") or [])
                        if isinstance(m, dict)
                    ]
                    break
            if atlas_pid not in text_assets:
                continue
            candidates.append(
                {
                    "name": tt.get("m_Name") or skel_name,
                    "skel_name": skel_name,
                    "skel_bytes": skel_bytes,
                    "atlas_name": text_assets[atlas_pid][0],
                    "atlas_bytes": text_assets[atlas_pid][1],
                    "mat_pids": mat_pids,
                    "scale": float(tt.get("scale", 0.01) or 0.01),
                }
            )

        # Fallback if a bundle lacks SkeletonData MonoBehaviour (e.g., simplified custom bundle)
        if not candidates:
            atlas_by_stem: dict[str, tuple[str, bytes]] = {}
            for _pid, (nm, raw) in text_assets.items():
                if nm.lower().endswith(".atlas"):
                    atlas_by_stem[nm[:-6]] = (nm, raw)
            for _pid, (nm, raw) in text_assets.items():
                is_skel = nm.lower().endswith(".skel")
                is_json = raw.lstrip()[:12].startswith(b'{"skeleton"')
                if not (is_skel or is_json):
                    continue
                stem = nm[:-5] if is_skel else nm
                atlas_pair = atlas_by_stem.get(stem)
                if not atlas_pair and atlas_by_stem:
                    atlas_pair = next(iter(atlas_by_stem.values()))
                if atlas_pair:
                    candidates.append(
                        {
                            "name": nm,
                            "skel_name": nm,
                            "skel_bytes": raw,
                            "atlas_name": atlas_pair[0],
                            "atlas_bytes": atlas_pair[1],
                            "mat_pids": [],
                            "scale": 0.01,
                        }
                    )

        if not candidates:
            raise RuntimeError(f"No Spine skeleton found inside {ab_path.name}")

        best = max(
            candidates,
            key=lambda c: _score_skeleton_candidate(c["name"], len(c["skel_bytes"])),
        )

        skel_bytes: bytes = best["skel_bytes"]
        atlas_text = best["atlas_bytes"].decode("utf-8", errors="replace")
        pages = _parse_atlas_pages(atlas_text)
        if not pages:
            raise RuntimeError(f"No atlas pages parsed in {ab_path.name}")

        # Validate skeleton structure strictly before writing any files
        gen = _new_generation_token()
        is_json = skel_bytes.lstrip()[:16].startswith(b"{")
        if is_json:
            skel_file = f"model.{gen}.json"
            skel_fmt = "json"
            smeta = parse_spine_json_meta(skel_bytes)
        else:
            skel_file = f"model.{gen}.skel"
            skel_fmt = "skel"
            smeta = parse_spine38_skel_meta(skel_bytes)
        spine_version = smeta["version"] or "3.8"
        animations = smeta["animations"]
        atlas_file = f"model.{gen}.atlas"

        # Resolve each atlas page texture (via Material _MainTex/_AlphaTex first, then by name+size)
        out_dir.mkdir(parents=True, exist_ok=True)
        saved_textures: list[str] = []
        pma_votes: list[bool] = []
        written_paths: list[Path] = []

        def _find_tex_by_name(stem: str, expected_size: tuple[int, int] | None) -> Any | None:
            arr = textures_by_name.get(stem) or []
            if not arr:
                low = stem.lower()
                for k, v in textures_by_name.items():
                    if k.lower() == low:
                        arr = v
                        break
            if not arr:
                return None
            if expected_size:
                for t in arr:
                    if (t.m_Width, t.m_Height) == expected_size:
                        return t
            return max(arr, key=lambda t: t.m_Width * t.m_Height)

        try:
            for page_idx, (_line_idx, page_name, expected_size) in enumerate(pages):
                main_tex = None
                alpha_tex = None

                if page_idx < len(best["mat_pids"]):
                    mat = materials_by_pid.get(best["mat_pids"][page_idx])
                    if mat is not None:
                        try:
                            tex_envs = dict(mat.m_SavedProperties.m_TexEnvs)
                            main_ref = tex_envs.get("_MainTex")
                            alpha_ref = tex_envs.get("_AlphaTex")
                            if main_ref and main_ref.m_Texture.path_id in textures_by_pid:
                                main_tex = textures_by_pid[main_ref.m_Texture.path_id]
                            if alpha_ref and alpha_ref.m_Texture.path_id in textures_by_pid:
                                alpha_tex = textures_by_pid[alpha_ref.m_Texture.path_id]
                        except Exception:
                            pass

                page_stem = Path(page_name).stem
                if main_tex is None:
                    main_tex = _find_tex_by_name(page_stem, expected_size)
                if main_tex is None:
                    raise RuntimeError(
                        f"Atlas page texture {page_name!r} not found inside {ab_path.name}"
                    )

                if alpha_tex is None:
                    for suffix in ("[alpha]", "_alpha", "[Alpha]", "_Alpha"):
                        cand_alpha = _find_tex_by_name(f"{main_tex.m_Name}{suffix}", None)
                        if cand_alpha is not None:
                            alpha_tex = cand_alpha
                            break

                rgb_img = main_tex.image
                alpha_img = alpha_tex.image if alpha_tex is not None else None
                composited = None
                try:
                    composited = merge_rgb_alpha(rgb_img, alpha_img)
                    pma_votes.append(detect_pma(composited))

                    out_tex_name = f"page_{page_idx}.{gen}.png"
                    out_tex_path = ensure_within(out_dir, out_dir / out_tex_name)
                    tmp_png = out_tex_path.with_name(
                        f".{out_tex_name}.tmp.{os.getpid()}.{uuid.uuid4().hex[:8]}.png"
                    )
                    try:
                        composited.save(tmp_png, format="PNG", compress_level=4)
                        os.replace(tmp_png, out_tex_path)
                        written_paths.append(out_tex_path)
                    finally:
                        if tmp_png.exists():
                            tmp_png.unlink(missing_ok=True)
                    saved_textures.append(out_tex_name)
                finally:
                    if composited is not None:
                        composited.close()
                    if rgb_img is not None:
                        rgb_img.close()
                    if alpha_img is not None:
                        alpha_img.close()

            default_idle, start_anim, interact_anims = classify_animations(animations)
            rewritten_atlas = _rewrite_atlas_pages(atlas_text, saved_textures)

            skel_path = ensure_within(out_dir, out_dir / skel_file)
            atlas_path = ensure_within(out_dir, out_dir / atlas_file)
            atomic_write_bytes(skel_path, skel_bytes)
            written_paths.append(skel_path)
            atomic_write_bytes(atlas_path, rewritten_atlas.encode("utf-8"))
            written_paths.append(atlas_path)

            # Verify every generated output exists and is non-empty before manifest publish
            for rel in [skel_file, atlas_file, *saved_textures]:
                fp = ensure_within(out_dir, out_dir / rel)
                if not fp.is_file() or fp.stat().st_size == 0:
                    raise RuntimeError(f"Generated dynchar output missing or empty: {rel}")

            manifest: dict[str, Any] = {
                "schema_version": SCHEMA_VERSION,
                "generation": gen,
                "id": dyn_id,
                "safe_id": safe_id,
                "char_id": infer_char_id_from_dynchar(dyn_id),
                "spine_version": spine_version,
                "format": skel_fmt,
                "skel_file": skel_file,
                "atlas_file": atlas_file,
                "textures": saved_textures,
                "pma": bool(all(pma_votes)) if pma_votes else False,
                "scale": 1.0,
                "animations": animations,
                "default_idle": default_idle,
                "start_anim": start_anim,
                "interact_anims": interact_anims,
            }
            atomic_write_json(ensure_within(out_dir, out_dir / "manifest.json"), manifest)
        except Exception:
            _cleanup_written_paths(written_paths)
            raise

        _cleanup_stale_files(out_dir, {skel_file, atlas_file, *saved_textures})

        return {
            "ok": True,
            "cached": False,
            "id": dyn_id,
            "safe_id": safe_id,
            "rel_base": rel_base,
            "manifest": manifest,
        }


# ---------------------------------------------------------------------------
# Subcommand 3: extract-charart
# ---------------------------------------------------------------------------

def _variant_label(tex_name: str, char_id: str) -> tuple[str, int]:
    """Return `(Chinese label, sort priority)` for a charart illustration texture."""
    suffix = tex_name[len(char_id) :] if tex_name.startswith(char_id) else tex_name
    mapping = {
        "_2": ("精英二", 0),
        "_1+": ("精英一+", 1),
        "_1": ("精英一", 2),
        "_2b": ("精二特写", 3),
        "_1b": ("精一特写", 4),
    }
    if suffix in mapping:
        return mapping[suffix]
    clean = suffix.lstrip("_") or "立绘"
    return (f"立绘 {clean}", 10)


def _is_charart_cache_valid(out_dir: Path) -> dict[str, Any] | None:
    mf_path = out_dir / "manifest.json"
    if not mf_path.is_file():
        return None
    try:
        mf = json.loads(mf_path.read_text(encoding="utf-8"))
        if mf.get("schema_version") != SCHEMA_VERSION:
            return None
        variants = mf.get("variants")
        if not isinstance(variants, list) or not variants:
            return None
        seen_keys_lower: set[str] = set()
        seen_files_lower: set[str] = set()
        for v in variants:
            if not isinstance(v, dict):
                return None
            vkey = v.get("key")
            vfile = v.get("file")
            if not isinstance(vkey, str) or not vkey or not isinstance(vfile, str) or not vfile:
                return None
            # Reject duplicate case-insensitive keys/filenames (invalidates legacy colliding caches)
            if vkey.lower() in seen_keys_lower or vfile.lower() in seen_files_lower:
                return None
            seen_keys_lower.add(vkey.lower())
            seen_files_lower.add(vfile.lower())
            fp = ensure_within(out_dir, out_dir / vfile)
            if not fp.is_file() or fp.stat().st_size == 0:
                return None
        return mf
    except Exception:
        return None


def cmd_extract_charart(
    game_dir_arg: str,
    cache_dir: Path,
    char_id: str,
    force: bool = False,
) -> dict[str, Any]:
    safe_id = sanitize_id(char_id)
    rel_base = f"chararts/{safe_id}/"
    out_dir = ensure_within(cache_dir, cache_dir / "chararts" / safe_id)

    if not force:
        cached_mf = _is_charart_cache_valid(out_dir)
        if cached_mf is not None:
            return {
                "ok": True,
                "cached": True,
                "id": char_id,
                "safe_id": safe_id,
                "rel_base": rel_base,
                "manifest": cached_mf,
            }

    with _asset_cache_lock(cache_dir, f"charart:{safe_id}"):
        if not force:
            cached_mf = _is_charart_cache_valid(out_dir)
            if cached_mf is not None:
                return {
                    "ok": True,
                    "cached": True,
                    "id": char_id,
                    "safe_id": safe_id,
                    "rel_base": rel_base,
                    "manifest": cached_mf,
                }

        _, streaming, persistent = resolve_ab_roots(game_dir_arg)
        art_bundles = scan_charart_bundles(streaming, persistent)
        ab_path = art_bundles.get(char_id)
        if not ab_path or not ab_path.is_file():
            raise FileNotFoundError(f"Character art bundle not found: {char_id}")

        UnityPy = _load_unitypy()
        env = UnityPy.load(str(ab_path))

        sprite_names: set[str] = set()
        tex_by_name: dict[str, list[Any]] = {}
        for obj in env.objects:
            if obj.type.name == "Sprite":
                d = obj.read()
                if d.m_Name:
                    sprite_names.add(d.m_Name)
            elif obj.type.name == "Texture2D":
                d = obj.read()
                if d.m_Name:
                    tex_by_name.setdefault(d.m_Name, []).append(d)

        # Identify alpha textures so we never emit them as standalone variants
        def _is_alpha_name(nm: str) -> bool:
            low = nm.lower()
            return low.endswith("[alpha]") or low.endswith("_alpha")

        # Pick high-res character illustration textures (skip chibi `build_*` and tiny battle sheets)
        primary_names: list[str] = []
        for nm, arr in tex_by_name.items():
            if _is_alpha_name(nm):
                continue
            low = nm.lower()
            if low.startswith("build_"):
                continue
            best_t = max(arr, key=lambda t: t.m_Width * t.m_Height)
            if nm in sprite_names or max(best_t.m_Width, best_t.m_Height) >= 800:
                primary_names.append(nm)

        if not primary_names:
            non_alpha = [
                (nm, max(arr, key=lambda t: t.m_Width * t.m_Height))
                for nm, arr in tex_by_name.items()
                if not _is_alpha_name(nm)
            ]
            if non_alpha:
                non_alpha.sort(key=lambda x: x[1].m_Width * x[1].m_Height, reverse=True)
                primary_names.append(non_alpha[0][0])

        if not primary_names:
            raise RuntimeError(f"No character portrait textures found inside {ab_path.name}")

        out_dir.mkdir(parents=True, exist_ok=True)
        gen = _new_generation_token()
        variants: list[dict[str, Any]] = []
        written_paths: list[Path] = []
        used_keys_lower: set[str] = set()
        used_files_lower: set[str] = set()
        sorted_names = sorted(primary_names, key=lambda nm: (_variant_label(nm, char_id)[1], nm))

        try:
            for nm in sorted_names:
                main_t = max(tex_by_name[nm], key=lambda t: t.m_Width * t.m_Height)
                alpha_t = None
                for suffix in ("[alpha]", "_alpha", "[Alpha]", "_Alpha"):
                    cand = tex_by_name.get(f"{nm}{suffix}")
                    if cand:
                        alpha_t = max(cand, key=lambda t: t.m_Width * t.m_Height)
                        break

                Image = _load_pil_image()
                rgb_img = main_t.image
                alpha_img = alpha_t.image if alpha_t is not None else None
                img = None
                try:
                    img = merge_rgb_alpha(rgb_img, alpha_img)
                    if max(img.width, img.height) > 1800:
                        img.thumbnail((1800, 1800), Image.Resampling.LANCZOS)

                    vkey = sanitize_variant_key(nm)
                    if vkey.lower() in used_keys_lower:
                        vkey = f"{vkey}_{hashlib.sha256(nm.encode('utf-8')).hexdigest()[:8]}"
                    vfile = f"{vkey}.{gen}.png"
                    if vkey.lower() in used_keys_lower or vfile.lower() in used_files_lower:
                        raise RuntimeError(f"Duplicate portrait variant key/filename for {nm!r}")
                    used_keys_lower.add(vkey.lower())
                    used_files_lower.add(vfile.lower())

                    vpath = ensure_within(out_dir, out_dir / vfile)
                    tmp_png = vpath.with_name(
                        f".{vfile}.tmp.{os.getpid()}.{uuid.uuid4().hex[:8]}.png"
                    )
                    try:
                        img.save(tmp_png, format="PNG", compress_level=4)
                        os.replace(tmp_png, vpath)
                        written_paths.append(vpath)
                    finally:
                        if tmp_png.exists():
                            tmp_png.unlink(missing_ok=True)

                    label, _prio = _variant_label(nm, char_id)
                    variants.append(
                        {
                            "key": vkey,
                            "label": label,
                            "file": vfile,
                            "width": img.width,
                            "height": img.height,
                        }
                    )
                finally:
                    if img is not None:
                        img.close()
                    if rgb_img is not None:
                        rgb_img.close()
                    if alpha_img is not None:
                        alpha_img.close()

            for v in variants:
                fp = ensure_within(out_dir, out_dir / v["file"])
                if not fp.is_file() or fp.stat().st_size == 0:
                    raise RuntimeError(f"Generated charart output missing or empty: {v['file']}")

            manifest: dict[str, Any] = {
                "schema_version": SCHEMA_VERSION,
                "generation": gen,
                "id": char_id,
                "safe_id": safe_id,
                "default_variant": variants[0]["key"],
                "variants": variants,
            }
            atomic_write_json(ensure_within(out_dir, out_dir / "manifest.json"), manifest)
        except Exception:
            _cleanup_written_paths(written_paths)
            raise

        _cleanup_stale_files(out_dir, {v["file"] for v in variants})

        return {
            "ok": True,
            "cached": False,
            "id": char_id,
            "safe_id": safe_id,
            "rel_base": rel_base,
            "manifest": manifest,
        }


# ---------------------------------------------------------------------------
# Subcommand 4: extract-homebg
# ---------------------------------------------------------------------------

def _is_homebg_cache_valid(out_dir: Path) -> dict[str, Any] | None:
    mf_path = out_dir / "manifest.json"
    if not mf_path.is_file():
        return None
    try:
        mf = json.loads(mf_path.read_text(encoding="utf-8"))
        if mf.get("schema_version") != SCHEMA_VERSION:
            return None
        fname = mf.get("file")
        if not isinstance(fname, str) or not fname:
            return None
        fp = ensure_within(out_dir, out_dir / fname)
        if not fp.is_file() or fp.stat().st_size == 0:
            return None
        return mf
    except Exception:
        return None


def _crop_sprite_image(sprite_obj: Any, fallback_tex: Any) -> PILImage.Image | None:
    """Extract exact sprite-rect image so 2px texture padding never creates a center seam."""
    if sprite_obj is not None:
        try:
            raw_img = sprite_obj.image
            rgb = raw_img.convert("RGB")
            if raw_img is not rgb:
                raw_img.close()
            return rgb
        except Exception:
            pass
    if fallback_tex is None:
        return None
    try:
        raw_fb = fallback_tex.image
        img = raw_fb.convert("RGB")
        if raw_fb is not img:
            raw_fb.close()
    except Exception:
        return None
    if sprite_obj is not None:
        try:
            r = sprite_obj.m_Rect
            w, h = int(round(r.width)), int(round(r.height))
            if 0 < w <= img.width and 0 < h <= img.height:
                # Unity origin is bottom-left; PIL origin is top-left
                left = max(0, int(round(r.x)))
                top = max(0, img.height - int(round(r.y)) - h)
                right = min(img.width, left + w)
                bottom = min(img.height, top + h)
                if right > left and bottom > top:
                    cropped = img.crop((left, top, right, bottom))
                    img.close()
                    return cropped
        except Exception:
            pass
    return img


def cmd_extract_homebg(
    game_dir_arg: str,
    cache_dir: Path,
    bg_id: str,
    force: bool = False,
) -> dict[str, Any]:
    safe_id = sanitize_id(bg_id)
    out_dir = ensure_within(cache_dir, cache_dir / "homebgs" / safe_id)

    if not force:
        cached_mf = _is_homebg_cache_valid(out_dir)
        if cached_mf is not None:
            return {
                "ok": True,
                "cached": True,
                "id": bg_id,
                "safe_id": safe_id,
                "rel_file": f"homebgs/{safe_id}/{cached_mf['file']}",
                "manifest": cached_mf,
            }

    with _asset_cache_lock(cache_dir, f"homebg:{safe_id}"):
        if not force:
            cached_mf = _is_homebg_cache_valid(out_dir)
            if cached_mf is not None:
                return {
                    "ok": True,
                    "cached": True,
                    "id": bg_id,
                    "safe_id": safe_id,
                    "rel_file": f"homebgs/{safe_id}/{cached_mf['file']}",
                    "manifest": cached_mf,
                }

        _, streaming, persistent = resolve_ab_roots(game_dir_arg)
        hb_bundles = scan_homebg_bundles(streaming, persistent)
        ab_path = hb_bundles.get(bg_id)
        if not ab_path or not ab_path.is_file():
            raise FileNotFoundError(f"Home background bundle not found: {bg_id}")

        UnityPy = _load_unitypy()
        env = UnityPy.load(str(ab_path))

        sprites: dict[str, Any] = {}
        textures: dict[str, Any] = {}
        for obj in env.objects:
            if obj.type.name == "Sprite":
                d = obj.read()
                if d.m_Name:
                    sprites[d.m_Name] = d
            elif obj.type.name == "Texture2D":
                d = obj.read()
                if d.m_Name:
                    prev = textures.get(d.m_Name)
                    if prev is None or (d.m_Width * d.m_Height > prev.m_Width * prev.m_Height):
                        textures[d.m_Name] = d

        # Primary Arknights layout: <bg_id>_left + <bg_id>_right (910x1024 each -> 1820x1024 HD)
        Image = _load_pil_image()
        left_key = f"{bg_id}_left"
        right_key = f"{bg_id}_right"
        final_img: PILImage.Image | None = None

        if (left_key in textures or left_key in sprites) and (
            right_key in textures or right_key in sprites
        ):
            left_img = _crop_sprite_image(sprites.get(left_key), textures.get(left_key))
            right_img = _crop_sprite_image(sprites.get(right_key), textures.get(right_key))
            try:
                if left_img is not None and right_img is not None:
                    target_h = min(left_img.height, right_img.height)
                    if left_img.height != target_h:
                        resized = left_img.resize(
                            (int(round(left_img.width * target_h / left_img.height)), target_h),
                            Image.Resampling.LANCZOS,
                        )
                        left_img.close()
                        left_img = resized
                    if right_img.height != target_h:
                        resized = right_img.resize(
                            (int(round(right_img.width * target_h / right_img.height)), target_h),
                            Image.Resampling.LANCZOS,
                        )
                        right_img.close()
                        right_img = resized
                    stitched = Image.new("RGB", (left_img.width + right_img.width, target_h))
                    stitched.paste(left_img, (0, 0))
                    stitched.paste(right_img, (left_img.width, 0))
                    final_img = stitched
            finally:
                if left_img is not None:
                    left_img.close()
                if right_img is not None:
                    right_img.close()

        if final_img is None:
            # Fallback: pick highest-resolution clean landscape Texture2D (skip masks/particles/icons)
            skip_tokens = (
                "mask",
                "alpha",
                "lizi",
                "ptc",
                "disturb",
                "flow",
                "ray",
                "shadow",
                "player",
                "light",
                "star",
            )
            cands = []
            for nm, t in textures.items():
                low = nm.lower()
                if any(tok in low for tok in skip_tokens):
                    continue
                if t.m_Width >= t.m_Height and t.m_Width >= 512:
                    cands.append((t.m_Width * t.m_Height, nm, t))
            if not cands:
                cands = [(t.m_Width * t.m_Height, nm, t) for nm, t in textures.items()]
            cands.sort(reverse=True)
            for _area, _nm, tex in cands:
                try:
                    raw_t = tex.image
                    conv = raw_t.convert("RGB")
                    if raw_t is not conv:
                        raw_t.close()
                    final_img = conv
                    break
                except Exception:
                    continue
            if final_img is None:
                raise RuntimeError(f"No usable background texture inside {ab_path.name}")

        gen = _new_generation_token()
        bg_filename = f"bg.{gen}.webp"
        rel_file = f"homebgs/{safe_id}/{bg_filename}"
        written_paths: list[Path] = []
        try:
            try:
                if final_img.width > 1920:
                    new_h = int(round(final_img.height * 1920 / final_img.width))
                    resized_bg = final_img.resize((1920, new_h), Image.Resampling.LANCZOS)
                    final_img.close()
                    final_img = resized_bg

                avg_luma = compute_avg_luma(final_img)
                suggested_glass = classify_glass_tone(avg_luma)
                bg_w, bg_h = final_img.width, final_img.height

                out_dir.mkdir(parents=True, exist_ok=True)
                webp_path = ensure_within(out_dir, out_dir / bg_filename)
                tmp_webp = webp_path.with_name(
                    f".{bg_filename}.tmp.{os.getpid()}.{uuid.uuid4().hex[:8]}.webp"
                )
                try:
                    final_img.save(tmp_webp, format="WEBP", quality=88, method=4)
                    os.replace(tmp_webp, webp_path)
                    written_paths.append(webp_path)
                finally:
                    if tmp_webp.exists():
                        tmp_webp.unlink(missing_ok=True)
            finally:
                final_img.close()

            if not webp_path.is_file() or webp_path.stat().st_size == 0:
                raise RuntimeError(f"Generated homebg output missing or empty: {bg_filename}")

            manifest: dict[str, Any] = {
                "schema_version": SCHEMA_VERSION,
                "generation": gen,
                "id": bg_id,
                "safe_id": safe_id,
                "file": bg_filename,
                "width": bg_w,
                "height": bg_h,
                "avg_luma": avg_luma,
                "suggested_glass": suggested_glass,
            }
            atomic_write_json(ensure_within(out_dir, out_dir / "manifest.json"), manifest)
        except Exception:
            _cleanup_written_paths(written_paths)
            raise

        _cleanup_stale_files(out_dir, {bg_filename})

        return {
            "ok": True,
            "cached": False,
            "id": bg_id,
            "safe_id": safe_id,
            "rel_file": rel_file,
            "manifest": manifest,
        }


# ---------------------------------------------------------------------------
# Subcommand 5: extract-voice
# ---------------------------------------------------------------------------

def _detect_audio_extension(sample_name: str, data: bytes) -> str:
    """Validate audio payload bytes and return a matching safe file extension."""
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WAVE":
        return ".wav"
    if len(data) >= 4 and data[:4] == b"OggS":
        return ".ogg"
    if len(data) >= 12 and data[4:8] == b"ftyp":
        return ".m4a"
    if len(data) >= 4 and data[:4] == b"fLaC":
        return ".flac"
    if len(data) >= 3 and data[:3] == b"ID3":
        return ".mp3"
    if len(data) >= 2 and data[0] == 0xFF and (data[1] & 0xE0) == 0xE0:
        return ".mp3"
    ext = Path(sample_name).suffix.lower()
    if ext in ALLOWED_AUDIO_EXTENSIONS:
        return ext
    raise ValueError(f"Unsupported or unrecognized audio sample format: {sample_name!r}")


def _load_charwords(excel_dir: Path | None, char_ids: list[str]) -> dict[str, dict[str, str]]:
    """Return `{ voiceId: { title, text } }` from `charword_table.json` with per-ID priority fallback."""
    if not excel_dir or not excel_dir.is_dir():
        return {}
    cwt = _read_json_optional(excel_dir / "charword_table.json")
    char_words = cwt.get("charWords") or {}
    by_word_key: dict[str, dict[str, dict[str, str]]] = {}
    by_char_id: dict[str, dict[str, dict[str, str]]] = {}
    target_set = set(char_ids)

    for entry in char_words.values():
        if not isinstance(entry, dict):
            continue
        vid = entry.get("voiceId") or ""
        if not vid:
            continue
        info = {
            "title": entry.get("voiceTitle") or vid,
            "text": entry.get("voiceText") or "",
        }
        wk = entry.get("wordKey") or ""
        cid = entry.get("charId") or ""
        if wk in target_set:
            by_word_key.setdefault(wk, {})[vid] = info
        if cid in target_set:
            by_char_id.setdefault(cid, {})[vid] = info

    merged: dict[str, dict[str, str]] = {}
    for target in char_ids:
        for table in (by_word_key, by_char_id):
            bucket = table.get(target)
            if not bucket:
                continue
            for vid, info in bucket.items():
                if vid not in merged:
                    merged[vid] = info
    return merged


def _is_voice_cache_valid(out_dir: Path) -> dict[str, Any] | None:
    mf_path = out_dir / "manifest.json"
    if not mf_path.is_file():
        return None
    try:
        mf = json.loads(mf_path.read_text(encoding="utf-8"))
        if mf.get("schema_version") != SCHEMA_VERSION:
            return None
        clips = mf.get("clips")
        if not isinstance(clips, list) or not clips:
            return None
        for c in clips:
            if not isinstance(c, dict):
                return None
            fname = c.get("file")
            if not isinstance(fname, str) or not fname:
                return None
            if Path(fname).suffix.lower() not in ALLOWED_AUDIO_EXTENSIONS:
                return None
            fp = ensure_within(out_dir, out_dir / fname)
            if not fp.is_file() or fp.stat().st_size == 0:
                return None
        return mf
    except Exception:
        return None


def cmd_extract_voice(
    game_dir_arg: str,
    cache_dir: Path,
    char_id: str,
    lang: str = "cn",
    excel_dir: Path | None = None,
    force: bool = False,
) -> dict[str, Any]:
    lang_clean = sanitize_id(lang.lower())
    safe_char = sanitize_id(char_id)
    folder = f"{safe_char}_{lang_clean}"
    rel_base = f"voices/{folder}/"
    out_dir = ensure_within(cache_dir, cache_dir / "voices" / folder)

    if not force:
        cached_mf = _is_voice_cache_valid(out_dir)
        if cached_mf is not None:
            return {
                "ok": True,
                "cached": True,
                "char_id": char_id,
                "lang": cached_mf.get("lang") or lang_clean,
                "requested_lang": lang_clean,
                "rel_base": rel_base,
                "manifest": cached_mf,
            }

    with _asset_cache_lock(cache_dir, f"voice:{folder}"):
        if not force:
            cached_mf = _is_voice_cache_valid(out_dir)
            if cached_mf is not None:
                return {
                    "ok": True,
                    "cached": True,
                    "char_id": char_id,
                    "lang": cached_mf.get("lang") or lang_clean,
                    "requested_lang": lang_clean,
                    "rel_base": rel_base,
                    "manifest": cached_mf,
                }

        _, streaming, persistent = resolve_ab_roots(game_dir_arg)
        voice_dirs = scan_voice_dirs(streaming, persistent)

        # Try requested language first; fall back to another installed voice lang if missing
        chosen_lang = lang_clean
        ab_path, source_char = find_voice_bundle(char_id, chosen_lang, voice_dirs)
        if ab_path is None:
            for alt_lang in ("cn", "jp", "en", "kr"):
                if alt_lang != chosen_lang and alt_lang in voice_dirs:
                    ab_path, source_char = find_voice_bundle(char_id, alt_lang, voice_dirs)
                    if ab_path is not None:
                        chosen_lang = alt_lang
                        break
        if ab_path is None:
            raise FileNotFoundError(
                f"Voice bundle not found for {char_id} (lang={lang_clean}); available langs: {sorted(voice_dirs.keys())}"
            )

        UnityPy = _load_unitypy()
        env = UnityPy.load(str(ab_path))

        audio_clips: dict[str, Any] = {}
        for obj in env.objects:
            if obj.type.name == "AudioClip":
                d = obj.read()
                if d.m_Name:
                    audio_clips[d.m_Name] = d

        if not audio_clips:
            raise RuntimeError(f"No AudioClip objects found inside {ab_path.name}")

        # Prioritize `source_char` so fallback audio receives subtitles matching the spoken operator,
        # falling back per missing voice ID to `char_id` / `base_char`.
        base_char = infer_char_id_from_dynchar(char_id)
        word_lookup_ids = []
        for x in (source_char, char_id, base_char):
            if x and x not in word_lookup_ids:
                word_lookup_ids.append(x)
        subtitles = _load_charwords(excel_dir, word_lookup_ids)

        # Pick curated interactive clips first, then fill up to 12 clips
        selected: list[tuple[str, str]] = []
        seen_keys: set[str] = set()
        for vid, kind in CURATED_VOICE_ORDER:
            if vid in audio_clips and vid not in seen_keys:
                selected.append((vid, kind))
                seen_keys.add(vid)
        if len(selected) < 12:
            for vid in sorted(audio_clips.keys()):
                if vid not in seen_keys:
                    selected.append((vid, "talk"))
                    seen_keys.add(vid)
                    if len(selected) >= 12:
                        break

        out_dir.mkdir(parents=True, exist_ok=True)
        gen = _new_generation_token()
        clips_meta: list[dict[str, Any]] = []
        written_paths: list[Path] = []
        decode_errors: list[str] = []

        try:
            for vid, kind in selected:
                clip = audio_clips[vid]
                try:
                    samples = clip.samples
                    if not samples:
                        continue
                    sample_name, audio_bytes = next(iter(samples.items()))
                    if not audio_bytes:
                        continue
                    audio_ext = _detect_audio_extension(str(sample_name), bytes(audio_bytes))
                except Exception as exc:
                    decode_errors.append(f"{vid}: {exc}")
                    continue

                safe_key = sanitize_variant_key(vid)
                clip_filename = f"{safe_key}.{gen}{audio_ext}"
                clip_path = ensure_within(out_dir, out_dir / clip_filename)
                atomic_write_bytes(clip_path, bytes(audio_bytes))
                written_paths.append(clip_path)
                sub = subtitles.get(vid) or {}
                clips_meta.append(
                    {
                        "key": safe_key,
                        "voice_id": vid,
                        "title": sub.get("title") or vid,
                        "text": sub.get("text") or "",
                        "file": clip_filename,
                        "mime": AUDIO_MIME_BY_EXT.get(audio_ext, "application/octet-stream"),
                        "kind": kind,
                        "duration": round(float(getattr(clip, "m_Length", 0.0) or 0.0), 2),
                    }
                )

            if not clips_meta:
                detail = f" ({'; '.join(decode_errors[:3])})" if decode_errors else ""
                raise RuntimeError(f"Failed to decode any AudioClip samples from {ab_path.name}{detail}")

            for c in clips_meta:
                fp = ensure_within(out_dir, out_dir / c["file"])
                if not fp.is_file() or fp.stat().st_size == 0:
                    raise RuntimeError(f"Generated voice output missing or empty: {c['file']}")

            manifest: dict[str, Any] = {
                "schema_version": SCHEMA_VERSION,
                "generation": gen,
                "char_id": char_id,
                "source_char_id": source_char,
                "lang": chosen_lang,
                "clips": clips_meta,
            }
            atomic_write_json(ensure_within(out_dir, out_dir / "manifest.json"), manifest)
        except Exception:
            _cleanup_written_paths(written_paths)
            raise

        _cleanup_stale_files(out_dir, {c["file"] for c in clips_meta})

        return {
            "ok": True,
            "cached": False,
            "char_id": char_id,
            "lang": chosen_lang,
            "requested_lang": lang_clean,
            "rel_base": rel_base,
            "manifest": manifest,
        }


# ---------------------------------------------------------------------------
# Subcommands 6 & 7: list-bgms & extract-bgm
# ---------------------------------------------------------------------------

MAX_BGM_CATALOG_ENTRIES = 200

ICONIC_BGM_LABELS: dict[str, str] = {
    "sys_title": "Rhodes Island · Title",
    "m_sys_title": "Rhodes Island · Title",
    "m_sys_void": "Rhodes Island · Lobby (Void)",
    "m_sys_loading": "Mission Loading",
    "m_sys_shop": "Closure's Store",
    "m_sys_tech": "Rhodes Tech",
    "m_sys_lab": "RIIC Base · Lab",
    "m_sys_science": "Rhodes Archive & Science",
    "m_sys_alive": "Alive Until Sunset",
    "m_sys_ddd": "D.D.D.",
    "m_sys_emperor": "Emperor",
    "m_sys_fesready": "Obsidian Festival Lobby",
    "m_sys_ccs0": "Contingency Contract #0 Lobby",
    "m_sys_museum": "Terra Museum Lobby",
    "m_bat_frostnova": "Battle · FrostNova",
    "m_bat_frostnovaevolution": "Battle · Winter's Scar",
    "m_bat_bldkgt": "Battle · Blood Knight",
    "m_bat_mudrock": "Battle · Mudrock",
}


def _find_child_dir_ci(parent: Path, target_lower: str) -> Path | None:
    if not parent.is_dir():
        return None
    try:
        for entry in parent.iterdir():
            if entry.is_dir() and entry.name.lower() == target_lower:
                return entry
    except OSError:
        return None
    return None


def resolve_streaming_bgm_roots(game_dir_arg: str) -> tuple[Path | None, Path | None]:
    """Resolve `(streaming_assets_guard_root, ab_windows_root)` from `--exe` or `--game-dir`."""
    if not game_dir_arg:
        return None, None
    p = Path(game_dir_arg)
    if p.is_file():
        p = p.parent
    if not p.exists() or not p.is_dir():
        return None, None

    # 1. Game root containing Arknights_Data or Arknights_Data itself
    ak_data = p if p.name.lower() == "arknights_data" else _find_child_dir_ci(p, "arknights_data")
    if ak_data is not None:
        sa_dir = _find_child_dir_ci(ak_data, "streamingassets")
        if sa_dir is not None:
            ab_dir = _find_child_dir_ci(sa_dir, "ab")
            win_dir = _find_child_dir_ci(ab_dir, "windows") if ab_dir is not None else None
            return sa_dir, win_dir
        return None, None

    # 2. Direct StreamingAssets path or descendant inside StreamingAssets
    parts_low = [part.lower() for part in p.parts]
    if "streamingassets" in parts_low:
        idx = parts_low.index("streamingassets")
        sa_dir = Path(*p.parts[: idx + 1])
        if p == sa_dir:
            ab_dir = _find_child_dir_ci(sa_dir, "ab")
            win_dir = _find_child_dir_ci(ab_dir, "windows") if ab_dir is not None else None
            return sa_dir, win_dir or sa_dir
        return sa_dir, p

    # 3. Direct AB/Windows or synthetic test AB root containing audio/music/bgm/arts/chararts
    try:
        if any(
            d.is_dir() and d.name.lower() in ("audio", "music", "bgm", "arts", "chararts")
            for d in p.iterdir()
        ):
            return p, p
    except OSError:
        pass

    return None, None


def _discover_music_dirs(ab_windows_root: Path) -> list[Path]:
    """Locate case-insensitive `audio` / `music` / `bgm` bundle directories under `AB/Windows`."""
    if not ab_windows_root.is_dir():
        return []

    found: list[Path] = []
    seen: set[Path] = set()
    skip_audio_subdirs = ("voice", "sfx", "autochess_skin_se", "custom_se", "persist_se")

    def _add(d: Path) -> None:
        res = d.resolve()
        if res not in seen:
            seen.add(res)
            found.append(d)

    try:
        top_dirs = sorted([d for d in ab_windows_root.iterdir() if d.is_dir()], key=lambda x: x.name.lower())
    except OSError:
        return []

    audio_roots: list[Path] = []
    for d in top_dirs:
        low = d.name.lower()
        if low in ("music", "bgm"):
            _add(d)
        elif low == "audio":
            audio_roots.append(d)

    for aroot in audio_roots:
        matched_under_audio = False
        queue: list[tuple[Path, int]] = [(aroot, 0)]
        while queue:
            cur, depth = queue.pop(0)
            try:
                children = sorted([c for c in cur.iterdir() if c.is_dir()], key=lambda x: x.name.lower())
            except OSError:
                continue
            for child in children:
                clow = child.name.lower()
                if clow.startswith(skip_audio_subdirs) or clow.endswith("_se"):
                    continue
                if clow in ("music", "bgm") or "music" in clow or "bgm" in clow:
                    _add(child)
                    matched_under_audio = True
                elif depth < 2:
                    queue.append((child, depth + 1))

        # Fallback if a flat audio/ directory holds music .ab bundles directly
        if not matched_under_audio:
            try:
                if any(
                    f.is_file()
                    and f.name.lower().endswith(".ab")
                    and f.name.lower().startswith(("m_sys_", "m_bat_", "m_avg_", "m_dia_", "sys_title", "bg_", "bgm_"))
                    for f in aroot.iterdir()
                ):
                    _add(aroot)
            except OSError:
                pass

    return found


def _titleize_bgm_slug(slug: str) -> str:
    cleaned = slug.replace("#", " ").replace("_", " ").replace("-", " ")
    cleaned = re.sub(r"([a-zA-Z])(\d+)", r"\1 \2", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned.title() if cleaned else "Track"


def _classify_bgm(raw_stem: str, rel_dirs_low: list[str]) -> str:
    """Classify a BGM bundle into `'lobby' | 'roguelike' | 'event' | 'battle'`."""
    low = raw_stem.lower()
    if "rglk" in low or "rogue" in low or any(d.startswith("rogue") for d in rel_dirs_low):
        return "roguelike"
    if low.startswith(("m_bat_", "bat_", "m_bat1_", "m_bat2_")):
        return "battle"
    if low.startswith(("sys_title", "m_sys_title", "bg_", "homebg_")):
        return "lobby"
    if (
        low.startswith(("m_sys_", "sys_"))
        and not any(d.startswith(("act", "sandbox")) for d in rel_dirs_low)
        and not re.match(r"^m_sys_act\d", low)
    ):
        return "lobby"
    return "event"


def _friendly_bgm_label(
    raw_stem: str,
    category: str,
    home_bgs_meta: dict[str, dict[str, Any]],
) -> str:
    low = raw_stem.lower()
    if low in ICONIC_BGM_LABELS:
        return ICONIC_BGM_LABELS[low]

    if raw_stem in home_bgs_meta:
        hb_name = home_bgs_meta[raw_stem].get("name")
        if hb_name and hb_name != raw_stem:
            return f"Lobby · {hb_name}"

    body = re.sub(r"^(m_sys_|m_bat1_|m_bat2_|m_bat_|m_avg_|m_dia_|homebg_|bgm_|bg_|sys_)", "", raw_stem, flags=re.IGNORECASE)

    m_rglk = re.match(r"^rglk(\d+)_?(.*)$", body, flags=re.IGNORECASE)
    if m_rglk:
        is_num = int(m_rglk.group(1)) + 1
        rest = _titleize_bgm_slug(m_rglk.group(2) or "Theme")
        return f"IS#{is_num} · {rest}"

    m_ccs = re.match(r"^ccs(\d+)_?(.*)$", body, flags=re.IGNORECASE)
    if m_ccs:
        cc_num = m_ccs.group(1)
        rest = _titleize_bgm_slug(m_ccs.group(2)) if m_ccs.group(2) else "Theme"
        return f"CC#{cc_num} · {rest}"

    cat_prefix = {
        "lobby": "Lobby",
        "roguelike": "Roguelike",
        "event": "Event",
        "battle": "Battle",
    }.get(category, "BGM")
    return f"{cat_prefix} · {_titleize_bgm_slug(body or raw_stem)}"


def _bgm_priority_key(raw_stem: str, category: str, rel_dirs_low: list[str], bgm_id: str) -> tuple[int, str]:
    low = raw_stem.lower()
    if low in ("sys_title", "m_sys_title", "m_sys_void") or low.startswith(("sys_title", "bg_", "homebg_")):
        tier = 0
    elif category == "lobby":
        tier = 1
    elif category == "roguelike" and low.startswith(("m_sys_", "sys_")):
        tier = 2
    elif category == "event" and low.startswith(("m_sys_", "sys_")):
        tier = 3
    elif category == "roguelike" and low.startswith(("m_bat", "bat_")):
        tier = 4
    elif category == "battle" and (
        "boss" in low
        or "frostnova" in low
        or "ccs" in low
        or any(d.startswith(("beta", "obt", "static")) for d in rel_dirs_low)
    ):
        tier = 5
    elif category == "battle":
        tier = 6
    else:
        tier = 7
    return (tier, bgm_id.lower())


def _load_homebg_names_optional(excel_dir: Path | None) -> dict[str, dict[str, Any]]:
    if not excel_dir or not excel_dir.is_dir():
        return {}
    dmt = _read_json_optional(excel_dir / "display_meta_table.json")
    out: dict[str, dict[str, Any]] = {}
    for item in dmt.get("homeBackgroundData", {}).get("homeBgDataList", []):
        if isinstance(item, dict) and item.get("bgId"):
            out[str(item["bgId"])] = {"name": item.get("bgName") or item["bgId"]}
    return out


def _scan_bgm_entries(
    streaming_guard_root: Path,
    ab_windows_root: Path,
    excel_dir: Path | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Path]]:
    """Scan all local BGM bundles without decompressing any UnityFS files.

    Returns `(sorted_entries, raw_path_by_id)` where `raw_path_by_id` preserves unvalidated
    symlink targets so `extract-bgm` can raise an explicit containment error if needed.
    """
    music_dirs = _discover_music_dirs(ab_windows_root)
    if not music_dirs:
        return [], {}

    home_bgs_meta = _load_homebg_names_optional(excel_dir)
    ab_files: list[Path] = []
    for mdir in music_dirs:
        if mdir == ab_windows_root or mdir.name.lower() == "audio":
            try:
                ab_files.extend(
                    f for f in mdir.iterdir() if (f.is_file() or f.is_symlink()) and f.name.lower().endswith(".ab")
                )
            except OSError:
                pass
        else:
            try:
                ab_files.extend(
                    f for f in mdir.rglob("*") if (f.is_file() or f.is_symlink()) and f.name.lower().endswith(".ab")
                )
            except OSError:
                pass

    ab_files.sort(key=lambda p: p.relative_to(ab_windows_root).as_posix().lower())

    entries_by_id: dict[str, tuple[tuple[int, str], dict[str, Any]]] = {}
    folder_by_id: dict[str, str] = {}
    raw_path_by_id: dict[str, Path] = {}

    for f in ab_files:
        raw_stem = f.name.split(".")[0].strip()
        if not raw_stem:
            continue
        low_stem = raw_stem.lower()
        if low_stem == "empty" or low_stem.endswith("_intro_voice"):
            continue
        try:
            sanitize_id(raw_stem)
        except ValueError:
            continue

        rel_posix = f.relative_to(ab_windows_root).as_posix()
        rel_parts = rel_posix.split("/")
        rel_dirs_low = [p.lower() for p in rel_parts[:-1]]
        parent_folder = "/".join(rel_dirs_low)

        cand_id = raw_stem
        if cand_id in folder_by_id and folder_by_id[cand_id] != parent_folder:
            folder_slug = re.sub(r"[^A-Za-z0-9_-]+", "_", rel_parts[-2] if len(rel_parts) >= 2 else "alt").strip("_")
            cand_id = f"{folder_slug}_{raw_stem}"
            try:
                sanitize_id(cand_id)
            except ValueError:
                continue

        raw_path_by_id[cand_id] = f

        try:
            resolved_f = ensure_within(streaming_guard_root, f)
            if not resolved_f.is_file():
                continue
        except ValueError:
            # Excluded from list-bgms; raw_path_by_id retains it so extract-bgm rejects traversal symlinks explicitly
            continue

        category = _classify_bgm(raw_stem, rel_dirs_low)
        friendly_name = _friendly_bgm_label(raw_stem, category, home_bgs_meta)
        prio = _bgm_priority_key(raw_stem, category, rel_dirs_low, cand_id)

        folder_by_id[cand_id] = parent_folder
        entries_by_id[cand_id] = (
            prio,
            {
                "id": cand_id,
                "name": friendly_name,
                "category": category,
                "bundle_rel": rel_posix,
            },
        )

    ranked = sorted(entries_by_id.values(), key=lambda item: item[0])
    return [item[1] for item in ranked], raw_path_by_id


def cmd_list_bgms(
    game_dir_arg: str,
    excel_dir: Path | None = None,
    limit: int = MAX_BGM_CATALOG_ENTRIES,
) -> dict[str, Any]:
    streaming_guard_root, ab_windows_root = resolve_streaming_bgm_roots(game_dir_arg)
    if not streaming_guard_root or not ab_windows_root:
        return {"ok": True, "count": 0, "bgms": []}

    entries, _raw_paths = _scan_bgm_entries(streaming_guard_root, ab_windows_root, excel_dir=excel_dir)
    capped = entries[: max(0, limit)]
    return {
        "ok": True,
        "count": len(capped),
        "bgms": capped,
    }


def _is_bgm_cache_valid(out_dir: Path) -> dict[str, Any] | None:
    mf_path = out_dir / "manifest.json"
    if not mf_path.is_file():
        return None
    try:
        mf = json.loads(mf_path.read_text(encoding="utf-8"))
        if mf.get("schema") != SCHEMA_VERSION or mf.get("kind") != "bgm":
            return None
        audio_file = mf.get("audio_file")
        mime = mf.get("mime")
        if (
            not isinstance(audio_file, str)
            or not audio_file
            or "/" in audio_file
            or "\\" in audio_file
            or not isinstance(mime, str)
            or not mime
        ):
            return None
        if Path(audio_file).suffix.lower() not in ALLOWED_AUDIO_EXTENSIONS:
            return None
        fp = ensure_within(out_dir, out_dir / audio_file)
        if not fp.is_file() or fp.stat().st_size == 0:
            return None
        return mf
    except Exception:
        return None


def _score_bgm_clip(clip_name: str, duration: float, bgm_id: str) -> tuple[int, float, str]:
    low = clip_name.lower()
    target_low = bgm_id.lower()
    if low.endswith(("_loop", "_autoloop", "_full")):
        tier = 4
    elif low == target_low:
        tier = 3
    elif "loop" in low:
        tier = 2
    elif low.endswith("_intro") or "intro" in low:
        tier = 1
    else:
        tier = 0
    return (tier, duration, clip_name)


def cmd_extract_bgm(
    game_dir_arg: str,
    cache_dir: Path,
    bgm_id: str,
    excel_dir: Path | None = None,
    force: bool = False,
) -> dict[str, Any]:
    safe_id = sanitize_id(bgm_id)
    out_dir = ensure_within(cache_dir, cache_dir / "bgms" / safe_id)

    if not force:
        cached_mf = _is_bgm_cache_valid(out_dir)
        if cached_mf is not None:
            audio_file = cached_mf["audio_file"]
            return {
                "ok": True,
                "cached": True,
                "id": cached_mf.get("id") or bgm_id,
                "safe_id": safe_id,
                "name": cached_mf.get("name") or bgm_id,
                "audio_file": audio_file,
                "mime": cached_mf["mime"],
                "url_path": f"/cache/bgms/{safe_id}/{audio_file}",
            }

    with _asset_cache_lock(cache_dir, f"bgm:{safe_id}"):
        if not force:
            cached_mf = _is_bgm_cache_valid(out_dir)
            if cached_mf is not None:
                audio_file = cached_mf["audio_file"]
                return {
                    "ok": True,
                    "cached": True,
                    "id": cached_mf.get("id") or bgm_id,
                    "safe_id": safe_id,
                    "name": cached_mf.get("name") or bgm_id,
                    "audio_file": audio_file,
                    "mime": cached_mf["mime"],
                    "url_path": f"/cache/bgms/{safe_id}/{audio_file}",
                }

        streaming_guard_root, ab_windows_root = resolve_streaming_bgm_roots(game_dir_arg)
        if not streaming_guard_root or not ab_windows_root:
            raise FileNotFoundError(f"StreamingAssets/AB/Windows not found for: {game_dir_arg}")

        entries, raw_paths = _scan_bgm_entries(streaming_guard_root, ab_windows_root, excel_dir=excel_dir)
        entry_by_id = {e["id"]: e for e in entries}
        entry_by_low = {e["id"].lower(): e for e in entries}

        raw_cand = raw_paths.get(bgm_id)
        if raw_cand is None:
            for k, v in raw_paths.items():
                if k.lower() == bgm_id.lower():
                    raw_cand = v
                    break

        if raw_cand is None:
            raise FileNotFoundError(f"BGM bundle not found: {bgm_id}")

        # Strictly enforce that the resolved bundle stays inside StreamingAssets
        ab_path = ensure_within(streaming_guard_root, raw_cand)
        if not ab_path.is_file():
            raise FileNotFoundError(f"BGM bundle file missing: {bgm_id}")

        matched_entry = entry_by_id.get(bgm_id) or entry_by_low.get(bgm_id.lower())
        canonical_id = matched_entry["id"] if matched_entry else bgm_id
        friendly_name = matched_entry["name"] if matched_entry else _friendly_bgm_label(bgm_id, "lobby", {})

        UnityPy = _load_unitypy()
        env = UnityPy.load(str(ab_path))

        clip_candidates: list[tuple[tuple[int, float, str], Any]] = []
        for obj in env.objects:
            if obj.type.name == "AudioClip":
                d = obj.read()
                cname = getattr(d, "m_Name", "") or ""
                clen = float(getattr(d, "m_Length", 0.0) or 0.0)
                clip_candidates.append((_score_bgm_clip(cname, clen, canonical_id), d))

        if not clip_candidates:
            raise RuntimeError(f"No AudioClip objects found inside {ab_path.name}")

        clip_candidates.sort(key=lambda item: item[0], reverse=True)

        chosen_bytes: bytes | None = None
        chosen_ext: str | None = None
        decode_errors: list[str] = []
        for (_score, clip) in clip_candidates:
            cname = getattr(clip, "m_Name", "") or "track"
            try:
                samples = clip.samples
                if not samples:
                    continue
                sample_name, raw_audio = next(iter(samples.items()))
                if not raw_audio:
                    continue
                payload = bytes(raw_audio)
                ext = _detect_audio_extension(str(sample_name), payload)
                chosen_bytes = payload
                chosen_ext = ext
                break
            except Exception as exc:
                decode_errors.append(f"{cname}: {exc}")

        if chosen_bytes is None or chosen_ext is None:
            detail = f" ({'; '.join(decode_errors[:3])})" if decode_errors else ""
            raise RuntimeError(f"Failed to decode any AudioClip samples from {ab_path.name}{detail}")

        out_dir.mkdir(parents=True, exist_ok=True)
        gen = _new_generation_token()
        audio_file = f"track.{gen}{chosen_ext}"
        mime = AUDIO_MIME_BY_EXT.get(chosen_ext, "application/octet-stream")
        written_paths: list[Path] = []

        try:
            track_path = ensure_within(out_dir, out_dir / audio_file)
            atomic_write_bytes(track_path, chosen_bytes)
            written_paths.append(track_path)

            if not track_path.is_file() or track_path.stat().st_size == 0:
                raise RuntimeError(f"Generated BGM output missing or empty: {audio_file}")

            manifest: dict[str, Any] = {
                "schema": SCHEMA_VERSION,
                "kind": "bgm",
                "id": canonical_id,
                "safe_id": safe_id,
                "name": friendly_name,
                "audio_file": audio_file,
                "mime": mime,
            }
            atomic_write_json(ensure_within(out_dir, out_dir / "manifest.json"), manifest)
        except Exception:
            _cleanup_written_paths(written_paths)
            raise

        _cleanup_stale_files(out_dir, {audio_file})

        return {
            "ok": True,
            "cached": False,
            "id": canonical_id,
            "safe_id": safe_id,
            "name": friendly_name,
            "audio_file": audio_file,
            "mime": mime,
            "url_path": f"/cache/bgms/{safe_id}/{audio_file}",
        }


# ---------------------------------------------------------------------------
# CLI Entrypoint
# ---------------------------------------------------------------------------

def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Zero-Config Local Arknights Asset Extractor"
    )
    sub = parser.add_subparsers(dest="command", required=True)

    def add_common(p: argparse.ArgumentParser) -> None:
        p.add_argument("--game-dir", required=True, help="Arknights.exe, game dir, or AB root")
        p.add_argument("--cache-dir", required=True, help="Local extracted asset cache dir")
        p.add_argument("--excel-dir", default=None, help="Optional ak-server/res/excel dir")

    p_cat = sub.add_parser("catalog", help="Scan available local official Arknights assets")
    add_common(p_cat)

    p_dyn = sub.add_parser("extract-dynchar", help="Extract Spine dynamic character")
    add_common(p_dyn)
    p_dyn.add_argument("--id", required=True, help="Dynamic character ID")
    p_dyn.add_argument("--force", action="store_true", help="Bypass cache and re-extract")

    p_art = sub.add_parser("extract-charart", help="Extract static HD character illustrations")
    add_common(p_art)
    p_art.add_argument("--id", required=True, help="Character ID (e.g. char_1037_amiya3)")
    p_art.add_argument("--force", action="store_true", help="Bypass cache and re-extract")

    p_bg = sub.add_parser("extract-homebg", help="Extract official home lobby background")
    add_common(p_bg)
    p_bg.add_argument("--id", required=True, help="Home background ID (e.g. bg_lonetrail_1)")
    p_bg.add_argument("--force", action="store_true", help="Bypass cache and re-extract")

    p_vox = sub.add_parser("extract-voice", help="Extract curated operator voice clips (.wav)")
    add_common(p_vox)
    p_vox.add_argument("--char-id", required=True, help="Character ID")
    p_vox.add_argument("--lang", default="cn", help="Voice language (cn, jp, en, kr)")
    p_vox.add_argument("--force", action="store_true", help="Bypass cache and re-extract")

    p_lbgm = sub.add_parser("list-bgms", help="List available official local Arknights BGM bundles")
    p_lbgm.add_argument("--exe", default=None, help="Path to Arknights.exe")
    p_lbgm.add_argument("--game-dir", default=None, help="Path to Arknights game dir or AB root")
    p_lbgm.add_argument("--cache-dir", default=None, help="Optional local extracted asset cache dir")
    p_lbgm.add_argument("--excel-dir", default=None, help="Optional ak-server/res/excel dir")
    p_lbgm.add_argument("--limit", type=int, default=MAX_BGM_CATALOG_ENTRIES, help="Max entries to return")

    p_ebgm = sub.add_parser("extract-bgm", help="Extract an official Arknights BGM AudioClip")
    p_ebgm.add_argument("--exe", default=None, help="Path to Arknights.exe")
    p_ebgm.add_argument("--game-dir", default=None, help="Path to Arknights game dir or AB root")
    p_ebgm.add_argument("--id", required=True, help="BGM ID from list-bgms")
    p_ebgm.add_argument("--cache-dir", required=True, help="Local extracted asset cache dir")
    p_ebgm.add_argument("--excel-dir", default=None, help="Optional ak-server/res/excel dir")
    p_ebgm.add_argument("--force", action="store_true", help="Bypass cache and re-extract")

    return parser


def main(argv: list[str] | None = None) -> int:
    # Force UTF-8 stdout/stderr on Windows
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")

    parser = build_parser()
    args = parser.parse_args(argv)
    cache_dir = Path(args.cache_dir) if getattr(args, "cache_dir", None) else None
    excel_dir = Path(args.excel_dir) if args.excel_dir else default_excel_dir()

    try:
        if args.command == "catalog":
            assert cache_dir is not None
            result = cmd_catalog(args.game_dir, cache_dir, excel_dir)
        elif args.command == "extract-dynchar":
            assert cache_dir is not None
            result = cmd_extract_dynchar(args.game_dir, cache_dir, args.id, force=args.force)
        elif args.command == "extract-charart":
            assert cache_dir is not None
            result = cmd_extract_charart(args.game_dir, cache_dir, args.id, force=args.force)
        elif args.command == "extract-homebg":
            assert cache_dir is not None
            result = cmd_extract_homebg(args.game_dir, cache_dir, args.id, force=args.force)
        elif args.command == "extract-voice":
            assert cache_dir is not None
            result = cmd_extract_voice(
                args.game_dir,
                cache_dir,
                args.char_id,
                lang=args.lang,
                excel_dir=excel_dir,
                force=args.force,
            )
        elif args.command == "list-bgms":
            target_game = args.game_dir or args.exe
            if not target_game:
                raise ValueError("Pass --exe or --game-dir for list-bgms")
            result = cmd_list_bgms(target_game, excel_dir=excel_dir, limit=args.limit)
        elif args.command == "extract-bgm":
            assert cache_dir is not None
            target_game = args.game_dir or args.exe
            if not target_game:
                raise ValueError("Pass --exe or --game-dir for extract-bgm")
            result = cmd_extract_bgm(
                target_game,
                cache_dir,
                args.id,
                excel_dir=excel_dir,
                force=args.force,
            )
        else:
            raise ValueError(f"Unknown command: {args.command}")

        print(json.dumps(result, ensure_ascii=False))
        return 0
    except Exception as exc:
        traceback.print_exc(file=sys.stderr)
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
