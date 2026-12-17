"""对话页「任务」档 × 受开关管控的确认卡 ×（关闭安全确认 / 本轮放行），普通 Agent 对话作对照组。

回归背景（2026-11-11 P0）：任务档请求不带 shell 档位，修复前宿主与 sidecar 都回落 always，确认门
把它当成任务画布副驾的 shell——于是关掉安全确认每条命令照弹；卡上点「本轮都允许」也记不上
账（always 档不许会话放行），下一条命令又弹；「本轮全部允许」更是明确不覆盖 builder shell。
现在未设置就是未设置，只有画布显式下发的档位管 shell 节奏。
"""

from __future__ import annotations

from typing import Any

import pytest

from app.agent.nodes.task_mode_card_testing import (
    ANSWER_CATEGORY,
    ANSWER_DENY,
    ANSWER_ONCE,
    ANSWER_TURN,
    MODE_AGENT,
    MODE_CANVAS,
    MODE_TASK,
    THREAD_ID,
    CardRecorder,
    metadata_for,
)
from app.agent.nodes.tool_confirm_builder_shell import META_TASK_BUILDER_SHELL_POLICY as SHELL_POLICY_KEY
from app.agent.nodes.tool_confirm_builder_shell import builder_shell_policy_applies
from app.agent.services.tool_protocol import OFFICE_TOOL, TERMINAL_TOOL, TEXT_FILE_TOOL
from app.api.agent.contracts import MessageRequest
from app.task_builder.constants import normalize_optional_shell_policy
from app.tools.cicd_constants import CICD_TOOL_NAME
from app.tools.creative_image_constants import CREATIVE_IMAGE_TOOL_NAME
from app.tools.plugin_worker_tool import PLUGIN_WORKER_TOOL_NAME
from app.tools.plugin_workspace_constants import PLUGIN_WORKSPACE_TOOL_NAME

MODES = (MODE_TASK, MODE_AGENT)

#: 受安全确认开关管、也能被「本轮全部允许」买断的卡（工具名, 参数）。
TURN_WIDE_CARDS: dict[str, tuple[str, dict[str, Any]]] = {
    "shell_code": (
        TERMINAL_TOOL,
        {"action": "execute", "command": "node -e \"console.log('ok')\"", "action_name": "校验脚本"},
    ),
    # 日志里任务档反复出现的等待命令：`> nul` 被当作写盘重定向。
    "shell_redirect": (
        TERMINAL_TOOL,
        {"action": "execute", "command": "ping -n 3 127.0.0.1 > nul & echo done", "action_name": "等待"},
    ),
    "shell_script": (TERMINAL_TOOL, {"action": "execute", "script_path": "run.py", "action_name": "跑脚本"}),
    "file_write": (TEXT_FILE_TOOL, {"action": "modify", "path": "/ws/a.ts", "old_text": "a", "new_text": "b"}),
    "office_write": (OFFICE_TOOL, {"action": "apply_changes", "path": "/ws/a.pptx", "action_name": "改幻灯片"}),
    "skill": ("skill", {"action": "load", "skill_name": "pdf", "action_name": "加载技能"}),
    "plugin_workspace": (
        PLUGIN_WORKSPACE_TOOL_NAME,
        {"action": "invoke_action", "action_name": "调用插件动作"},
    ),
    "cicd_write": (CICD_TOOL_NAME, {"action": "run", "action_name": "运行流水线"}),
}

#: 受开关管，但会引入外部代码、「本轮全部允许」按设计买不断的卡（只能按类放行）。
CATEGORY_ONLY_CARDS: dict[str, tuple[str, dict[str, Any]]] = {
    "plugin_worker": (PLUGIN_WORKER_TOOL_NAME, {"worker_id": "ocr", "method": "scan", "params": {}}),
    "creative_image": (CREATIVE_IMAGE_TOOL_NAME, {"prompt": "猫", "action_name": "生成图片"}),
}

ALL_CARDS = {**TURN_WIDE_CARDS, **CATEGORY_ONLY_CARDS}
FIRST_SHELL = TURN_WIDE_CARDS["shell_code"]


