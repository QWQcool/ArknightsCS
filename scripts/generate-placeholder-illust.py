# -*- coding: utf-8 -*-
"""Deterministically generate a 1024x1024 transparent RGBA placeholder illustration PNG.

Uses only the Python standard library (struct, zlib, math).
Output: assets/custom_illusts/_placeholder.png
"""
from __future__ import annotations

import math
import struct
import zlib
from pathlib import Path

WIDTH = 1024
HEIGHT = 1024
OUTPUT = Path(__file__).resolve().parent.parent / "assets" / "custom_illusts" / "_placeholder.png"

# Minimalist 5x7 uppercase bitmap font
FONT_5X7: dict[str, tuple[str, ...]] = {
    "A": (".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"),
    "B": ("####.", "#...#", "#...#", "####.", "#...#", "#...#", "####."),
    "C": (".####", "#....", "#....", "#....", "#....", "#....", ".####"),
    "D": ("####.", "#...#", "#...#", "#...#", "#...#", "#...#", "####."),
    "E": ("#####", "#....", "#....", "####.", "#....", "#....", "#####"),
    "F": ("#####", "#....", "#....", "####.", "#....", "#....", "#...."),
    "G": (".####", "#....", "#....", "#..##", "#...#", "#...#", ".###."),
    "H": ("#...#", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"),
    "I": (".###.", "..#..", "..#..", "..#..", "..#..", "..#..", ".###."),
    "J": ("..###", "...#.", "...#.", "...#.", "#..#.", "#..#.", ".##.."),
    "K": ("#...#", "#..#.", "#.#..", "##...", "#.#..", "#..#.", "#...#"),
    "L": ("#....", "#....", "#....", "#....", "#....", "#....", "#####"),
    "M": ("#...#", "##.##", "#.#.#", "#.#.#", "#...#", "#...#", "#...#"),
    "N": ("#...#", "##..#", "#.#.#", "#..##", "#...#", "#...#", "#...#"),
    "O": (".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."),
    "P": ("####.", "#...#", "#...#", "####.", "#....", "#....", "#...."),
    "Q": (".###.", "#...#", "#...#", "#...#", "#.#.#", "#..#.", ".##.#"),
    "R": ("####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"),
    "S": (".####", "#....", "#....", ".###.", "....#", "....#", "####."),
    "T": ("#####", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."),
    "U": ("#...#", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."),
    "V": ("#...#", "#...#", "#...#", "#...#", "#...#", ".#.#.", "..#.."),
    "W": ("#...#", "#...#", "#...#", "#.#.#", "#.#.#", "##.##", "#...#"),
    "X": ("#...#", "#...#", ".#.#.", "..#..", ".#.#.", "#...#", "#...#"),
    "Y": ("#...#", "#...#", ".#.#.", "..#..", "..#..", "..#..", "..#.."),
    "Z": ("#####", "....#", "...#.", "..#..", ".#...", "#....", "#####"),
    "0": (".###.", "#..##", "#.#.#", "#.#.#", "#.#.#", "##..#", ".###."),
    "1": ("..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."),
    "2": (".###.", "#...#", "....#", "..##.", ".#...", "#....", "#####"),
    "3": (".###.", "#...#", "....#", "..##.", "....#", "#...#", ".###."),
    "4": ("...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."),
    "5": ("#####", "#....", "####.", "....#", "....#", "#...#", ".###."),
    "6": (".###.", "#....", "####.", "#...#", "#...#", "#...#", ".###."),
    "7": ("#####", "....#", "...#.", "..#..", ".#...", ".#...", ".#..."),
    "8": (".###.", "#...#", "#...#", ".###.", "#...#", "#...#", ".###."),
    "9": (".###.", "#...#", "#...#", ".####", "....#", "...#.", ".##.."),
    " ": (".....", ".....", ".....", ".....", ".....", ".....", "....."),
    "/": ("....#", "...#.", "...#.", "..#..", ".#...", ".#...", "#...."),
    ":": (".....", "..#..", "..#..", ".....", "..#..", "..#..", "....."),
    ".": (".....", ".....", ".....", ".....", ".....", "..#..", "..#.."),
    "_": (".....", ".....", ".....", ".....", ".....", ".....", "#####"),
    "-": (".....", ".....", ".....", "#####", ".....", ".....", "....."),
    "|": ("..#..", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."),
    "<": ("...#.", "..#..", ".#...", "#....", ".#...", "..#..", "...#."),
    ">": (".#...", "..#..", "...#.", "....#", "...#.", "..#..", ".#..."),
}


def make_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def write_png_rgba(path: Path, width: int, height: int, buf: bytearray) -> None:
    stride = width * 4
    raw_rows = bytearray((stride + 1) * height)
    for y in range(height):
        dst_off = y * (stride + 1)
        raw_rows[dst_off] = 0  # filter type 0 (None)
        src_off = y * stride
        raw_rows[dst_off + 1 : dst_off + 1 + stride] = buf[src_off : src_off + stride]

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw_rows), level=9)
    png = b"\x89PNG\r\n\x1a\n" + make_chunk(b"IHDR", ihdr) + make_chunk(b"IDAT", idat) + make_chunk(b"IEND", b"")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(png)


def blend_pixel(buf: bytearray, x: int, y: int, r: int, g: int, b: int, a: int) -> None:
    if x < 0 or y < 0 or x >= WIDTH or y >= HEIGHT or a <= 0:
        return
    idx = (y * WIDTH + x) * 4
    sa = a / 255.0
    da = buf[idx + 3] / 255.0
    out_a = sa + da * (1.0 - sa)
    if out_a <= 0.0:
        return
    buf[idx] = int((r * sa + buf[idx] * da * (1.0 - sa)) / out_a)
    buf[idx + 1] = int((g * sa + buf[idx + 1] * da * (1.0 - sa)) / out_a)
    buf[idx + 2] = int((b * sa + buf[idx + 2] * da * (1.0 - sa)) / out_a)
    buf[idx + 3] = int(out_a * 255.0)


def fill_rect(buf: bytearray, x0: int, y0: int, x1: int, y1: int, color: tuple[int, int, int, int]) -> None:
    r, g, b, a = color
    x0 = max(0, x0)
    y0 = max(0, y0)
    x1 = min(WIDTH, x1)
    y1 = min(HEIGHT, y1)
    for y in range(y0, y1):
        for x in range(x0, x1):
            blend_pixel(buf, x, y, r, g, b, a)


def in_chamfer_rect(x: int, y: int, x0: int, y0: int, x1: int, y1: int, ch: int) -> bool:
    if x < x0 or x >= x1 or y < y0 or y >= y1:
        return False
    # Chamfer top-left and bottom-right corners for Rhodes-Island tactical silhouette
    if (x - x0) + (y - y0) < ch:
        return False
    if (x1 - 1 - x) + (y1 - 1 - y) < ch:
        return False
    return True


def draw_text_centered(
    buf: bytearray,
    text: str,
    cy: int,
    scale: int,
    color: tuple[int, int, int, int],
    tracking: int = 1,
) -> None:
    text = text.upper()
    char_w = 5 * scale
    gap = tracking * scale
    total_w = len(text) * char_w + max(0, len(text) - 1) * gap
    start_x = (WIDTH - total_w) // 2
    start_y = cy - (7 * scale) // 2
    r, g, b, a = color
    for ci, ch in enumerate(text):
        glyph = FONT_5X7.get(ch, FONT_5X7[" "])
        gx = start_x + ci * (char_w + gap)
        for ry, row in enumerate(glyph):
            for rx, px in enumerate(row):
                if px == "#":
                    fill_rect(
                        buf,
                        gx + rx * scale,
                        start_y + ry * scale,
                        gx + (rx + 1) * scale,
                        start_y + (ry + 1) * scale,
                        (r, g, b, a),
                    )


def draw_mecha_shield_emblem(buf: bytearray, cx: int, cy: int) -> None:
    # Subtle radial glow ring + hexagonal shield core
    for y in range(cy - 150, cy + 150):
        for x in range(cx - 150, cx + 150):
            dx = x - cx
            dy = y - cy
            dist = math.hypot(dx, dy)
            # Outer thin technical ring
            if 118 <= dist <= 122:
                blend_pixel(buf, x, y, 56, 189, 248, 170)
            elif 126 <= dist <= 134:
                angle = math.degrees(math.atan2(dy, dx))
                if abs(angle) % 45 < 16:
                    blend_pixel(buf, x, y, 245, 158, 11, 210)
            # Hexagonal inner plate
            hx = abs(dx)
            hy = abs(dy)
            hex_d = max(hx * 0.866025 + hy * 0.5, hy)
            if 78 <= hex_d <= 85:
                blend_pixel(buf, x, y, 56, 189, 248, 225)
            elif hex_d < 78:
                if 34 <= hex_d <= 44:
                    blend_pixel(buf, x, y, 226, 232, 240, 220)
                elif hex_d < 22:
                    blend_pixel(buf, x, y, 245, 158, 11, 240)
                else:
                    blend_pixel(buf, x, y, 28, 36, 48, 185)
    # Crosshair ticks
    fill_rect(buf, cx - 146, cy - 2, cx - 102, cy + 2, (56, 189, 248, 220))
    fill_rect(buf, cx + 102, cy - 2, cx + 146, cy + 2, (56, 189, 248, 220))
    fill_rect(buf, cx - 2, cy - 146, cx + 2, cy - 102, (56, 189, 248, 220))
    fill_rect(buf, cx - 2, cy + 102, cx + 2, cy + 146, (56, 189, 248, 220))


def generate() -> Path:
    buf = bytearray(WIDTH * HEIGHT * 4)

    # Centered chamfered dark slate panel (outer area stays fully transparent)
    x0, y0, x1, y1, ch = 172, 112, 852, 912, 54
    border_w = 3

    for y in range(y0 - 4, y1 + 4):
        for x in range(x0 - 4, x1 + 4):
            inside = in_chamfer_rect(x, y, x0, y0, x1, y1, ch)
            if not inside:
                continue
            inner = in_chamfer_rect(x, y, x0 + border_w, y0 + border_w, x1 - border_w, y1 - border_w, ch - 2)
            if not inner:
                blend_pixel(buf, x, y, 56, 189, 248, 210)
            else:
                # Dark slate body with subtle diagonal tactical stripe pattern
                diag = (x + y) % 36
                if diag < 2:
                    blend_pixel(buf, x, y, 32, 40, 52, 228)
                else:
                    blend_pixel(buf, x, y, 18, 22, 28, 222)

    # Top & bottom accent bars
    fill_rect(buf, x0 + ch + 18, y0 + 26, x1 - 36, y0 + 34, (56, 189, 248, 235))
    fill_rect(buf, x0 + ch + 18, y0 + 26, x0 + ch + 120, y0 + 34, (245, 158, 11, 255))
    fill_rect(buf, x0 + 36, y1 - 34, x1 - ch - 18, y1 - 28, (56, 189, 248, 180))
    fill_rect(buf, x1 - ch - 120, y1 - 34, x1 - ch - 18, y1 - 28, (245, 158, 11, 240))

    # Corner tactical brackets
    bk_len, bk_t = 36, 5
    cyan = (56, 189, 248, 255)
    amber = (245, 158, 11, 255)
    # Top-right bracket
    fill_rect(buf, x1 - bk_len, y0, x1, y0 + bk_t, amber)
    fill_rect(buf, x1 - bk_t, y0, x1, y0 + bk_len, amber)
    # Bottom-left bracket
    fill_rect(buf, x0, y1 - bk_t, x0 + bk_len, y1, amber)
    fill_rect(buf, x0, y1 - bk_len, x0 + bk_t, y1, amber)

    # Divider lines
    fill_rect(buf, x0 + 54, 246, x1 - 54, 248, (71, 85, 105, 180))
    fill_rect(buf, x0 + 54, 622, x1 - 54, 624, (71, 85, 105, 180))
    fill_rect(buf, x0 + 54, 792, x1 - 54, 794, (71, 85, 105, 160))

    # Hazard micro-ticks along side edges
    for i in range(6):
        ty = 310 + i * 48
        fill_rect(buf, x0 + 18, ty, x0 + 28, ty + 18, cyan if i % 2 == 0 else (71, 85, 105, 200))
        fill_rect(buf, x1 - 28, ty, x1 - 18, ty + 18, cyan if i % 2 == 1 else (71, 85, 105, 200))

    # Center emblem
    draw_mecha_shield_emblem(buf, WIDTH // 2, 434)

    # Typography
    draw_text_centered(buf, "ARKNIGHTS // FALLBACK", 198, scale=4, color=(56, 189, 248, 255), tracking=1)
    draw_text_centered(buf, "ILLUST PLACEHOLDER", 682, scale=5, color=(241, 245, 249, 255), tracking=1)
    draw_text_centered(buf, "DEFAULT: AMIYA", 748, scale=3, color=(245, 158, 11, 255), tracking=2)
    draw_text_centered(buf, "REPLACE WITH LOCAL PNG", 826, scale=2, color=(148, 163, 184, 240), tracking=2)
    draw_text_centered(buf, "ASSETS/CUSTOM_ILLUSTS", 856, scale=2, color=(100, 116, 139, 230), tracking=2)

    write_png_rgba(OUTPUT, WIDTH, HEIGHT, buf)
    return OUTPUT


if __name__ == "__main__":
    out = generate()
    print(f"Generated {out} ({out.stat().st_size} bytes)")
