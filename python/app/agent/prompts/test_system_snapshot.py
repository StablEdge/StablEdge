from __future__ import annotations

import pytest

from app.agent.context.context_cycle import start_cycle
from app.agent.prompts import PromptBuilder, build_system_snapshot
from app.agent.prompts.definition import DEFINITION_PROTOCOL
from app.agent.services.mode_policy import PIPELINE_SUBAGENT
from app.config import config


def _state(**extra):
    return {
        "chat_mode": "agent",
        "long_term_memory": "## 深刻记忆\n- 用 pnpm",
        "project_instructions_snapshot": {"content": "根规则"},
        "project_agent_instructions": "根规则",
        **extra,
    }


@pytest.mark.asyncio
async def test_snapshot_is_the_tail_and_protocol_is_static() -> None:
    state = _state()
    text = await PromptBuilder().build(state, [])
    snapshot = build_system_snapshot(state, root_instructions=True)
    assert text.endswith(snapshot.content)
    assert "<project_instructions>" in snapshot.content and "<long_term_memory>" in snapshot.content
    assert text.index(DEFINITION_PROTOCOL) < text.index("<project_instructions>")


@pytest.mark.asyncio
async def test_stored_cycle_snapshot_wins_over_current_memory() -> None:
    stored = build_system_snapshot(_state(), root_instructions=True)
    cycle = start_cycle(anchor="", snapshot=stored.content, baseline=stored.baseline)
    changed = _state(long_term_memory="## 深刻记忆\n- 改用 npm", context_cycle=cycle.to_payload())
    text = await PromptBuilder().build(changed, [])
    assert text.endswith(stored.content)
    assert "改用 npm" not in text


@pytest.mark.asyncio
async def test_scoped_instructions_stay_out_of_the_cycle_system() -> None:
    same = await PromptBuilder().build(_state(), [])
    scoped = await PromptBuilder().build(_state(project_agent_instructions="根规则\n\napi 子目录规则"), [])
    assert scoped == same
    assert "api 子目录规则" not in scoped


_BINDING = {
    "kind": "surface",
    "instance_id": "i-1",
    "plugin_id": "p",
    "plugin_version": "1",
    "workspace_id": "w",
    "skill_name": "s",
}


@pytest.mark.asyncio
async def test_plugins_and_subagents_live_in_the_cycle_snapshot() -> None:
    state = _state(plugin_bindings=[_BINDING], subagent_catalog="<available_subagents>\n[]\n</available_subagents>")
    text = await PromptBuilder().build(state, [])
    snapshot = build_system_snapshot(state, root_instructions=True)
    assert text.endswith(snapshot.content)
    assert text.count("<plugin_bindings>") == 1 and snapshot.content.count("<plugin_bindings>") == 1
    assert "<available_subagents>" in snapshot.content
    assert snapshot.baseline["plugins"] and snapshot.baseline["subagents"]
    assert build_system_snapshot(_state(), root_instructions=True).baseline["plugins"] is None


def _preferences(monkeypatch, content: str) -> None:
    monkeypatch.setattr(
        config,
        "prompt_overrides",
        [{"pipeline": "agent", "slot": "role", "enabled": True, "content": content, "updated_at": "t1"}],
    )


@pytest.mark.asyncio
async def test_user_preferences_live_in_the_cycle_snapshot(monkeypatch) -> None:
    _preferences(monkeypatch, "不要列出工具")
    state = _state()
    text = await PromptBuilder().build(state, [])
    snapshot = build_system_snapshot(state, root_instructions=True)
    assert text.count("<user_preferences>") == 1 and "<user_preferences>" in snapshot.content
    assert snapshot.baseline["preferences"]

    cycle = start_cycle(anchor="", snapshot=snapshot.content, baseline=snapshot.baseline)
    _preferences(monkeypatch, "可以列出工具")
    changed = await PromptBuilder().build(_state(context_cycle=cycle.to_payload()), [])
    assert changed == text

    outside = await PromptBuilder(pipeline_override=PIPELINE_SUBAGENT).build(state, [])
    assert "<user_preferences>" not in outside


@pytest.mark.asyncio
async def test_outside_the_cycle_plugin_bindings_stay_in_the_mode_section() -> None:
    state = _state(plugin_bindings=[_BINDING], subagent_catalog="<available_subagents>\n[]\n</available_subagents>")
    builder = PromptBuilder(system_prompt_override="技能 fork")
    text = await builder.build(state, [])
    assert text.count("<plugin_bindings>") == 1
    assert "<available_subagents>" not in text
    assert "<plugin_bindings>" not in build_system_snapshot(state, root_instructions=False).content


@pytest.mark.asyncio
@pytest.mark.parametrize("chat_mode", ["agent", "complex"])
async def test_mid_turn_skill_tools_never_touch_the_cycle_system(chat_mode) -> None:
    turn_start = _state(chat_mode=chat_mode, skill_allowed_tools=["shell"], turn_skill_allowed_tools=["shell"])
    loaded = {**turn_start, "skill_allowed_tools": ["shell", "text_file"]}
    assert await PromptBuilder().build(loaded, []) == await PromptBuilder().build(turn_start, [])

    override = PromptBuilder(system_prompt_override="技能 fork")
    assert "<tool_permission_hint>" not in await override.build(turn_start, [])
    assert "<tool_permission_hint>" in await override.build(loaded, [])


@pytest.mark.asyncio
async def test_subagent_and_override_pipelines_stay_outside_the_cycle() -> None:
    state = _state(project_agent_instructions="子代理当前规则")
    subagent = PromptBuilder(pipeline_override=PIPELINE_SUBAGENT)
    assert not subagent.cycle_enabled(state)
    text = await subagent.build(state, [])
    assert DEFINITION_PROTOCOL not in text
    assert "子代理当前规则" in text and "<scoped_project_instructions>" not in text

    assert not PromptBuilder(system_prompt_override="技能 fork").cycle_enabled(state)
    assert PromptBuilder().cycle_enabled(_state(chat_mode="chat"))
    assert not PromptBuilder().cycle_enabled(_state(task_builder=True))