async def _run(recorder: CardRecorder, card: tuple[str, dict[str, Any]], metadata: dict, call_id: str) -> str:
    tool_name, args = card
    return await recorder.run(tool_name, args, metadata, call_id)


def test_a_request_without_shell_policy_stays_unset() -> None:
    request = MessageRequest(thread_id=THREAD_ID, content="hi", model_key="gpt-real", task_builder=True)
    assert request.task_builder_shell_policy is None
    assert normalize_optional_shell_policy(request.task_builder_shell_policy) is None
    assert normalize_optional_shell_policy("") is None
    assert normalize_optional_shell_policy("once") == "once"
    # 显式带了但认不出的档位仍按最严的 always。
    assert normalize_optional_shell_policy("bogus") == "always"


def test_only_an_explicit_builder_policy_takes_over_shell_pacing() -> None:
    assert builder_shell_policy_applies(metadata_for(MODE_CANVAS, safety=True))
    assert not builder_shell_policy_applies(metadata_for(MODE_TASK, safety=True))
    assert not builder_shell_policy_applies(metadata_for(MODE_AGENT, safety=True))
    # 未设置（None / 空串）的 builder 与普通对话同走通用判定。
    for unset in (None, ""):
        assert not builder_shell_policy_applies(metadata_for(MODE_CANVAS, safety=True, **{SHELL_POLICY_KEY: unset}))


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("card", sorted(ALL_CARDS))
async def test_safety_off_shows_no_card(mode: str, card: str) -> None:
    recorder = CardRecorder()
    blocked = await _run(recorder, ALL_CARDS[card], metadata_for(mode, safety=False), "c1")
    assert blocked == ""
    assert recorder.cards == []


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("card", sorted(ALL_CARDS))
async def test_safety_on_asks_once_per_call(mode: str, card: str) -> None:
    """开关打开时照常弹卡：修复没有把任务档的确认放没了。"""
    recorder = CardRecorder(answer=ANSWER_ONCE)
    metadata = metadata_for(mode, safety=True)
    assert await _run(recorder, ALL_CARDS[card], metadata, "c1") == ""
    assert await _run(recorder, ALL_CARDS[card], metadata, "c2") == ""
    assert len(recorder.cards) == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("first", sorted(TURN_WIDE_CARDS))
async def test_allow_turn_on_any_card_covers_every_turn_wide_card(mode: str, first: str) -> None:
    recorder = CardRecorder(answer=ANSWER_TURN)
    metadata = metadata_for(mode, safety=True)
    assert await _run(recorder, TURN_WIDE_CARDS[first], metadata, "first") == ""
    assert len(recorder.cards) == 1
    assert recorder.cards[0]["turn_wide_allowed"] is True
    recorder.answer = ANSWER_DENY
    for index, card in enumerate(sorted(TURN_WIDE_CARDS)):
        assert await _run(recorder, TURN_WIDE_CARDS[card], metadata, f"next-{index}") == "", card
    assert len(recorder.cards) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("card", sorted(ALL_CARDS))
async def test_allow_category_covers_the_same_category(mode: str, card: str) -> None:
    recorder = CardRecorder(answer=ANSWER_CATEGORY)
    metadata = metadata_for(mode, safety=True)
    assert await _run(recorder, ALL_CARDS[card], metadata, "c1") == ""
    recorder.answer = ANSWER_DENY
    assert await _run(recorder, ALL_CARDS[card], metadata, "c2") == ""
    assert len(recorder.cards) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("card", sorted(CATEGORY_ONLY_CARDS))
