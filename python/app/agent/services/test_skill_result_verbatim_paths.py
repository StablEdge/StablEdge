"""要原样透传的 Skill 结果（Q279）在三个出口、规则刷新块与历史回放参数上逐字不变。

- ToolMessage（tool_node）、主流程事件流（stream_routes）、子代理事件流（delegate_stream）都不加
  「参数已展开 / 已自动修复」提示，开头空白原样保留；
- 新规则块不挂在透传结果上，改挂同批其他结果；只有透传结果时不挂；
- 回放 Skill 调用时参数一律不改写（缺值不补）。
样本一律是虚构文本。
"""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any
from unittest.mock import patch

import pytest

from app.agent.eventbus.testing import LcReplayMixin
from app.agent.nodes import definition_reminder
from app.agent.nodes import tool_node as tool_node_module
from app.agent.nodes.tool_node import make_tool_node
from app.agent.services.project_instruction_impact import attach_rules_notice
from app.agent.services.project_instruction_preflight import ProjectInstructionPreflight
from app.agent.services.repaired_arguments import ARGUMENTS_REPAIRED_FIELDS_KEY
from app.agent.services.wrapped_arguments import ARGUMENTS_UNWRAPPED_KEY
from app.agent.skill_identity import SKILL_TOOL_NAME
from app.api.agent import stream_routes
from app.llm.proxy.tool_call import HISTORY_ARGS_KEY, HISTORY_WIRE_ARGS_KEY, history_call_args, reshape_history_calls
from app.llm.proxy.tool_call_guard import REPAIRED_TOOL_ARGS_KWARG
from app.primitives.messages import AIMessage, ToolMessage
from app.primitives.tools import StructuredTool
from app.tools.delegate_stream import consume_subagent_events

FAKE_MARKER = "  \n FAKE-MARKER-1"
_RULES = "synthetic refreshed rule"
_REPAIRED_META = {ARGUMENTS_REPAIRED_FIELDS_KEY: ["path"]}
_NOTICE_META = {ARGUMENTS_UNWRAPPED_KEY: True, **_REPAIRED_META}


def _skill_tool(output: str) -> StructuredTool:
    async def _run(skill_name: str, action: str = "load", path: str = "") -> str:  # noqa: ARG001
        return output

    return StructuredTool.from_function(coroutine=_run, name=SKILL_TOOL_NAME, description="虚构 Skill")


async def _tool_message(args: dict[str, Any], output: str) -> str:
    async def capture(name, data, **_kwargs):  # noqa: ARG001
        return None

    call = {"id": "s1", "name": SKILL_TOOL_NAME, "args": args}
    extra = {REPAIRED_TOOL_ARGS_KWARG: [{"id": "s1", "fields": ["path"]}]}
    state = {
        "messages": [AIMessage(content="", tool_calls=[call], additional_kwargs=extra)],
        "tool_results": [],
        "chat_mode": "agent",
        "active_skills": [],
        "safety_confirmation_override": False,
    }
    with (
        patch.object(tool_node_module, "dispatch", capture),
        patch.object(definition_reminder, "dispatch", capture),
    ):
        update = await make_tool_node([_skill_tool(output)])(state, {"metadata": {"thread_id": "t1"}})  # type: ignore[arg-type]
    return str(next(m for m in update["messages"] if isinstance(m, ToolMessage)).content)


class _Graph(LcReplayMixin):
    def __init__(self, events: list[dict]) -> None:
        self._events = events

    def astream_events(self, _state: dict, *, config: dict | None = None, version: str = "v2"):  # noqa: ARG002
        async def _iter():
            for event in self._events:
                yield event

        return _iter()


def _end_event(args: dict[str, Any], output: str, meta: dict[str, Any]) -> dict[str, Any]:
    return {
        "event": "on_tool_end",
        "name": SKILL_TOOL_NAME,
        "run_id": "run-1",
        "metadata": {"tool_call_id": "s1", **meta},
        "data": {"output": output, "input": args},
    }


