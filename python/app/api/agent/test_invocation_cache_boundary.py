from __future__ import annotations

import httpx
import pytest

from app.agent.context.context_cycle import MODE_PROFILE_KEY, mode_profile, start_cycle
from app.api.agent.contracts import (
    CodeReferenceItem,
    HistoryItem,
    SkillRuntimeStateItem,
)
from app.api.agent.contracts import (
    MessageRequest as _MessageRequest,
)
from app.api.agent.invocation import prepare_invocation
from app.config import config
from app.skills.registry import SkillMetadata, SkillRegistry
from app.tools.memory_tools import LongTermMemory


class MessageRequest(_MessageRequest):
    """Keep these boundary tests focused while production DTO requires a model."""

    model_key: str = "test-model"


_AGENT_PROFILE = mode_profile({"chat_mode": "agent", "mode_signature": "agent:lite"})


@pytest.fixture(autouse=True)
def _isolate_prepare_invocation(monkeypatch):
    class FakeSecurityProxy:
        def __init__(self, _base_url: str):
            pass

        async def read_cache_boundary(self, _thread_id: str):
            return {}

        async def read_context_cycle(self, _thread_id: str):
            return None

    async def fake_image_support(*args, **kwargs):
        return [], ""

    async def fake_vision_support(*args, **kwargs):
        return False, {}

    async def fake_memory(thread_id: str) -> LongTermMemory:
        assert thread_id
        return LongTermMemory()

    async def fake_scope(previous: str):
        return {"scope": "full"}, previous or "sha256:scope", False  # 空 snapshot 表示取不到范围

    async def fake_project_instructions(_thread_id: str, **_kwargs):
        return {
            "content": "",
            "fingerprint": "",
            "source_path": "",
            "source_kind": "",
            "byte_count": 0,
        }

    monkeypatch.setattr("app.api.agent.invocation._resolve_image_support", fake_image_support)
    monkeypatch.setattr("app.api.agent.invocation.resolve_model_vision_support", fake_vision_support)
    monkeypatch.setattr("app.api.agent.invocation.load_long_term_memory", fake_memory)
    monkeypatch.setattr("app.api.agent.invocation.create_scope_snapshot", fake_scope)
    monkeypatch.setattr("app.api.agent.invocation.RustSecurityProxy", FakeSecurityProxy)
    monkeypatch.setattr(
        "app.api.agent.invocation.load_project_instructions",
        fake_project_instructions,
    )
    monkeypatch.setattr("app.api.agent.invocation.config.harness_enabled", True)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("chat_mode", "harness", "expected"),
    [
        ("chat", True, "chat"),
        ("plan", True, "plan"),
        ("agent", False, "agent:lite"),
        ("agent", True, "agent:complex"),
    ],
)
async def test_resolved_mode_signature_matrix(chat_mode: str, harness: bool, expected: str) -> None:
    invocation = await prepare_invocation(
        MessageRequest(
            thread_id="thread",
            assistant_turn_id="turn-1",
            content="请完成一个包含多个步骤的代码修改任务",
            chat_mode=chat_mode,
            harness=harness,
            cache_epoch=4,
            previous_structure_fingerprint="sha256:structure",
        )
    )

    assert invocation.initial_state["mode_signature"] == expected
    assert invocation.initial_state["cache_epoch"] == 4


@pytest.mark.asyncio
async def test_explicit_and_implicit_boundaries_coalesce_to_one_increment() -> None:
    invocation = await prepare_invocation(
        MessageRequest(
            thread_id="thread",
            content="next",
            chat_mode="plan",
            cache_epoch=7,
            mode_signature="agent:lite",
            mode_boundary=True,
            history=[HistoryItem(role="user", content="earlier")],
            previous_structure_fingerprint="",
        )
    )

    state = invocation.initial_state
    assert state["cache_epoch"] == 8
    assert state["cache_boundary_reasons"] == [
        "explicit_mode_boundary",
        "missing_structure_fingerprint",
        "mode_signature_changed",
    ]