async def test_allow_turn_still_asks_for_external_code(mode: str, card: str) -> None:
    recorder = CardRecorder(answer=ANSWER_TURN)
    metadata = metadata_for(mode, safety=True)
    await _run(recorder, FIRST_SHELL, metadata, "first")
    recorder.answer = ANSWER_DENY
    assert await _run(recorder, CATEGORY_ONLY_CARDS[card], metadata, "c1") != ""
    assert len(recorder.cards) == 2
    assert recorder.cards[1]["turn_wide_allowed"] is False


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", MODES)
async def test_read_only_shell_needs_no_card(mode: str) -> None:
    """任务档的只读命令与普通对话一样不弹卡（修复前 always 档连 `dir` 都要确认）。"""
    recorder = CardRecorder()
    args = {"action": "execute", "command": "dir", "action_name": "列目录"}
    assert await recorder.run(TERMINAL_TOOL, args, metadata_for(mode, safety=True), "c1") == ""
    assert recorder.cards == []


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", MODES)
async def test_new_user_turn_asks_again(mode: str) -> None:
    recorder = CardRecorder(answer=ANSWER_TURN)
    metadata = metadata_for(mode, safety=True)
    await _run(recorder, FIRST_SHELL, metadata, "c1")
    recorder.manager.start_turn(THREAD_ID)
    recorder.answer = ANSWER_DENY
    assert await _run(recorder, FIRST_SHELL, metadata, "c2") != ""
    assert len(recorder.cards) == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", MODES)
async def test_grant_does_not_leak_into_another_conversation(mode: str) -> None:
    recorder = CardRecorder(answer=ANSWER_TURN)
    await _run(recorder, FIRST_SHELL, metadata_for(mode, safety=True), "c1")
    recorder.answer = ANSWER_DENY
    other = metadata_for(mode, safety=True, thread_id="thread-other")
    assert await _run(recorder, FIRST_SHELL, other, "c2") != ""
    assert len(recorder.cards) == 2


@pytest.mark.asyncio
async def test_canvas_copilot_keeps_its_explicit_always_policy() -> None:
    """任务画布面板上选的「每次都问」是用户明确的档位，不随总开关与本轮放行变化。"""
    recorder = CardRecorder(answer=ANSWER_TURN)
    metadata = metadata_for(MODE_CANVAS, safety=False)
    await _run(recorder, FIRST_SHELL, metadata, "c1")
    await _run(recorder, FIRST_SHELL, metadata, "c2")
    assert len(recorder.cards) == 2
    assert recorder.cards[0]["approval_mode"] == "always"
    assert recorder.cards[0]["turn_wide_allowed"] is False


@pytest.mark.asyncio
async def test_canvas_copilot_always_policy_records_no_grant() -> None:
    recorder = CardRecorder(answer=ANSWER_CATEGORY)
    metadata = metadata_for(MODE_CANVAS, safety=True)
    await _run(recorder, FIRST_SHELL, metadata, "c1")
    await _run(recorder, FIRST_SHELL, metadata, "c2")
    assert len(recorder.cards) == 2


@pytest.mark.asyncio
async def test_canvas_copilot_once_policy_follows_the_safety_switch() -> None:
    """once 不再绕过总开关：只有画布上明确选「每条确认」才无视开关。"""
    recorder = CardRecorder()
    metadata = metadata_for(MODE_CANVAS, safety=False, **{SHELL_POLICY_KEY: "once"})
    assert await _run(recorder, FIRST_SHELL, metadata, "c1") == ""
    assert recorder.cards == []


@pytest.mark.asyncio
async def test_canvas_copilot_once_policy_asks_once_then_remembers() -> None:
    recorder = CardRecorder(answer=ANSWER_CATEGORY)
    metadata = metadata_for(MODE_CANVAS, safety=True, **{SHELL_POLICY_KEY: "once"})
    assert await _run(recorder, FIRST_SHELL, metadata, "c1") == ""
    recorder.answer = ANSWER_DENY
    assert await _run(recorder, FIRST_SHELL, metadata, "c2") == ""
    assert len(recorder.cards) == 1
    assert recorder.cards[0]["approval_mode"] == "once"


@pytest.mark.asyncio
async def test_canvas_copilot_auto_policy_runs_without_card() -> None:
    recorder = CardRecorder()
    metadata = metadata_for(MODE_CANVAS, safety=True, **{SHELL_POLICY_KEY: "auto"})
    assert await _run(recorder, FIRST_SHELL, metadata, "c1") == ""
    assert recorder.cards == []
