"""键名只在 definition_keys 定义一次（L6），Complex 与 Lite 的 todos 截断口径一致（L7）。"""

from __future__ import annotations

from app.agent.nodes import system_message
from app.agent.prompts import definition, definition_keys, harness_messages
from app.agent.prompts.harness_messages import plan_progress_value
from app.agent.prompts.workspace_head import TODOS_ALL_DONE, TODOS_MARKER_NAME_MAX, todos_value
from app.api.agent.contracts import TodoSnapshotItem
from app.api.agent.definition_message import TURN_PROVIDERS


def _declared(prefix: str) -> set[str]:
    return {
        value for name, value in vars(definition_keys).items() if name.startswith(prefix) and isinstance(value, str)
    }


def test_every_named_key_is_whitelisted_once() -> None:
    assert len(set(definition_keys.HEAD_KEYS)) == len(definition_keys.HEAD_KEYS)
    assert len(set(definition_keys.FOOT_KEYS)) == len(definition_keys.FOOT_KEYS)
    assert _declared("HEAD_") == set(definition_keys.HEAD_KEYS)
    assert _declared("FOOT_") == set(definition_keys.FOOT_KEYS)


def test_callers_share_the_same_key_objects() -> None:
    assert definition.HEAD_KEYS is definition_keys.HEAD_KEYS
    assert definition.FOOT_KEYS is definition_keys.FOOT_KEYS
    assert definition.SNAPSHOT_HEAD_KEYS is definition_keys.SNAPSHOT_HEAD_KEYS
    assert system_message.FOOT_HARNESS is definition_keys.FOOT_HARNESS
    assert harness_messages.HEAD_TASK is definition_keys.HEAD_TASK
    assert {provider.key for provider in TURN_PROVIDERS} <= set(definition_keys.HEAD_KEYS)


#: 没有轮初提供者、由系统消息写出的 head 键；新增键必须登记在这里或 `TURN_PROVIDERS` 里。
#: task 也由 Harness 的系统消息写，但续跑时轮初有提供者，不在此列。
_SYSTEM_WRITTEN_HEAD_KEYS = {
    definition_keys.HEAD_FROM: "独立子代理的消息由子代理管线写明 body 来源",
}
#: 不分段管线里不加标记的 foot 键：只随用户消息一起发出，或正文自带说明。
#: 新增 foot 键必须在 `LEGACY_LABELS` 配标记，或在这里写明理由。
_UNLABELED_FOOT_KEYS = {
    definition_keys.FOOT_REQUESTED_SKILLS: "用户消息的 foot，不单独成条",
    definition_keys.FOOT_REQUESTED_CAPABILITIES: "用户消息的 foot，不单独成条；不分段管线不写它",
    definition_keys.FOOT_REQUESTED_PACK: "用户消息的 foot，不单独成条；与 requested_capabilities 同处写出，不分段管线不写它",
    definition_keys.FOOT_MENTIONED_COLLEAGUES: "用户消息的 foot，不单独成条；与 requested_pack 同处写出，不分段管线不写它",
    definition_keys.FOOT_PLAN: "用户消息的 foot，不单独成条",
    definition_keys.FOOT_NOTICE: "用户消息的 foot，不单独成条",
    definition_keys.FOOT_SUBAGENT_USER_DIALOG: "用户消息的 foot，不单独成条",
    definition_keys.FOOT_SUBAGENT_RESULTS: "结论送达的正文自带说明",
    definition_keys.FOOT_FORK: "分叉指令的正文自带说明",
    definition_keys.FOOT_PEER_MESSAGE: "只在轮初成条；不分段管线由 _legacy_user_content 前置 PEER_FOOT_GUIDE",
    definition_keys.FOOT_CONTEXT_RESET: "压缩恢复只在分段管线里发出",
    definition_keys.FOOT_QUESTION_ANSWERS: "回传轮的 foot，正文自带说明；不分段管线（团队 / 任务画布）没有主从对话",
    definition_keys.FOOT_PLUGIN_RESUME: "插件续跑轮的 foot，宿主常量正文自带说明",
}


def test_every_head_key_has_a_writer() -> None:
    """收尾方案 §4.1：白名单里的键要么有轮初提供者，要么登记为由系统消息写出；两边不重叠。"""
    provided = [provider.key for provider in TURN_PROVIDERS]
    assert len(provided) == len(set(provided))
    assert set(provided).isdisjoint(_SYSTEM_WRITTEN_HEAD_KEYS)
    assert set(provided) | set(_SYSTEM_WRITTEN_HEAD_KEYS) == set(definition_keys.HEAD_KEYS)


def test_every_foot_key_is_classified_for_the_legacy_pipeline() -> None:
    labeled = set(system_message.LEGACY_LABELS)
    assert labeled.isdisjoint(_UNLABELED_FOOT_KEYS)
    assert labeled | set(_UNLABELED_FOOT_KEYS) == set(definition_keys.FOOT_KEYS)


def test_snapshot_and_untracked_keys_are_whitelisted() -> None:
    assert set(definition_keys.SNAPSHOT_HEAD_KEYS) <= set(definition_keys.HEAD_KEYS)
    assert definition_keys.UNTRACKED_HEAD_KEYS <= set(definition_keys.HEAD_KEYS)
    assert not set(definition_keys.SNAPSHOT_HEAD_KEYS) & definition_keys.UNTRACKED_HEAD_KEYS


def test_plan_progress_clips_the_current_todo_like_lite() -> None:
    long_content = "步骤<x> " * TODOS_MARKER_NAME_MAX
    value = plan_progress_value([{"content": long_content, "status": "in_progress"}], 0)
    lite = todos_value([TodoSnapshotItem(content=long_content, status="in_progress")])
    assert value == lite
    name = value.removeprefix("<todos(1/1):").removesuffix(">")
    assert name.endswith("…") and "<" not in name and ">" not in name


def test_plan_progress_keeps_short_content_and_tolerates_a_missing_one() -> None:
    plan = [{"content": "读代码", "status": "completed"}, {"content": "生成报表"}]
    assert plan_progress_value(plan, 1) == "<todos(2/2):生成报表>"
    assert plan_progress_value([{"status": "pending"}], 0) == "<todos(1/1):>"
    assert plan_progress_value(plan, 2) == f"<todos(2/2):{TODOS_ALL_DONE}>"
    assert plan_progress_value([], 0) == ""
    assert plan_progress_value(plan, -1) == ""