@pytest.mark.asyncio
async def test_non_first_turn_without_structure_fingerprint_rotates_conservatively() -> None:
    invocation = await prepare_invocation(
        MessageRequest(
            thread_id="thread",
            content="next",
            cache_epoch=2,
            mode_signature="agent:lite",
            history=[HistoryItem(role="assistant", content="earlier")],
        )
    )

    assert invocation.initial_state["cache_epoch"] == 3
    assert invocation.initial_state["cache_boundary_reasons"] == ["missing_structure_fingerprint"]


@pytest.mark.asyncio
async def test_usage_segment_is_only_carried_into_initial_state() -> None:
    invocation = await prepare_invocation(
        MessageRequest(
            thread_id="thread",
            content="hello",
            previous_structure_fingerprint="sha256:structure",
            usage_segment_id="usage-segment-1",
        )
    )

    assert invocation.initial_state["usage_segment_id"] == "usage-segment-1"
    assert invocation.plan_conversation_id.startswith("thread:plan:")


@pytest.mark.asyncio
async def test_model_config_change_rotates_before_graph_invocation_once() -> None:
    first = await prepare_invocation(
        MessageRequest(
            thread_id="thread",
            content="A",
            model_key="model-a",
            cache_epoch=10,
            previous_structure_fingerprint="sha256:structure",
        )
    )
    second = await prepare_invocation(
        MessageRequest(
            thread_id="thread",
            content="B",
            model_key="model-b",
            cache_epoch=10,
            previous_structure_fingerprint="sha256:structure",
            previous_model_config_fingerprint=first.initial_state["model_config_fingerprint"],
        )
    )

    assert second.initial_state["cache_epoch"] == 11
    assert second.initial_state["cache_boundary_reasons"] == ["model_config_changed"]
    assert second.initial_state["model_config_fingerprint"] != first.initial_state["model_config_fingerprint"]


@pytest.mark.asyncio
async def test_explicit_model_switch_is_a_visible_boundary() -> None:
    first = await prepare_invocation(
        MessageRequest(
            thread_id="thread",
            content="first",
            model_key="model-a",
            previous_structure_fingerprint="sha256:structure",
        )
    )
    explicit = await prepare_invocation(
        MessageRequest(
            thread_id="thread",
            content="explicit",
            model_key="model-b",
            cache_epoch=4,
            previous_structure_fingerprint="sha256:structure",
            previous_model_config_fingerprint=first.initial_state["model_config_fingerprint"],
        )
    )
    assert explicit.initial_state["cache_epoch"] == 5
    assert "model_config_changed" in explicit.initial_state["cache_boundary_reasons"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("task_builder", "epoch", "reasons"),
    [
        # 任务画布的项目指令在 system 里，变了要在首次调用前推进 epoch。
        (True, 13, ["model_config_changed"]),
        # 分段管线的根规则在快照段，周期内不变，等压缩或新对话生效。
        (False, 12, []),
    ],
)
async def test_project_instructions_change_rotates_epoch_only_outside_the_cycle(
    monkeypatch, task_builder, epoch, reasons
) -> None:
    snapshots = iter(
        [
            {
                "content": "rule-a",
                "fingerprint": "sha256:rule-a",
                "source_path": "AGENT.md",
                "source_kind": "workspace_root",
                "byte_count": 6,
            },
            {
                "content": "rule-b",
                "fingerprint": "sha256:rule-b",
                "source_path": "AGENTS.md",
                "source_kind": "workspace_root",
                "byte_count": 6,
            },
        ]
    )

    async def fake_project_instructions(_thread_id: str, **_kwargs):
        return next(snapshots)

    monkeypatch.setattr(
        "app.api.agent.invocation.load_project_instructions",
        fake_project_instructions,
    )
    first = await prepare_invocation(
        MessageRequest(
            thread_id="thread",
            content="first",
            cache_epoch=12,
            previous_structure_fingerprint="sha256:structure",
            task_builder=task_builder,
        )
    )
    second = await prepare_invocation(
        MessageRequest(
            thread_id="thread",
            content="second",
            cache_epoch=12,
            previous_structure_fingerprint="sha256:structure",
            previous_model_config_fingerprint=first.initial_state["model_config_fingerprint"],
            task_builder=task_builder,
        )
    )

    assert first.initial_state["project_agent_instructions"] == "rule-a"
    assert second.initial_state["project_agent_instructions"] == "rule-b"
    assert second.initial_state["cache_epoch"] == epoch
    assert second.initial_state["cache_boundary_reasons"] == reasons


