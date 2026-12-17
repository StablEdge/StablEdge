"""前端工具卡展示层（``src/features/chat/tool-output/constants.ts``）识别的固定片段必须与 sidecar 一致。

前端靠这些片段判定失败、去掉写给模型的话术、给记忆回执出摘要；sidecar 改了文案而前端没跟，
工具卡就会重新露出原文或把失败显示成成功。
"""

from __future__ import annotations

import re
from pathlib import Path

from app.tools import browser_constants, memory_actions, memory_error_constants, tool_errors

_REPO_ROOT = Path(__file__).resolve().parents[3]
_TS_FILE = _REPO_ROOT / "src" / "features" / "chat" / "tool-output" / "constants.ts"
_STRING_CONST = re.compile(r'^export const (\w+) = "((?:[^"\\]|\\.)*)";$', re.MULTILINE)


def _ts_constants() -> dict[str, str]:
    return dict(_STRING_CONST.findall(_TS_FILE.read_text(encoding="utf-8")))


def test_argument_error_suffix_matches_backend() -> None:
    assert _ts_constants()["ARGUMENT_ERROR_SUFFIX"] == tool_errors.ARGUMENT_ERROR_SUFFIX


def test_memory_receipts_match_backend() -> None:
    # 长期记忆回执在 memory_actions.py 拼出；遗忘与未找到的固定句是 memory_error_constants 的常量（两种范围共用）。
    source = Path(memory_actions.__file__).read_text(encoding="utf-8")
    constants = _ts_constants()
    assert f'f"{constants["MEMORY_SAVED_PREFIX"]}{{scope}} scope.' in source
    assert constants["MEMORY_FORGOTTEN"] == memory_error_constants.MEMORY_FORGOTTEN_MESSAGE
    assert constants["MEMORY_NOT_FOUND"] == memory_error_constants.MEMORY_NOT_FOUND_MESSAGE


def test_run_error_lead_matches_backend() -> None:
    from app.agent import constants as agent_constants

    source = Path(agent_constants.__file__).read_text(encoding="utf-8")
    assert 'f"Error running {tool_name}: ' in source
    assert _ts_constants()["TOOL_ERROR_PREFIX"] == "Error"


def test_browser_failure_prefix_is_recognized_as_failure() -> None:
    # browser 工具整个调用失败时的回执前缀；前端不认它，工具卡就会把失败显示成成功。
    assert browser_constants.BROWSER_FAILURE_PREFIX.startswith(_ts_constants()["TOOL_ERROR_PREFIX"])