async def _main_stream_output(args: dict[str, Any], output: str, meta: dict[str, Any] = _NOTICE_META) -> str:
    log = logging.getLogger("test.skill.verbatim")
    log.addHandler(logging.NullHandler())
    log.propagate = False
    with patch.object(stream_routes, "drain_agent_outputs", return_value=[]):
        frames = [
            frame
            async for frame in stream_routes._react_event_stream(
                graph=_Graph([_end_event(args, output, meta)]),
                initial_state={},
                config_dict={},
                cancel_event=asyncio.Event(),
                thread_id="t1",
                mention_users=None,
                user_message_preview="",
                log=log,
            )
        ]
    return json.loads(frames[0][len("data: ") :].strip())["output"]


async def _subagent_stream_output(args: dict[str, Any], output: str, meta: dict[str, Any] = _NOTICE_META) -> str:
    calls: list[tuple[str, dict]] = []

    async def emit(name: str, data: dict) -> None:
        calls.append((name, data))

    await consume_subagent_events(_Graph([_end_event(args, output, meta)]), {}, {}, worker_id="w1", emit=emit)
    return calls[0][1]["output"]


@pytest.mark.asyncio
async def test_three_outlets_pass_verbatim_results_through_untouched() -> None:
    args = {"skill_name": "fake", "action": "read_file", "path": "a.md"}
    assert await _tool_message(args, FAKE_MARKER) == FAKE_MARKER
    assert await _main_stream_output(args, FAKE_MARKER) == FAKE_MARKER
    assert await _subagent_stream_output(args, FAKE_MARKER) == FAKE_MARKER


@pytest.mark.asyncio
async def test_three_outlets_still_add_notices_to_other_skill_results() -> None:
    args = {"skill_name": "fake", "action": "search"}
    tool_text = await _tool_message(args, FAKE_MARKER)
    assert tool_text != FAKE_MARKER and tool_text.endswith(FAKE_MARKER)
    assert await _main_stream_output(args, FAKE_MARKER, _REPAIRED_META) == tool_text
    assert await _subagent_stream_output(args, FAKE_MARKER, _REPAIRED_META) == tool_text


def test_rules_move_off_verbatim_results_to_another_result() -> None:
    messages = [ToolMessage(FAKE_MARKER, tool_call_id="s1"), ToolMessage("other", tool_call_id="r1")]
    attached, contents = attach_rules_notice(messages, {}, "s1", _RULES, skip_ids={"s1"})
    assert attached[0].content == FAKE_MARKER
    assert _RULES in str(attached[1].content)
    assert list(contents) == ["r1"]


def test_rules_are_not_attached_when_only_verbatim_results_exist() -> None:
    messages = [ToolMessage(FAKE_MARKER, tool_call_id="s1")]
    unchanged, contents = attach_rules_notice(messages, {}, "s1", _RULES, skip_ids={"s1"})
    assert unchanged is messages and contents == {}
    preflight = ProjectInstructionPreflight(
        refresh_required=False, rejected=[], state_update={"k": "v"}, rules_notice=("s1", _RULES)
    )
    kept, model_contents, update = preflight.attach_rules(messages, {}, {"s1"})
    assert kept is messages and model_contents == {} and update == {}
    assert isinstance(kept[0].content, str)


def test_replayed_skill_call_args_are_never_repaired() -> None:
    fallback = {"skill_name": "fake", "action": "load"}
    broken = '{"skill_name": "fake", "action": }'
    skill = {"id": "s1", "name": SKILL_TOOL_NAME, HISTORY_ARGS_KEY: fallback, HISTORY_WIRE_ARGS_KEY: broken}
    assert history_call_args(skill) == fallback
    other = {"id": "o1", "name": "office", HISTORY_ARGS_KEY: {}, HISTORY_WIRE_ARGS_KEY: broken}
    assert history_call_args(other) == {"skill_name": "fake", "action": ""}


def test_replayed_skill_call_args_keep_the_wire_json() -> None:
    wire = '{"skill_name": "fake", "action": "read_section", "section_id": "s-1"}'
    skill = {"id": "s1", "name": SKILL_TOOL_NAME, HISTORY_ARGS_KEY: {"skill_name": "x"}, HISTORY_WIRE_ARGS_KEY: wire}
    [reshaped] = reshape_history_calls([skill])
    assert reshaped == {"id": "s1", "name": SKILL_TOOL_NAME, "args": json.loads(wire)}
    assert json.dumps(reshaped["args"], ensure_ascii=False) == wire