@pytest.mark.asyncio
async def test_history_and_mode_preflight_coalesce_into_one_increment(monkeypatch) -> None:
    async def fake_project_instructions(_thread_id: str, **_kwargs):
        return {
            "content": "",
            "fingerprint": "",
            "source_path": "",
            "source_kind": "",
            "byte_count": 0,
        }

    monkeypatch.setattr(
        "app.api.agent.invocation.load_project_instructions",
        fake_project_instructions,
    )
    invocation = await prepare_invocation(
        MessageRequest(
            thread_id="thread",
            content="next",
            cache_epoch=8,
            mode_boundary=True,
            history_boundary=True,
        )
    )

    assert invocation.initial_state["cache_epoch"] == 9
    assert invocation.initial_state["cache_boundary_reasons"] == [
        "explicit_mode_boundary",
        "history_rewritten",
    ]


@pytest.mark.asyncio
async def test_host_authority_rebases_stale_frontend_epoch_and_recovers_pending(monkeypatch) -> None:
    class HostAuthorityProxy:
        def __init__(self, _base_url: str):
            pass

        async def read_cache_boundary(self, _thread_id: str):
            return {
                "cache_epoch": 6,
                "structure_fingerprint": "sha256:host-structure",
                "scope_fingerprint": "sha256:host-scope",
                "model_config_fingerprint": "",
                "mode_signature": "agent:lite",
                "cache_snapshot": {"structure_fingerprint": "sha256:host-structure"},
                "cache_boundary_pending": '{"reason":"withdraw","baseCacheEpoch":5}',
            }

    monkeypatch.setattr("app.api.agent.invocation.RustSecurityProxy", HostAuthorityProxy)
    invocation = await prepare_invocation(
        MessageRequest(
            thread_id="thread",
            content="retry after stale UI",
            cache_epoch=4,
            previous_structure_fingerprint="sha256:frontend-structure",
        )
    )

    state = invocation.initial_state
    assert state["cache_epoch"] == 7
    assert state["structure_fingerprint"] == "sha256:host-structure"
    assert state["scope_fingerprint"] == "sha256:host-scope"
    assert state["cache_snapshot"] == {"structure_fingerprint": "sha256:host-structure"}
    assert state["cache_boundary_reasons"] == ["history_rewritten"]


@pytest.mark.asyncio
async def test_initial_allowed_tools_skips_skills_that_omit_the_field(monkeypatch) -> None:
    """`#` 召唤没写 allowed-tools 的 skill 不能把整个请求打成 500。

    这个初值必须在 turn 开始就定好——否则 `<tool_permission_hint>` 中途才进
    system prompt，缓存前缀就漂了。但 allowed-tools 是 SKILL.md 的可选字段，
    多数 skill 不写；缺省的语义是「不额外放宽工具审批」，不是崩。
    """
    registry = SkillRegistry()
    registry.register(SkillMetadata(name="declares", description="声明了工具", allowed_tools=["read_file", "grep"]))
    registry.register(SkillMetadata(name="silent", description="没写 allowed-tools"))
    monkeypatch.setattr("app.api.agent.invocation.get_shared_registry", lambda: registry)

    invocation = await prepare_invocation(
        MessageRequest(
            thread_id="thread",
            content="两个 skill 一起召唤",
            explicit_skills=["silent", "declares"],
            previous_structure_fingerprint="sha256:structure",
        )
    )

    assert invocation.initial_state["skill_allowed_tools"] == ["grep", "read_file"]


@pytest.mark.asyncio
async def test_initial_allowed_tools_empty_when_no_skill_declares_any(monkeypatch) -> None:
    registry = SkillRegistry()
    registry.register(SkillMetadata(name="silent", description="没写 allowed-tools"))
    monkeypatch.setattr("app.api.agent.invocation.get_shared_registry", lambda: registry)

    invocation = await prepare_invocation(
        MessageRequest(
            thread_id="thread",
            content="只召唤没声明的那个",
            explicit_skills=["silent"],
            previous_structure_fingerprint="sha256:structure",
        )
    )

    assert invocation.initial_state["skill_allowed_tools"] == []


