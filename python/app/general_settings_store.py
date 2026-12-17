"""Persist ``/api/v1/settings/general`` fields under ``user_root``.

Sidecar ``AppConfig`` is process-memory only. Without this store, toggling
``agent_safety_confirmation_enabled`` (and sibling general fields) is lost when
the app restarts and the sidecar boots with defaults again.
"""

from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any

from app.agent.services.card_timeouts import normalize_untimed_categories
from app.config import config

logger = logging.getLogger(__name__)

GENERAL_SETTINGS_FILENAME = "general_settings.json"

_PERSISTED_KEYS = (
    "max_iterations",
    "agent_safety_confirmation_enabled",
    "approval_timeout_seconds",
    "untimed_card_categories",
    "harness_enabled",
    "lite_granular_todos_enabled",
    "prompt_cache_ttl",
    "subagent_max_concurrency",
    "subagent_shadow_excludes",
)


def general_settings_path(user_root: str | None = None) -> Path | None:
    root = (user_root if user_root is not None else config.user_root) or ""
    root = root.strip()
    if not root:
        return None
    return Path(root) / GENERAL_SETTINGS_FILENAME


def snapshot_from_config() -> dict[str, Any]:
    return {
        "max_iterations": int(config.max_iterations),
        "agent_safety_confirmation_enabled": bool(config.agent_safety_confirmation_enabled),
        "approval_timeout_seconds": int(config.approval_timeout_seconds),
        "untimed_card_categories": list(config.untimed_card_categories or []),
        "harness_enabled": bool(config.harness_enabled),
        "lite_granular_todos_enabled": bool(config.lite_granular_todos_enabled),
        "prompt_cache_ttl": config.prompt_cache_ttl,
        "subagent_max_concurrency": int(config.subagent_max_concurrency),
        "subagent_shadow_excludes": list(config.subagent_shadow_excludes or []),
    }


def apply_snapshot(data: dict[str, Any]) -> None:
    """Apply a persisted snapshot onto the process-level ``config``."""
    if "max_iterations" in data and data["max_iterations"] is not None:
        try:
            config.max_iterations = int(data["max_iterations"])
        except (TypeError, ValueError):
            logger.warning("general_settings: ignore invalid max_iterations=%r", data["max_iterations"])

    if "agent_safety_confirmation_enabled" in data and data["agent_safety_confirmation_enabled"] is not None:
        config.agent_safety_confirmation_enabled = bool(data["agent_safety_confirmation_enabled"])

    if "approval_timeout_seconds" in data and data["approval_timeout_seconds"] is not None:
        try:
            timeout = int(data["approval_timeout_seconds"])
            if 60 <= timeout <= 360:
                config.approval_timeout_seconds = timeout
            else:
                logger.warning("general_settings: ignore invalid approval_timeout_seconds=%r", timeout)
        except (TypeError, ValueError):
            logger.warning(
                "general_settings: ignore invalid approval_timeout_seconds=%r",
                data["approval_timeout_seconds"],
            )

    if "untimed_card_categories" in data and data["untimed_card_categories"] is not None:
        config.untimed_card_categories = normalize_untimed_categories(data["untimed_card_categories"])

    if "harness_enabled" in data and data["harness_enabled"] is not None:
        config.harness_enabled = bool(data["harness_enabled"])

    if "lite_granular_todos_enabled" in data and data["lite_granular_todos_enabled"] is not None:
        config.lite_granular_todos_enabled = bool(data["lite_granular_todos_enabled"])

    if "prompt_cache_ttl" in data and data["prompt_cache_ttl"] is not None:
        ttl = data["prompt_cache_ttl"]
        if ttl in {"5m", "1h"}:
            config.prompt_cache_ttl = ttl
        else:
            logger.warning("general_settings: ignore invalid prompt_cache_ttl=%r", ttl)

    if "subagent_max_concurrency" in data and data["subagent_max_concurrency"] is not None:
        from app.tools.delegate_limits import clamp_concurrency

        if (limit := clamp_concurrency(data["subagent_max_concurrency"])) is not None:
            config.subagent_max_concurrency = limit
        else:
            logger.warning(
                "general_settings: ignore invalid subagent_max_concurrency=%r", data["subagent_max_concurrency"]
            )

    if "subagent_shadow_excludes" in data and data["subagent_shadow_excludes"] is not None:
        from app.tools.delegate_limits import normalize_shadow_rules

        if (rules := normalize_shadow_rules(data["subagent_shadow_excludes"])) is not None:
            config.subagent_shadow_excludes = rules
        else:
            logger.warning("general_settings: ignore invalid subagent_shadow_excludes")


def load_general_settings(user_root: str | None = None) -> bool:
    """Load persisted general settings into ``config``.

    Returns True when a file was found and applied; False when skipped/missing.
    """
    path = general_settings_path(user_root)
    if path is None:
        return False
    if not path.is_file():
        return False
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as e:
        logger.warning("general_settings: failed to read %s: %s", path, e)
        return False
    if not isinstance(raw, dict):
        logger.warning("general_settings: ignore non-object payload in %s", path)
        return False
    apply_snapshot({k: raw[k] for k in _PERSISTED_KEYS if k in raw})
    logger.info("general_settings: loaded from %s", path)
    return True


def save_general_settings(user_root: str | None = None) -> bool:
    """Persist current general settings. Returns False when ``user_root`` missing."""
    path = general_settings_path(user_root)
    if path is None:
        logger.warning("general_settings: skip save — user_root not pushed yet")
        return False
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        payload = snapshot_from_config()
        path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    except OSError as e:
        logger.warning("general_settings: failed to write %s: %s", path, e)
        return False
    return True
