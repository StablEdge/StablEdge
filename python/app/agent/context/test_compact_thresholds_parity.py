"""用量环刻度（前端 ``compactThresholds.ts``）与后端压缩线（``config.py``）必须一致。"""

from __future__ import annotations

import re
from pathlib import Path

from app.agent.context import config

_REPO_ROOT = Path(__file__).resolve().parents[4]
_TS_FILE = _REPO_ROOT / "src" / "features" / "chat" / "usage" / "compactThresholds.ts"
_CONST = re.compile(r"^export const (\w+) = ([0-9.]+);$", re.MULTILINE)

#: 前端常量名 → 后端常量。
_PAIRS = {
    "COMPACT_SOFT_RATIO": config.BACKGROUND_COMPACT_SOFT_RATIO,
    "COMPACT_HARD_RATIO": config.AUTOCOMPACT_TRIGGER_RATIO,
    "COMPLEX_COMPACT_SOFT_RATIO": config.COMPLEX_BACKGROUND_COMPACT_SOFT_RATIO,
    "COMPLEX_COMPACT_HARD_RATIO": config.COMPLEX_AUTOCOMPACT_TRIGGER_RATIO,
}


def test_frontend_tick_ratios_match_backend_compact_lines() -> None:
    values = {name: float(raw) for name, raw in _CONST.findall(_TS_FILE.read_text(encoding="utf-8"))}
    assert {name: values.get(name) for name in _PAIRS} == _PAIRS


def test_soft_lines_are_the_registered_background_lines() -> None:
    assert config.background_soft_ratio(config.AUTOCOMPACT_TRIGGER_RATIO) == config.BACKGROUND_COMPACT_SOFT_RATIO
    assert (
        config.background_soft_ratio(config.COMPLEX_AUTOCOMPACT_TRIGGER_RATIO)
        == config.COMPLEX_BACKGROUND_COMPACT_SOFT_RATIO
    )