@pytest.mark.asyncio
async def test_restored_skill_runtime_restores_allowed_tools_across_turns(monkeypatch) -> None:
    registry = SkillRegistry()
    registry.register(
        SkillMetadata(
            name="restored",
            description="上一轮已加载",
            dir_hash="sha256:current",
            allowed_tools=["terminal", "text_file"],
        )
    )
    registry.register(
        SkillMetadata(
            name="explicit",
            description="本轮显式召唤",
            dir_hash="sha256:explicit",
            allowed_tools=["grep", "text_file"],
        )
    )
    monkeypatch.setattr("app.api.agent.invocation.get_shared_registry", lambda: registry)

    invocation = await prepare_invocation(
        MessageRequest(
            thread_id="thread",
            content="继续上一轮任务",
            explicit_skills=["explicit"],
            skill_runtime_state=[
                SkillRuntimeStateItem(
                    skill_name="restored",
                    fingerprint="sha256:current",
                    last_used_at=1,
                )
            ],
            previous_structure_fingerprint="sha256:structure",
        )
    )

    assert list(invocation.initial_state["invoked_skills"]) == ["restored"]
    assert invocation.initial_state["skill_allowed_tools"] == ["grep", "terminal", "text_file"]


@pytest.mark.asyncio
async def test_invalid_restored_skills_do_not_restore_allowed_tools(monkeypatch) -> None:
    registry = SkillRegistry()
    registry.register(
        SkillMetadata(
            name="changed",
            description="内容已变化",
            dir_hash="sha256:new",
            allowed_tools=["terminal"],
        )
    )
    registry.register(
        SkillMetadata(
            name="disabled",
            description="已禁用",
            dir_hash="sha256:disabled",
            enabled=False,
            allowed_tools=["text_file"],
        )
    )
    monkeypatch.setattr("app.api.agent.invocation.get_shared_registry", lambda: registry)

    invocation = await prepare_invocation(
        MessageRequest(
            thread_id="thread",
            content="继续",
            skill_runtime_state=[
                SkillRuntimeStateItem(skill_name="changed", fingerprint="sha256:old"),
                SkillRuntimeStateItem(skill_name="disabled", fingerprint="sha256:disabled"),
                SkillRuntimeStateItem(skill_name="deleted", fingerprint="sha256:deleted"),
            ],
            previous_structure_fingerprint="sha256:structure",
        )
    )

    assert invocation.initial_state["invoked_skills"] == {}
    assert invocation.initial_state["skill_allowed_tools"] == []


@pytest.mark.asyncio
async def test_code_reference_preloads_target_scope_before_first_model_call(monkeypatch) -> None:
    root = {
        "content": "root",
        "fingerprint": "target:root",
        "ruleset_fingerprint": "rules:root",
        "source_path": "AGENTS.md",
        "source_kind": "workspace_root",
        "byte_count": 4,
        "index": (),
        "index_revision": "index:1",
        "index_complete": True,
    }
    nested = {
        **root,
        "content": "root\n\napi only",
        "fingerprint": "target:api",
        "ruleset_fingerprint": "rules:api",
        "source_path": "services/api/AGENTS.md",
        "source_kind": "workspace_nested",
        "target_path": "services/api/main.py",
    }
    calls = []

    async def fake_project_instructions(_thread_id: str, **kwargs):
        calls.append(kwargs)
        return nested if kwargs.get("tool_path") else root

    monkeypatch.setattr(
        "app.api.agent.invocation.load_project_instructions",
        fake_project_instructions,
    )
    invocation = await prepare_invocation(
        MessageRequest(
            thread_id="thread-code-ref",
            content="修改这里",
            code_references=[
                CodeReferenceItem(
                    path="services/api/main.py",
                    start_line=1,
                    end_line=1,
                    text="print('x')",
                )
            ],
        )
    )

    assert calls == [
        {"include_index": True},
        {
            "tool_path": "services/api/main.py",
            "external_baseline": True,
        },
    ]
    assert invocation.initial_state["project_agent_instructions"] == "root\n\napi only"
    assert invocation.initial_state["project_instruction_active_snapshots"] == [nested]


