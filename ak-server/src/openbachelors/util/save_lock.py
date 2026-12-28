"""Cross-process per-player save lock and atomic file write helpers (stdlib-only)."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager, contextmanager
import hashlib
import json
import os
from pathlib import Path
import sys
import threading
import time
from typing import Any, AsyncIterator, Iterator
import urllib.parse
from uuid import uuid4

from ..const.filepath import TMP_DIRPATH

if sys.platform == "win32":
    import msvcrt
else:
    import fcntl

SAVE_LOCK_DIR: Path | None = None
DEFAULT_LOCK_TIMEOUT: float = 15.0
LOCK_POLL_INTERVAL: float = 0.01

_GUARD = threading.Lock()
# Maps resolved lock file path -> (owner_token, depth, fd)
_HELD: dict[str, tuple[tuple[int, int | None], int, int]] = {}


def _resolve_lock_dir(lock_dir: Path | None = None) -> Path:
    if lock_dir is not None:
        return Path(lock_dir)
    if SAVE_LOCK_DIR is not None:
        return Path(SAVE_LOCK_DIR)
    return Path(TMP_DIRPATH) / "save_locks"


def _lock_file_path(player_key: str, lock_dir: Path | None = None) -> Path:
    raw = str(player_key or "_").strip() or "_"
    encoded = urllib.parse.quote(raw, safe="A-Za-z0-9._-")
    if len(encoded) > 80:
        digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]
        encoded = f"{encoded[:60]}_{digest}"
    return _resolve_lock_dir(lock_dir) / f"pl_{encoded}.lock"


def _current_owner() -> tuple[int, int | None]:
    tid = threading.get_ident()
    try:
        task = asyncio.current_task()
        task_id: int | None = id(task) if task is not None else None
    except RuntimeError:
        task_id = None
    return (tid, task_id)


def _try_acquire_fd(lock_path: Path) -> int | None:
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(lock_path), os.O_CREAT | os.O_RDWR, 0o600)
    try:
        if sys.platform == "win32":
            os.lseek(fd, 0, os.SEEK_SET)
            msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
        else:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return fd
    except OSError:
        try:
            os.close(fd)
        except OSError:
            pass
        return None


def _release_fd(fd: int) -> None:
    try:
        if sys.platform == "win32":
            os.lseek(fd, 0, os.SEEK_SET)
            msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
        else:
            fcntl.flock(fd, fcntl.LOCK_UN)
    except OSError:
        pass
    finally:
        try:
            os.close(fd)
        except OSError:
            pass


def _try_acquire(lock_path: Path, owner: tuple[int, int | None]) -> bool:
    path_key = str(lock_path.resolve())
    with _GUARD:
        existing = _HELD.get(path_key)
        if existing is not None:
            held_owner, depth, fd = existing
            if held_owner == owner:
                _HELD[path_key] = (held_owner, depth + 1, fd)
                return True
            return False
        fd = _try_acquire_fd(lock_path)
        if fd is None:
            return False
        _HELD[path_key] = (owner, 1, fd)
        return True


def _release(lock_path: Path, owner: tuple[int, int | None]) -> None:
    path_key = str(lock_path.resolve())
    fd_to_close: int | None = None
    with _GUARD:
        existing = _HELD.get(path_key)
        if existing is None:
            return
        held_owner, depth, fd = existing
        if held_owner != owner:
            return
        if depth > 1:
            _HELD[path_key] = (held_owner, depth - 1, fd)
        else:
            del _HELD[path_key]
            fd_to_close = fd
    if fd_to_close is not None:
        _release_fd(fd_to_close)


@contextmanager
def player_save_lock(
    player_key: str,
    timeout: float = DEFAULT_LOCK_TIMEOUT,
    lock_dir: Path | None = None,
) -> Iterator[Path]:
    """Acquire an exclusive cross-process (and re-entrant per-owner) lock for a player save."""
    lock_path = _lock_file_path(player_key, lock_dir=lock_dir)
    owner = _current_owner()
    deadline = time.monotonic() + max(0.0, float(timeout))
    while True:
        if _try_acquire(lock_path, owner):
            break
        if time.monotonic() >= deadline:
            raise TimeoutError(
                f"Timed out after {timeout:.2f}s waiting for player save lock '{player_key}'"
            )
        time.sleep(LOCK_POLL_INTERVAL)
    try:
        yield lock_path
    finally:
        _release(lock_path, owner)


@asynccontextmanager
async def async_player_save_lock(
    player_key: str,
    timeout: float = DEFAULT_LOCK_TIMEOUT,
    lock_dir: Path | None = None,
) -> AsyncIterator[Path]:
    """Async exclusive cross-process (and re-entrant per-task) lock for a player save."""
    lock_path = _lock_file_path(player_key, lock_dir=lock_dir)
    owner = _current_owner()
    deadline = time.monotonic() + max(0.0, float(timeout))
    while True:
        if _try_acquire(lock_path, owner):
            break
        if time.monotonic() >= deadline:
            raise TimeoutError(
                f"Timed out after {timeout:.2f}s waiting for player save lock '{player_key}'"
            )
        await asyncio.sleep(LOCK_POLL_INTERVAL)
    try:
        yield lock_path
    finally:
        _release(lock_path, owner)


def atomic_write_text(filepath: str | Path, text: str) -> int:
    """Atomically write UTF-8 text via sibling temp file, fsync, and os.replace."""
    target = Path(filepath)
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = target.parent / f".{target.name}.{uuid4().hex[:8]}.tmp"
    try:
        with open(tmp_path, "w", encoding="utf-8") as f:
            written = f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_path, target)
        return written
    except BaseException:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def atomic_write_json(
    filepath: str | Path,
    obj: Any,
    *,
    indent: int | None = 4,
    ensure_ascii: bool = False,
    allow_nan: bool = True,
) -> int:
    """Atomically serialize and write JSON via sibling temp file, fsync, and os.replace."""
    serialized = json.dumps(
        obj,
        indent=indent,
        ensure_ascii=ensure_ascii,
        allow_nan=allow_nan,
    )
    return atomic_write_text(filepath, serialized)
