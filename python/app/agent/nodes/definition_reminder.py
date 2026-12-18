"""轮内 head 键变化：写成 `<definition-reminder>` 追加在触发它的工具结果末尾（方案 §5.3）。

两类触发：工具读写路径激活了新技能（写在触发的那条）；本批工具执行期间 MCP 服务器索引变了
（设置页启停 / 删除 / 新增，写在本批第一条），或本批有 ``issue`` 工具、本人待办计数（``inbox``）变了
（同样写在本批第一条）。同一批多个变化时合成一个 reminder。
追加后的结果与 reminder 分开回传前端
（`tool_result_reminder`），前端存进该工具段的 metadata，回放时由
`definition.tool_result_content` 按同一规则拼回，逐字节一致；reminder 的
definitionState 随历史交回，下一轮 head 不重复。

同一帧还带可选的 ``model_content``：被截断或预算裁剪过的结果在模型里的正文，
前端存为 ``metadata.modelContent``，回放优先用它（收尾方案 R1）。产图工具的附图决定也走这一帧
（``image_injection``，见 ``image_injection_replay``）。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.agent.constants import TOOL_RESULT_INVOKED_KEY
from app.agent.eventbus.dispatch import dispatch
from app.agent.eventbus.names import CUSTOM_EVENT_TOOL_RESULT_REMINDER
from app.agent.prompts.definition import (
    HEAD_VALUES_STATE_KEY,
    SEEN_STATE_KEY,
    advance_seen,
    decide_head,
    escape_definition_tags,
    remember_head_values,
    render_reminder,
    tool_result_content,
)
from app.agent.prompts.definition_keys import HEAD_INBOX, HEAD_MCP, HEAD_TODOS
from app.agent.prompts.definition_providers import (
    IN_TURN_PROVIDERS,
    TOOL_PATHS,
    TOOL_RESULT,
    HeadProvider,
    ProviderValue,
    compute_values,
)
from app.agent.prompts.inbox_head import (
    INBOX_TOOL_RESULT_PROVIDER,
    SURFACE_CTX_KEY,
    TOOL_NAMES_CTX_KEY,
    UNATTENDED_CTX_KEY,
)
from app.agent.prompts.mcp_head import MCP_TOOL_RESULT_PROVIDER
from app.agent.prompts.workspace_head import lite_todos_head
from app.agent.services.ability_visibility import mode_metadata_from_state
from app.agent.services.image_injection import ToolImageInjection
from app.agent.services.image_injection_constants import IMAGE_INJECTION_META_KEY
from app.agent.services.tool_call_utils import file_paths_from_input
from app.agent.skill_identity import verbatim_call_ids
from app.primitives.config import RunnableConfig
from app.primitives.messages import BaseMessage, ToolMessage
from app.tools.todo_tool import TODO_TOOL_NAME, normalize_todos

#: 每批工具结果后都重算的提供者（不看路径）。
TOOL_RESULT_PROVIDERS: tuple[HeadProvider, ...] = (MCP_TOOL_RESULT_PROVIDER, INBOX_TOOL_RESULT_PROVIDER)
#: reminder 里同时要记进 ``HEAD_VALUES_STATE_KEY`` 的键（压缩后的补发不重算它们）。
_REMEMBERED_REMINDER_KEYS = frozenset({HEAD_MCP, HEAD_INBOX})


def escape_tool_messages(messages: list[BaseMessage]) -> list[BaseMessage]:
    """工具结果里的分段标签转义，保证工具结果里只有系统追加的 reminder 是真的（方案 §3.5）。"""
    escaped: list[BaseMessage] = []
    for message in messages:
        content = message.content
        if isinstance(message, ToolMessage) and isinstance(content, str):
            text = escape_definition_tags(content)
            if text != content:
                message = message.model_copy(update={"content": text})
        escaped.append(message)
    return escaped


def _tool_names(executed: list[tuple[Any, dict[str, Any]]]) -> dict[str, str]:
    return {str(result.get("tool_call_id") or ""): str(result.get("tool_name") or "") for _, result in executed}


async def _dispatch_frame(payload: dict[str, Any], config: RunnableConfig) -> None:
    await dispatch(CUSTOM_EVENT_TOOL_RESULT_REMINDER, payload)


async def announce_model_contents(
    model_contents: Mapping[str, str],
    executed: list[tuple[Any, dict[str, Any]]],
    config: RunnableConfig,
    *,
    skip_call_id: str = "",
) -> None:
    """只有 ``model_content``、没有 reminder 的结果也发一帧；已随 reminder 一起发过的跳过。"""
    names = _tool_names(executed)
    for call_id, content in model_contents.items():
        if call_id and call_id != skip_call_id:
            await _dispatch_frame(
                {"call_id": call_id, "tool": names.get(call_id, ""), "model_content": content}, config
            )


async def announce_image_injection(outcome: ToolImageInjection | None, config: RunnableConfig) -> None:
    """本批有产图工具时，把附图决定随第一个产图调用发一帧；前端落库，下一轮回放照它从缓存重建。"""
    if outcome is not None and outcome.call_id:
        await _dispatch_frame({"call_id": outcome.call_id, IMAGE_INJECTION_META_KEY: outcome.meta()}, config)


def _trigger_call_id(
    executed: list[tuple[Any, dict[str, Any]]],
    skill_registry: Any,
    newly_active: set[str],
) -> str:
    """本批里第一个读写路径激活了新技能的调用；要原样透传的 Skill 结果（Q279）不往它末尾接 reminder。"""
    verbatim = verbatim_call_ids(executed)
    for _, result in executed:
        if str(result.get("tool_call_id") or "") in verbatim:
            continue
        paths = file_paths_from_input(result.get("tool_input"))
        if paths and newly_active & set(skill_registry.check_conditional_paths(paths)):
            return str(result.get("tool_call_id") or "")
    return ""


async def _skill_values(
    state: Mapping[str, Any],
    update: Mapping[str, Any],
    executed: list[tuple[Any, dict[str, Any]]],
    skill_registry: Any,
) -> tuple[str, dict[str, ProviderValue]]:
    """路径激活了新技能时：触发它的 ``call_id`` 与重算的技能键；没有时为 ``("", {})``。"""
    if skill_registry is None:
        return "", {}
    before = set(state.get("active_skills") or [])
    after = set(update.get("active_skills", before))
    newly_active = after - before
    if not newly_active:
        return "", {}
    call_id = _trigger_call_id(executed, skill_registry, newly_active)
    if not call_id:
        return "", {}
    ctx = {
        "skill_registry": skill_registry,
        "active_skills": sorted(after),
        "explicit_skills": state.get("explicit_skills") or [],
        "invoked_skills": update.get("invoked_skills", state.get("invoked_skills") or {}),
        "skill_allowed_tools": update.get("skill_allowed_tools", state.get("skill_allowed_tools") or []),
    }
    return call_id, await compute_values(IN_TURN_PROVIDERS, TOOL_PATHS, ctx)


def _tool_result_ctx(state: Mapping[str, Any], executed: list[tuple[Any, dict[str, Any]]]) -> dict[str, Any]:
    """``TOOL_RESULT`` 提供者的上下文：模式字段、来源面与无人值守，以及本批执行过的工具名。"""
    return {
        **mode_metadata_from_state(state),
        SURFACE_CTX_KEY: state.get(SURFACE_CTX_KEY),
        UNATTENDED_CTX_KEY: bool(state.get(UNATTENDED_CTX_KEY)),
        TOOL_NAMES_CTX_KEY: frozenset(name for name in _tool_names(executed).values() if name),
    }


def _first_result_call_id(executed: list[tuple[Any, dict[str, Any]]]) -> str:
    return next((str(result.get("tool_call_id") or "") for _, result in executed if result.get("tool_call_id")), "")


def _remember(state: Mapping[str, Any], update: dict[str, Any], entries: Mapping[str, str | None]) -> None:
    remembered = {key: value for key, value in entries.items() if key in _REMEMBERED_REMINDER_KEYS}
    if remembered:
        base = {HEAD_VALUES_STATE_KEY: update.get(HEAD_VALUES_STATE_KEY, state.get(HEAD_VALUES_STATE_KEY))}
        update.update(remember_head_values(base, remembered))


def _remember_lite_todos(
    state: Mapping[str, Any], update: dict[str, Any], executed: list[tuple[Any, dict[str, Any]]]
) -> None:
    """工具回执已有最新进度；只刷新压缩补发值，不追加重复的 reminder 或伪造已发指纹。"""
    if state.get("harness"):
        return
    for _, result in reversed(executed):
        if (
            result.get("tool_name") != TODO_TOOL_NAME
            or not result.get("success")
            or not result.get(TOOL_RESULT_INVOKED_KEY)
        ):
            continue
        raw = (result.get("tool_input") or {}).get("todos")
        if not isinstance(raw, list):
            continue
        todos = normalize_todos(raw)
        if raw and not todos:  # 非空但全部无效：工具拒绝了这次写入，不是清空。
            continue
        value = lite_todos_head([(item["content"], item["status"]) for item in todos])
        base = {HEAD_VALUES_STATE_KEY: update.get(HEAD_VALUES_STATE_KEY, state.get(HEAD_VALUES_STATE_KEY))}
        update.update(remember_head_values(base, {HEAD_TODOS: value}))
        return


async def apply_definition_reminder(
    state: Mapping[str, Any],
    update: dict[str, Any],
    executed: list[tuple[Any, dict[str, Any]]],
    skill_registry: Any,
    config: RunnableConfig,
    model_contents: Mapping[str, str] | None = None,
) -> str:
    """轮内变化的键写进工具结果，并更新 *update*：路径激活新技能时写在触发的那条，
    只有 MCP 索引变了时写在本批第一条。

    返回已发出 reminder 帧的 ``call_id``（没发为空串）；该条的 ``model_content`` 随同一帧发出。
    """
    seen = state.get(SEEN_STATE_KEY)
    if not isinstance(seen, Mapping):
        return ""
    _remember_lite_todos(state, update, executed)
    call_id, current = await _skill_values(state, update, executed, skill_registry)
    current.update(await compute_values(TOOL_RESULT_PROVIDERS, TOOL_RESULT, _tool_result_ctx(state, executed)))
    call_id = call_id or _first_result_call_id(executed)
    if not call_id:
        return ""
    decision = decide_head(current, seen)
    if not decision.entries:
        return ""
    reminder = render_reminder(decision.entries)
    messages = list(update.get("messages") or [])
    for index, message in enumerate(messages):
        if isinstance(message, ToolMessage) and message.tool_call_id == call_id and isinstance(message.content, str):
            messages[index] = message.model_copy(update={"content": tool_result_content(message.content, reminder)})
            break
    else:
        return ""
    update["messages"] = messages
    update[SEEN_STATE_KEY] = advance_seen(seen, decision.state)
    _remember(state, update, decision.entries)
    payload: dict[str, Any] = {
        "call_id": call_id,
        "tool": _tool_names(executed).get(call_id, ""),
        "reminder": reminder,
        "definition_state": decision.state,
    }
    if model_contents and call_id in model_contents:
        payload["model_content"] = model_contents[call_id]
    await _dispatch_frame(payload, config)
    return call_id


async def finish_definition_frames(
    state: Mapping[str, Any],
    update: dict[str, Any],
    executed: list[tuple[Any, dict[str, Any]]],
    skill_registry: Any,
    config: RunnableConfig,
    model_contents: Mapping[str, str],
) -> None:
    """工具批次收尾：先写 reminder（没有技能注册表时只看 MCP），再补发其余结果的 ``model_content`` 帧。"""
    reminded = await apply_definition_reminder(state, update, executed, skill_registry, config, model_contents)
    await announce_model_contents(model_contents, executed, config, skip_call_id=reminded)