def _host_rejection(message: str) -> httpx.HTTPStatusError:
    request = httpx.Request("POST", "http://host/secure/project-instructions/read")
    response = httpx.Response(
        400,
        request=request,
        json={"success": False, "error": {"type": "Validation", "message": message}},
    )
    return httpx.HTTPStatusError("400", request=request, response=response)


@pytest.mark.asyncio
async def test_oversized_agents_md_skips_rules_instead_of_failing_the_turn(monkeypatch) -> None:
    async def rejecting_project_instructions(_thread_id: str, **_kwargs):
        raise _host_rejection("Validation error: PROJECT_INSTRUCTIONS_FILE_TOO_LARGE: AGENTS.md exceeds 32768 bytes")

    monkeypatch.setattr(
        "app.api.agent.invocation.load_project_instructions",
        rejecting_project_instructions,
    )
    invocation = await prepare_invocation(MessageRequest(thread_id="thread-big-rules", content="hi"))

    assert invocation.initial_state["project_agent_instructions"] == ""
    assert [issue["reason"] for issue in invocation.project_instruction_issues] == ["file_too_large"]
    assert "AGENTS.md exceeds 32768 bytes" in invocation.project_instruction_issues[0]["detail"]


@pytest.mark.asyncio
async def test_failed_reference_scope_falls_back_to_root_rules(monkeypatch) -> None:
    root = {
        "content": "root",
        "fingerprint": "target:root",
        "ruleset_fingerprint": "rules:root",
        "source_path": "AGENTS.md",
        "source_kind": "workspace_root",
        "byte_count": 4,
        "index": (),
        "index_revision": "",
        "index_complete": True,
    }

    async def fake_project_instructions(_thread_id: str, **kwargs):
        if kwargs.get("tool_path"):
            raise ValueError("Project instruction chain fingerprint mismatch")
        return root

    monkeypatch.setattr(
        "app.api.agent.invocation.load_project_instructions",
        fake_project_instructions,
    )
    invocation = await prepare_invocation(
        MessageRequest(
            thread_id="thread-ref-fail",
            content="改这里",
            code_references=[CodeReferenceItem(path="a/b.py", start_line=1, end_line=1, text="x")],
        )
    )

    assert invocation.initial_state["project_agent_instructions"] == "root"
    assert [issue["reason"] for issue in invocation.project_instruction_issues] == ["invalid_snapshot"]


@pytest.mark.asyncio
async def test_user_message_is_returned_exactly_as_sent_for_replay() -> None:
    invocation = await prepare_invocation(
        MessageRequest(
            thread_id="thread-definition",
            content="改这里",
            explicit_skills=["pdf"],
            code_references=[CodeReferenceItem(path="a.py", start_line=1, end_line=1, text="x")],
            history=[
                HistoryItem(type="human", role="user", content="上一轮", definition_state={"v": 1, "keys": {}}),
                HistoryItem(type="ai", role="assistant", content="好"),
            ],
        )
    )

    content = invocation.effective_content
    assert invocation.messages[-1].content == content
    head, rest = content.split("</definition-head>\n", 1)
    body, foot = rest.split("</definition-body>\n", 1)
    assert head.startswith("<definition-head>\ntime: ") and "\nreferences:\n  [Referenced code context]" in head
    assert body == "<definition-body>\n改这里\n"
    assert foot.startswith("<definition-foot>\nrequested_skills: ")
    # time / references 每轮重发，不进 definition_state。
    assert not {"time", "references"} & set(invocation.definition_state["keys"])


@pytest.mark.asyncio
async def test_resume_has_no_user_message_to_write_back() -> None:
    invocation = await prepare_invocation(
        MessageRequest(
            thread_id="thread-definition-resume",
            content="",
            resume=True,
            history=[HistoryItem(type="human", role="user", content="摘要")],
        )
    )

    assert invocation.definition_state is None


