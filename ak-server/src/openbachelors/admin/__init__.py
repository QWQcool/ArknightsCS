"""Port-isolated Admin & Web GM package for OpenBachelorS (ak-server)."""

from __future__ import annotations

from importlib import import_module
from typing import Any

_LAZY_EXPORTS: dict[str, tuple[str, str]] = {
    "delete_snapshot": (".snapshots", "delete_snapshot"),
    "get_special_ops_catalog": (".special_ops", "get_special_ops_catalog"),
    "infer_player_id": (".snapshots", "infer_player_id"),
    "list_snapshots": (".snapshots", "list_snapshots"),
    "maybe_auto_snapshot": (".snapshots", "maybe_auto_snapshot"),
    "replace_overlay_dict": (".snapshots", "replace_overlay_dict"),
    "restore_snapshot": (".snapshots", "restore_snapshot"),
    "save_snapshot": (".snapshots", "save_snapshot"),
    "trainer_state_store": (".trainer_state", "trainer_state_store"),
}

__all__ = sorted(_LAZY_EXPORTS.keys())


def __getattr__(name: str) -> Any:
    if name in _LAZY_EXPORTS:
        mod_name, attr_name = _LAZY_EXPORTS[name]
        mod = import_module(mod_name, __name__)
        val = getattr(mod, attr_name)
        globals()[name] = val
        return val
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


def __dir__() -> list[str]:
    return sorted(set(globals().keys()) | set(__all__))
