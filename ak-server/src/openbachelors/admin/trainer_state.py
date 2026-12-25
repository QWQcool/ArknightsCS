"""Shared battle trainer state synchronized between Web GM and C++ ak_mod.dll."""

from __future__ import annotations

from copy import deepcopy
import json
import os
from pathlib import Path
import threading
import time
from typing import Any
from uuid import uuid4

TRAINER_STATE_FILE = Path("save/trainer_state.json")

BOOL_FIELDS: tuple[str, ...] = (
    "zero_cost",
    "zero_deploy_cnt",
    "deploy_everywhere",
    "zero_cooldown",
    "unlimited_token",
    "no_sp",
    "withdraw_everything",
    "heal_everyone",
    "unlimited_ammo",
    "instant_kill",
    "god_mode",
    "pause_deploy",
    "global_range",
    "anti_air",
    "true_aoe",
    "no_ban_card",
    "allow_dup_char",
    "auto_skill",
    "vision",
)

DEFAULT_TRAINER_STATE: dict[str, Any] = {
    "revision": 1,
    "zero_cost": False,
    "zero_deploy_cnt": False,
    "deploy_everywhere": False,
    "zero_cooldown": False,
    "unlimited_token": False,
    "no_sp": False,
    "withdraw_everything": False,
    "heal_everyone": False,
    "unlimited_ammo": False,
    "instant_kill": False,
    "god_mode": False,
    "damage_mult": 1.0,
    "speed_mult": 1.0,
    "pause_deploy": True,
    "global_range": False,
    "anti_air": False,
    "true_aoe": False,
    "no_ban_card": False,
    "allow_dup_char": False,
    "auto_skill": False,
    "vision": True,
    "pending_commands": [],
}

# Toggles that count as active battle cheats when enabled (non-default)
CHEAT_TOGGLE_FIELDS: tuple[str, ...] = tuple(
    f for f in BOOL_FIELDS if DEFAULT_TRAINER_STATE[f] is False
)

MAX_PENDING_COMMANDS = 50


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(f"{path.suffix}.{uuid4().hex[:8]}.tmp")
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    os.replace(tmp_path, path)


class TrainerStateStore:
    def __init__(self, state_path: Path | None = None):
        self._lock = threading.Lock()
        self._path: Path = state_path or TRAINER_STATE_FILE
        self._state: dict[str, Any] | None = None

    def set_path(self, state_path: Path) -> None:
        with self._lock:
            self._path = state_path
            self._state = None

    def _ensure_loaded_locked(self) -> dict[str, Any]:
        if self._state is not None:
            return self._state

        state = deepcopy(DEFAULT_TRAINER_STATE)
        if self._path.is_file():
            try:
                with open(self._path, "r", encoding="utf-8") as f:
                    loaded = json.load(f)
                if isinstance(loaded, dict):
                    for key in BOOL_FIELDS:
                        if key in loaded:
                            state[key] = bool(loaded[key])
                    if "damage_mult" in loaded:
                        state["damage_mult"] = self._clamp_float(
                            loaded["damage_mult"], 0.1, 1000.0, 1.0
                        )
                    if "speed_mult" in loaded:
                        state["speed_mult"] = self._clamp_float(
                            loaded["speed_mult"], 0.1, 20.0, 1.0
                        )
                    if "revision" in loaded:
                        state["revision"] = max(1, int(loaded["revision"]))
                    if isinstance(loaded.get("pending_commands"), list):
                        state["pending_commands"] = [
                            c for c in loaded["pending_commands"] if isinstance(c, dict)
                        ][-MAX_PENDING_COMMANDS:]
            except Exception:
                pass
        self._state = state
        return self._state

    @staticmethod
    def _clamp_float(val: Any, lo: float, hi: float, default: float) -> float:
        try:
            f = float(val)
        except (TypeError, ValueError):
            return default
        if f != f:  # NaN
            return default
        return round(max(lo, min(hi, f)), 4)

    def _persist_locked(self) -> None:
        if self._state is not None:
            _atomic_write_json(self._path, self._state)

    def get_state(self) -> dict[str, Any]:
        with self._lock:
            return deepcopy(self._ensure_loaded_locked())

    def enabled_count(self) -> int:
        with self._lock:
            st = self._ensure_loaded_locked()
            count = sum(1 for k in CHEAT_TOGGLE_FIELDS if st.get(k) is True)
            if abs(float(st.get("damage_mult", 1.0)) - 1.0) > 1e-6:
                count += 1
            if abs(float(st.get("speed_mult", 1.0)) - 1.0) > 1e-6:
                count += 1
            return count

    def update_state(self, patch: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            st = self._ensure_loaded_locked()

            if patch.get("reset"):
                rev = int(st.get("revision", 1))
                pending = list(st.get("pending_commands") or [])
                st.clear()
                st.update(deepcopy(DEFAULT_TRAINER_STATE))
                st["revision"] = rev
                st["pending_commands"] = pending

            for key in BOOL_FIELDS:
                if key in patch and patch[key] is not None:
                    st[key] = bool(patch[key])

            if "damage_mult" in patch and patch["damage_mult"] is not None:
                st["damage_mult"] = self._clamp_float(
                    patch["damage_mult"], 0.1, 1000.0, 1.0
                )

            if "speed_mult" in patch and patch["speed_mult"] is not None:
                st["speed_mult"] = self._clamp_float(
                    patch["speed_mult"], 0.1, 20.0, 1.0
                )

            cmd = patch.get("command")
            if isinstance(cmd, str) and cmd.strip():
                cmd_obj: dict[str, Any] = {
                    "id": f"cmd_{uuid4().hex[:12]}",
                    "command": cmd.strip(),
                    "ts": int(time.time()),
                }
                if isinstance(patch.get("command_payload"), dict):
                    cmd_obj["payload"] = patch["command_payload"]
                pending = list(st.get("pending_commands") or [])
                pending.append(cmd_obj)
                if len(pending) > MAX_PENDING_COMMANDS:
                    pending = pending[-MAX_PENDING_COMMANDS:]
                st["pending_commands"] = pending

            st["revision"] = int(st.get("revision", 1)) + 1
            self._persist_locked()
            return deepcopy(st)

    def ack_commands(self, command_ids: list[str]) -> dict[str, Any]:
        ack_set = {str(cid) for cid in command_ids if cid}
        with self._lock:
            st = self._ensure_loaded_locked()
            before = list(st.get("pending_commands") or [])
            after = [c for c in before if str(c.get("id", "")) not in ack_set]
            acked = len(before) - len(after)
            if acked > 0:
                st["pending_commands"] = after
                st["revision"] = int(st.get("revision", 1)) + 1
                self._persist_locked()
            return {
                "ok": True,
                "acked": acked,
                "remaining": len(after),
                "state": deepcopy(st),
            }


trainer_state_store = TrainerStateStore()