@pytest.mark.asyncio
async def test_head_keys_are_sent_once_and_resent_after_history_trim(monkeypatch) -> None:
    monkeypatch.setattr("app.api.agent.definition_message.scope_value", lambda _info: "工作区 D:/w")

    async def ask(history):
        return await prepare_invocation(MessageRequest(thread_id="thread-head", content="继续", history=history))

    first = await ask([])
    assert "\nscope: 工作区 D:/w\n" in first.effective_content
    sent = [
        HistoryItem(
            type="human", role="user", content=first.effective_content, definition_state=first.definition_state
        ),
        HistoryItem(type="ai", role="assistant", content="好"),
    ]
    second = await ask(sent)
    assert "\nscope:" not in second.effective_content
    assert "scope" not in second.definition_state["keys"]

    trimmed = [HistoryItem(type="human", role="user", content="摘要"), sent[1]]
    third = await ask(trimmed)
    assert "\nscope: 工作区 D:/w\n" in third.effective_content


@pytest.mark.asyncio
async def test_snapshot_keys_follow_the_cycle_baseline(monkeypatch) -> None:
    stored: dict = {}

    class CycleProxy:
        def __init__(self, _base_url: str):
            pass

        async def read_cache_boundary(self, _thread_id: str):
            return {}

        async def read_context_cycle(self, _thread_id: str):
            return stored or None

    async def catalog(_thread_id: str) -> str:
        return "<available_subagents>\n[1]\n</available_subagents>"

    monkeypatch.setattr("app.api.agent.invocation.RustSecurityProxy", CycleProxy)
    monkeypatch.setattr("app.api.agent.invocation.subagent_catalog_text", catalog)

    async def ask():
        return await prepare_invocation(MessageRequest(thread_id="thread-cycle", content="继续"))

    # 没有周期：agent 节点会按当前状态开新周期，目录进快照，head 不重复。
    fresh = await ask()
    assert "subagents:" not in fresh.effective_content
    assert fresh.initial_state["subagent_catalog"].startswith("<available_subagents>")
    assert fresh.initial_state["context_cycle"] is None

    # 周期快照里还没有目录：本轮 head 补发，并沿用库里的周期。
    stored.update(
        start_cycle(
            anchor="", snapshot="快照", baseline={"subagents": None, MODE_PROFILE_KEY: _AGENT_PROFILE}
        ).to_payload()
    )
    changed = await ask()
    assert "\nsubagents:\n  <available_subagents>" in changed.effective_content
    assert changed.initial_state["context_cycle"]["cycle_id"] == stored["cycle_id"]

    # 周期内新增用户偏好：head 补发，system 快照不动。
    monkeypatch.setattr(
        config,
        "prompt_overrides",
        [{"pipeline": "agent", "slot": "role", "enabled": True, "content": "不要列出工具", "updated_at": "t1"}],
    )
    added = await ask()
    assert "\npreferences:\n  <user_preferences>" in added.effective_content
    assert added.definition_state["keys"]["preferences"]


def _mode_switch_proxy(cycle: dict | None):
    class ModeSwitchProxy:
        def __init__(self, _base_url: str):
            pass

        async def read_cache_boundary(self, _thread_id: str):
            return {
                "cache_epoch": 5,
                "mode_signature": "agent:lite",
                "cache_boundary_pending": '{"reason":"mode_switch","baseCacheEpoch":5}',
            }

        async def read_context_cycle(self, _thread_id: str):
            return cycle

    return ModeSwitchProxy


def _switch_to_chat(**overrides) -> MessageRequest:
    return MessageRequest(
        thread_id="thread-mode",
        content="只看看",
        chat_mode="chat",
        mode_signature="chat",
        mode_boundary=True,
        cache_epoch=5,
        history=[HistoryItem(role="user", content="earlier"), HistoryItem(role="assistant", content="ok")],
        **overrides,
    )


@pytest.fixture
def fake_mode_value(monkeypatch) -> list[dict]:
    calls: list[dict] = []

    async def mode_value(_builder, _tools, *, frozen, live):
        calls.append({"frozen": frozen, "live": live})
        return f"当前为 {live['chat_mode']} 模式"

    monkeypatch.setattr("app.api.agent.invocation.mode_value", mode_value)
    monkeypatch.setattr("app.api.agent.invocation.registered_tools", lambda: [])
    monkeypatch.setattr("app.api.agent.invocation._get_engine", lambda: None)
    return calls


@pytest.mark.asyncio
async def test_mode_switch_inside_the_cycle_goes_to_head_without_a_boundary(monkeypatch, fake_mode_value) -> None:
    cycle = start_cycle(anchor="", snapshot="快照", baseline={MODE_PROFILE_KEY: _AGENT_PROFILE}).to_payload()
    monkeypatch.setattr("app.api.agent.invocation.RustSecurityProxy", _mode_switch_proxy(cycle))

    invocation = await prepare_invocation(_switch_to_chat())

    state = invocation.initial_state
    assert state["cache_boundary_reasons"] == []
    assert state["cache_epoch"] == 5
    assert state["context_cycle"]["cycle_id"] == cycle["cycle_id"]
    assert state["mode_signature"] == "chat"
    assert "\nmode: 当前为 chat 模式\n" in invocation.effective_content
    assert invocation.definition_state["keys"]["mode"]
    assert fake_mode_value == [
        {"frozen": _AGENT_PROFILE, "live": {**_AGENT_PROFILE, "chat_mode": "chat", "mode_signature": "chat"}}
    ]


@pytest.mark.asyncio
async def test_mode_switch_without_a_cycle_still_rotates_the_epoch(monkeypatch, fake_mode_value) -> None:
    monkeypatch.setattr("app.api.agent.invocation.RustSecurityProxy", _mode_switch_proxy(None))

    invocation = await prepare_invocation(_switch_to_chat())

    assert invocation.initial_state["cache_epoch"] == 6
    assert invocation.initial_state["cache_boundary_reasons"] == [
        "explicit_mode_boundary",
        "history_rewritten",
        "missing_structure_fingerprint",
        "mode_signature_changed",
    ]
    assert "\nmode:" not in invocation.effective_content
    assert fake_mode_value == []


@pytest.mark.asyncio
async def test_switching_back_to_the_cycle_mode_clears_the_mode_key(monkeypatch, fake_mode_value) -> None:
    cycle = start_cycle(anchor="", snapshot="快照", baseline={MODE_PROFILE_KEY: _AGENT_PROFILE}).to_payload()
    monkeypatch.setattr("app.api.agent.invocation.RustSecurityProxy", _mode_switch_proxy(cycle))
    history = [
        HistoryItem(role="user", content="earlier", definition_state={"v": 1, "keys": {"mode": "sha256:chat"}}),
        HistoryItem(role="assistant", content="ok"),
    ]

    invocation = await prepare_invocation(
        MessageRequest(thread_id="thread-mode", content="改吧", mode_signature="agent:lite", history=history)
    )

    assert "\nmode: (none)\n" in invocation.effective_content
    assert invocation.initial_state["cache_boundary_reasons"] == []
    assert fake_mode_value == []


def _docx_history(**tool_fields) -> list[HistoryItem]:
    return [
        HistoryItem(role="user", content="看看报告"),
        HistoryItem(
            role="assistant",
            content="",
            tool_calls=[{"id": "c1", "name": "pdf_read", "args": {"path": "report.docx"}}],
        ),
        HistoryItem(role="tool", content="内容", tool_call_id="c1", **tool_fields),
    ]


@pytest.mark.asyncio
async def test_path_skills_from_history_go_to_the_skills_key(monkeypatch) -> None:
    from app.agent.prompts.definition import render_reminder, value_fingerprint
    from app.agent.prompts.definition_providers import skills_value

    registry = SkillRegistry()
    registry.register(SkillMetadata(name="docx", description="Word 文档", paths=["**/*.docx"]))
    monkeypatch.setattr("app.api.agent.invocation.get_shared_registry", lambda: registry)
    value = skills_value(["docx"], [])

    fresh = await prepare_invocation(MessageRequest(thread_id="thread-skills", content="继续", history=_docx_history()))
    assert "\nskills:\n  Paths touched this turn activated these skills" in fresh.effective_content
    assert fresh.initial_state["active_skills"] == ["docx"]
    assert fresh.initial_state["definition_seen"]["skills"] == value_fingerprint(value)

    # 上一轮已在工具结果的 reminder 里告诉过模型：head 不重复，回放时 reminder 拼回结果末尾。
    told = _docx_history(
        definition_reminder=render_reminder({"skills": value}),
        definition_state={"v": 1, "keys": {"skills": value_fingerprint(value)}},
    )
    again = await prepare_invocation(MessageRequest(thread_id="thread-skills", content="继续", history=told))
    assert "skills:" not in again.effective_content
    [tool_message] = [m for m in again.messages if m.type == "tool"]
    assert tool_message.content == f"内容\n\n{render_reminder({'skills': value})}"


@pytest.mark.asyncio
async def test_client_reported_workspace_keys_go_to_the_head(monkeypatch) -> None:
    from app.agent.prompts.workspace_head import LITE_TODO_REMINDER, opennow_value

    scope = {"workspace_kind": "local", "active_workspace": "D:\\w"}

    async def fake_scope(_previous_fingerprint: str = ""):
        return scope, "sha256:scope", False

    monkeypatch.setattr("app.api.agent.invocation.create_scope_snapshot", fake_scope)
    files = [{"path": "D:\\w\\src\\a.ts", "focused": True}, {"path": "D:\\w\\b.ts"}]
    reported = await prepare_invocation(
        MessageRequest(
            thread_id="thread-workspace",
            content="继续",
            todos=[{"content": "改接口", "status": "in_progress"}],
            open_files=files,
            recent_edits=["D:\\w\\b.ts", "C:\\other\\x.ts"],
        )
    )
    head = reported.effective_content
    assert f"\ntodos: <todos(1/1):改接口> {LITE_TODO_REMINDER}\n" in head
    assert "\nopennow:\n  src/a.ts (focused)\n  b.ts\n" in head
    assert "\nrecent_edits: b.ts\n" in head

    # 没上报的键不适用：模型看到的保持原样，不写清空。
    silent = await prepare_invocation(
        MessageRequest(
            thread_id="thread-workspace",
            content="继续",
            history=[HistoryItem(role="user", content="上一条", definition_state=reported.definition_state)],
        )
    )
    assert not {"todos:", "opennow:", "recent_edits:"} & set(silent.effective_content.split())

    # 上报为空：模型看到过的清空；没变的不重复。
    cleared = await prepare_invocation(
        MessageRequest(
            thread_id="thread-workspace",
            content="继续",
            history=[HistoryItem(role="user", content="上一条", definition_state=reported.definition_state)],
            todos=[],
            open_files=files,
            recent_edits=[],
        )
    )
    assert "\ntodos: (none)\n" in cleared.effective_content
    assert "\nrecent_edits: (none)\n" in cleared.effective_content
    assert "opennow" not in cleared.effective_content
    assert opennow_value([], scope) == ""


@pytest.mark.asyncio
async def test_complex_mode_leaves_todos_to_the_harness(monkeypatch) -> None:
    monkeypatch.setattr("app.api.agent.invocation.resolve_harness", lambda *_args, **_kwargs: True)
    invocation = await prepare_invocation(
        MessageRequest(
            thread_id="thread-complex-todos",
            content="继续",
            harness=True,
            todos=[{"content": "改接口", "status": "in_progress"}],
        )
    )
    assert "todos:" not in invocation.effective_content


@pytest.mark.asyncio
async def test_interrupt_goes_to_the_head_once_and_is_not_tracked() -> None:
    record = {"reason": "user_insert", "stage": "generating", "partial_output": True}
    invocation = await prepare_invocation(
        MessageRequest(thread_id="thread-interrupt", content="先改这个", interrupt=record)
    )
    head = invocation.effective_content
    assert (
        "\ninterrupt: user_insert · while generating the reply · the user inserted this message while the previous turn was in progress\n"
        in head
    )
    assert "interrupt" not in (invocation.definition_state or {}).get("keys", {})

    following = await prepare_invocation(
        MessageRequest(
            thread_id="thread-interrupt",
            content="继续",
            history=[HistoryItem(role="user", content=head, definition_state=invocation.definition_state)],
        )
    )
    assert "interrupt:" not in following.effective_content


@pytest.mark.asyncio
async def test_task_builder_keeps_the_legacy_user_message() -> None:
    invocation = await prepare_invocation(
        MessageRequest(thread_id="thread-legacy", content="搭个流程", task_builder=True, explicit_skills=["pdf"])
    )

    assert "<definition-" not in invocation.effective_content
    assert invocation.effective_content.startswith("搭个流程")
    assert invocation.definition_state is None
