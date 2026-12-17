"""`/stream` 的"参数推导 → initial_state / config 构造"流水线：`GraphInvocation` dataclass + `prepare_invocation()` 工厂。

P7-7/PR3/C5 重构：之前 `message_routes.send_message`（已删除）与
`stream_routes.stream_message` 各自维护一套相同的 25 行装配逻辑：

```
mk = req.model_key
model_config = _build_model_config(...)
chat_mode = _normalize_chat_mode(...)
confirmed_plan = _resolve_confirmed_plan(req)
effective_content = decorate_request_with_plan(...)
images, notice = await _resolve_image_support(...)
initial_state = {...}
config_dict = {...}
```

只在最后一步分叉（plan 模式只发 plan，agent 模式跑 graph，stream 模式还
要做 cancel 注册）。本切片把"前 8 行装配"抽到 `prepare_invocation()`，让
两个 route 函数只做"装配 + 调用 + 收尾"，消除字段顺序漂移的可能性。

**LangGraph 入参 1:1 不变**：`initial_state` 字段集合与默认值与原版完全
一致；字段表在 `invocation_state.py` 的 `build_initial_state`，任何字段添加
都先去那里改一处。缓存边界的预检判定在 `invocation_boundary.py`。
`GraphInvocation`、`resolved_mode_signature` 照旧可以从本模块导入。
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any
from uuid import uuid4

from fastapi import HTTPException

from app.agent.context.cache_boundary import cache_boundary_coordinator
from app.agent.context.cache_boundary_persist import forget_unpersisted
from app.agent.context.cache_boundary_read import read_host_cache_boundary
from app.agent.context.context_cycle import (
    ContextCycle,
    cycle_anchor,
    cycle_mode_profile,
    mode_profile,
    needs_new_cycle,
    read_context_cycle_quietly,
)
from app.agent.context.harness_store import HarnessRevisionConflict, load_active, save_state_cas
from app.agent.context.project_instructions import (
    ProjectInstructionsIssue,
    ProjectInstructionsSnapshot,
    empty_project_instructions,
    load_project_instructions,
    project_instruction_bundle_fingerprint,
    project_instruction_scope_bundle,
    project_instructions_issue,
)
from app.agent.context.token_calibration import seeded_state
from app.agent.harness_protocol import resume_message_text
from app.agent.model_failover import reset_failover_fields
from app.agent.model_slots import SLOT_AGENT, slot_model
from app.agent.nodes.agent_subagent_catalog import subagent_catalog_text
from app.agent.prompts import PromptBuilder, snapshot_head_values
from app.agent.prompts.definition import compose_message, snapshot_baseline, turn_head_values
from app.agent.prompts.definition_keys import FOOT_PEER_MESSAGE, FOOT_PLUGIN_RESUME, FOOT_SUBAGENT_RESULTS
from app.agent.prompts.definition_providers import TURN_START, compute_values, history_skills
from app.agent.prompts.mode_head import HOST_CAPABILITIES_KEY, mode_unchanged, mode_value
from app.agent.prompts.scope_hint import create_scope_snapshot
from app.agent.services.mode_policy import resolve_harness
from app.agent.services.skill_runtime import validate_skill_runtime
from app.agent.services.tool_permissions import permission_manager
from app.agent.team_hooks import share_head_ctx
from app.config import config
from app.hooks.bus import get_shared_hook_event_bus
from app.hooks.events import build_bootstrap_event
from app.llm.proxy.errors import CATEGORY_HARNESS_STALE, conflict_detail
from app.primitives.messages import HumanMessage
from app.security_proxy import RustSecurityProxy
from app.skills.registry import get_shared_registry
from app.tools.conversation_peer import PEER_FOOT_GUIDE
from app.tools.memory_tools import LongTermMemory, load_long_term_memory

from .contracts import HistoryItem, MessageRequest, question_state
from .definition_message import decide_turn_head, refs_head_ctx, resume_turn_content, turn_providers, user_turn_foot
from .deps import GRAPH_RECURSION_LIMIT, _get_engine, registered_tools
from .invocation_boundary import preflight_boundary_reasons, resolved_mode_signature, turn_model_config_fingerprint
from .invocation_state import GraphInvocation, TurnStateInputs, build_initial_state, declared_skill_tools
from .legacy_user_content import _legacy_user_content
from .message_builder import (
    _build_messages,
    _build_model_config,
    _normalize_chat_mode,
    _resolve_confirmed_plan,
    _resolve_image_support,
    resolve_model_vision_support,
)
from .pack_contracts import unapproved_pack_skills


async def load_project_instructions_or_skip(
    thread_id: str, **kwargs: Any
) -> tuple[ProjectInstructionsSnapshot, ProjectInstructionsIssue | None]:
    """轮次入口读规则：读不出来时本轮按未配置继续，原因随流告知用户。

    规则文件超限、被 Host 拒绝或快照校验失败都是工作区内容问题，不应让整轮
    请求以通用错误失败；写前预检（`strict_transport`）不走这里，仍然失败即拦。
    """
    try:
        return await load_project_instructions(thread_id, **kwargs), None
    except Exception as error:  # noqa: BLE001 - 任何加载失败都降级为跳过并告知
        issue = project_instructions_issue(error)
        logging.getLogger(__name__).warning(
            "Project instructions skipped thread=%s reason=%s detail=%s",
            thread_id,
            issue["reason"],
            issue["detail"],
            exc_info=True,
        )
        return empty_project_instructions(), issue


def _history_anchor(history: list[HistoryItem] | None) -> str:
    """与 `context_cycle.message_anchor` 对要发出的消息算出的锚点一致。"""
    for item in history or []:
        kind = item.type or item.role
        if kind in ("human", "user"):
            return "" if item.image_attachments else cycle_anchor(item.content)
        if kind in ("assistant", "ai", "tool"):
            return ""
    return ""


async def _continuing_cycle(req: MessageRequest, profile: dict[str, Any]) -> ContextCycle | None:
    """本轮沿用的上下文周期。库里没有、锚点或模式对不上时返回 None：agent 节点会按当前状态开新周期。"""
    proxy = RustSecurityProxy(config.rust_security_url)
    stored = await read_context_cycle_quietly(proxy, req.thread_id)
    if stored is None or needs_new_cycle(stored, _history_anchor(req.history), profile):
        return None
    return stored


async def _mode_head_value(cycle: ContextCycle | None, profile: dict[str, Any]) -> str:
    """head 的 mode 键：与周期起点模式相同时为空，不构造工具与提示词。"""
    frozen = cycle_mode_profile(cycle)
    # 模式、插件工作台开关与影响工具面的宿主能力都没变时为空；宿主能力只在周期起点冻结进 mode_profile，
    # 不进 mode_signature / CYCLE_DEFINING_FIELDS：周期内变化不开新周期、不改 system 与工具列表（见 mode_head）。
    if frozen is None or mode_unchanged(frozen, profile):
        return ""
    builder = PromptBuilder(engine=_get_engine(), skill_registry=get_shared_registry())
    return await mode_value(builder, registered_tools(), frozen=frozen, live=profile)


async def prepare_invocation(req: MessageRequest) -> GraphInvocation:
    """`/message` 与 `/stream` 共享的"装配前置"流水线。

    **副作用警告**：本函数是"新一轮对话"的唯一入口，因此会翻篇上一轮
    的工具放行（`permission_manager.start_turn`），并读取/规范化 scope
    snapshot。所有请求级 ContextVar 均由两条路由设置并在请求或 SSE 迭代
    结束后 reset，本函数不直接写入，避免跨请求泄漏。

    步骤：

    1. 解析 `requested_model_key` / `model_config` / `chat_mode` /
       `confirmed_plan`；
    2. `decorate_request_with_plan` 改写 user content；
    3. 根据 model 的多模态能力决定是否丢图（`_resolve_image_support` 是 async：
       要查后端 model profile）；丢图时把告知块拼到 content 最前，让模型如实转达
       而不是照着不存在的图作答；
    4. 创建规范化 scope snapshot，并注入 cache epoch/结构状态；
    5. 用上面这些参数构造 `messages` + `initial_state` + `config_dict`。

    返回 `GraphInvocation`，调用方按 `chat_mode` 分叉走 plan 路径或 agent
    路径。
    """
    # 一条用户消息 = 一轮对话：清掉上一轮的「本轮不再询问」，本轮重新确认。
    permission_manager.start_turn(req.thread_id)
    forget_unpersisted(req.thread_id)
    host_boundary = await read_host_cache_boundary(
        RustSecurityProxy(config.rust_security_url), req.thread_id, req.cache_epoch
    )
    host_cache_state, host_cache_epoch = host_boundary.state, host_boundary.epoch
    host_cache_snapshot = host_boundary.snapshot
    requested_model_key = (req.team.lead.model if req.team is not None else None) or req.model_key
    model_config = _build_model_config(requested_model_key, req.model_config_override)
    project_instructions, instruction_issue = await load_project_instructions_or_skip(req.thread_id, include_index=True)
    instruction_issues = [instruction_issue] if instruction_issue else []
    referenced_instruction_snapshots = []
    seen_reference_paths: set[str] = set()
    for reference in req.code_references or []:
        path = reference.path.strip()
        if not path or path in seen_reference_paths:
            continue
        seen_reference_paths.add(path)
        snapshot, issue = await load_project_instructions_or_skip(req.thread_id, tool_path=path, external_baseline=True)
        if issue:
            instruction_issues.append(issue)
        else:
            referenced_instruction_snapshots.append(snapshot)
    requested_instruction_snapshots = referenced_instruction_snapshots or [project_instructions]
    unique_instruction_snapshots: dict[str, dict[str, Any]] = {}
    for snapshot in requested_instruction_snapshots:
        ruleset = str(
            snapshot.get("ruleset_revision") or snapshot.get("ruleset_fingerprint") or snapshot.get("fingerprint") or ""
        )
        unique_instruction_snapshots.setdefault(ruleset, snapshot)
    active_instruction_snapshots = list(unique_instruction_snapshots.values())
    project_instruction_bundle_fp = project_instruction_bundle_fingerprint(active_instruction_snapshots)
    active_project_instruction_content = project_instruction_scope_bundle(active_instruction_snapshots)
    bootstrap_hooks = await get_shared_hook_event_bus().emit(build_bootstrap_event(req.thread_id))
    hook_context_patches = [patch.content for patch in bootstrap_hooks.context_patches]
    hook_run_records = [record.model_dump(mode="json") for record in bootstrap_hooks.runs]
    # 团队与任务画布不走 definition 分段（方案 §10），沿用把附加内容拼进用户输入的旧格式。
    definition_enabled = req.team is None and not req.task_builder
    model_config_fingerprint = turn_model_config_fingerprint(
        req.thread_id,
        model_config,
        definition_enabled=definition_enabled,
        project_instruction_bundle_fp=project_instruction_bundle_fp,
        hook_context_patches=hook_context_patches,
        hook_run_records=hook_run_records,
    )
    chat_mode = _normalize_chat_mode(req.chat_mode)
    confirmed_plan = _resolve_confirmed_plan(req)
    resume_snapshot: dict[str, Any] | None = None
    if req.harness_resume:
        if not config.harness_resume_enabled:
            raise HTTPException(status_code=409, detail=conflict_detail("Harness resume is disabled"))
        resume_snapshot = load_active(req.thread_id, req.harness_plan_id)
        if resume_snapshot is None:
            raise HTTPException(
                status_code=409,
                detail=conflict_detail("No active Harness task can be resumed"),
            )
        if int(resume_snapshot["revision"]) != int(req.harness_revision):
            raise HTTPException(
                status_code=409,
                detail=conflict_detail(
                    (
                        "stale Harness revision: "
                        f"requested {req.harness_revision}, current {resume_snapshot['revision']}"
                    ),
                    category=CATEGORY_HARNESS_STALE,
                ),
            )
        try:
            resume_snapshot = save_state_cas(
                resume_snapshot,
                thread_id=req.thread_id,
                expected_revision=int(req.harness_revision),
            )
        except HarnessRevisionConflict as exc:
            raise HTTPException(
                status_code=409,
                detail=conflict_detail(str(exc), category=CATEGORY_HARNESS_STALE),
            ) from exc
    is_resume = bool(req.resume or req.harness_resume or req.compact_only)
    explicit_skills = list(dict.fromkeys(req.explicit_skills or []))
    agent_model_key = slot_model(model_config, SLOT_AGENT)
    # 多模态能力只查一次：附件送达、工具面分支、prompt 规则、截图自动注入共用。
    model_supports_vision, _vision_profile = await resolve_model_vision_support(agent_model_key)
    images, dropped_images_notice = (
        (None, "")
        if is_resume
        else await _resolve_image_support(req, agent_model_key, supports_multimodal=model_supports_vision)
    )
    # 办公室对话不注入用户的长期记忆：团队成员只用各自角色的记忆。
    long_term_memory = LongTermMemory() if req.team is not None else await load_long_term_memory(req.thread_id)
    previous_scope_fingerprint = (
        str(resume_snapshot.get("scope_fingerprint") or "")
        if resume_snapshot is not None
        else str(host_cache_state.get("scope_fingerprint") or req.previous_scope_fingerprint or "")
    )
    scope_snapshot, scope_fp, scope_changed = await create_scope_snapshot(previous_scope_fingerprint)
    cache_epoch = max(1, host_cache_epoch, int((resume_snapshot or {}).get("cache_epoch") or 1))
    previous_structure_fingerprint = (
        str(resume_snapshot.get("structure_fingerprint") or "")
        if resume_snapshot is not None
        else str(host_cache_state.get("structure_fingerprint") or req.previous_structure_fingerprint or "")
    )
    resolved_harness = (
        False
        if req.task_builder or req.focus is not None or req.team is not None
        else resolve_harness(
            req.harness and req.plugin_origin is None,
            chat_mode,
            enabled=config.harness_enabled,
            user_text=None if confirmed_plan else req.content,
        )
    )
    mode_signature = resolved_mode_signature(
        chat_mode=chat_mode,
        harness=resolved_harness,
        task_builder=bool(req.task_builder),
        focus=req.focus is not None,
        team=req.team is not None,
    )
    live_profile = mode_profile(
        {
            "chat_mode": chat_mode,
            "harness": resolved_harness,
            "plugin_studio_enabled": req.plugin_studio_enabled,
            "model_supports_vision": model_supports_vision,
            "mode_signature": mode_signature,
            **({HOST_CAPABILITIES_KEY: req.host_capabilities} if req.host_capabilities is not None else {}),
        }
    )
    context_cycle = await _continuing_cycle(req, live_profile) if definition_enabled else None
    boundary_reasons = preflight_boundary_reasons(
        req,
        host_boundary,
        in_cycle=context_cycle is not None,
        harness_resume=resume_snapshot is not None,
        mode_signature=mode_signature,
        model_config_fingerprint=model_config_fingerprint,
        previous_structure_fingerprint=previous_structure_fingerprint,
    )
    # All preflight reasons coalesce into exactly one Sidecar-owned increment.
    # req.cache_epoch is always the pre-boundary baseline, including explicit
    # mode_boundary requests; callers must persist the emitted final value.
    cache_epoch = cache_boundary_coordinator.preflight_epoch(cache_epoch, boundary_reasons)

    skill_registry = get_shared_registry()
    skill_runtime = validate_skill_runtime(req.skill_runtime_state, skill_registry)
    # 插件绑定只在短 Layer-2 prompt 中携带 Skill 名称；不得提升成 explicit_skills，否则 primary 插件正文会流入 system prompt 并破坏整段缓存前缀。
    plugin_bindings = [binding.model_dump(mode="python") for binding in req.plugin_bindings or []]
    # 跨轮恢复的 inline Skill 已经过 registry enabled/context/fingerprint 复核；
    # 正文保留在历史 tool_result（压缩后转为消息附件），配套 allowed-tools 也必须
    # 同时恢复，否则模型看得到上一轮 Skill 指令却会重新触发工具审批。
    # 导入的能力合集带进来的 Skill 不预先放行 allowed-tools（用户 11-18 定）；已在跨轮 runtime 里的照旧恢复。
    pack_unapproved = unapproved_pack_skills(req.explicit_packs)
    permission_skill_names = (set(explicit_skills) - pack_unapproved) | set(skill_runtime)
    initial_skill_allowed_tools = declared_skill_tools(permission_skill_names, skill_registry)

    subagent_catalog = await subagent_catalog_text(req.thread_id) if definition_enabled else ""
    snapshot_values = snapshot_head_values(
        {
            "chat_mode": chat_mode,
            "harness": resolved_harness,
            "plugin_bindings": plugin_bindings,
            "subagent_catalog": subagent_catalog,
            **question_state(req.question_scope),
        }
    )
    # 分段管线里路径激活的技能写在 head 的 skills 键：按要发出的历史碰过的路径和摘要项记下的名单重算。
    initial_active_skills = (
        sorted(set(explicit_skills) | set(history_skills(skill_registry, req.history or [])))
        if definition_enabled
        else explicit_skills.copy()
    )
    head_ctx: dict[str, Any] = {
        "scope_snapshot": scope_snapshot,
        "active_instructions": active_project_instruction_content,
        "root_instructions": str(project_instructions.get("content") or ""),
        "snapshot_values": snapshot_values,
        "mode": lambda: _mode_head_value(context_cycle, live_profile),
        "skill_registry": skill_registry,
        "active_skills": initial_active_skills,
        "explicit_skills": explicit_skills,
        "invoked_skills": skill_runtime,
        "skill_allowed_tools": initial_skill_allowed_tools,
        "todos": req.todos,
        "thread_memory": long_term_memory.thread,
        "harness": resolved_harness,
        "chat_mode": chat_mode,
        # 待办计数（head `inbox`）按来源面与无人值守判断要不要出值。
        "surface": req.surface,
        "unattended": bool(req.unattended),
        "harness_snapshot": resume_snapshot,
        "open_files": req.open_files,
        "recent_edits": req.recent_edits,
        "focus": req.focus,
        "cicd": req.cicd,
        "thread_links": req.thread_links,
        "hook_patches_by_hook": bootstrap_hooks.patches_by_hook,
        **refs_head_ctx(req),
        **share_head_ctx(req),
        "interrupt": req.interrupt.model_dump() if req.interrupt else None,
    }
    head_values = await compute_values(turn_providers(head_ctx), TURN_START, head_ctx) if definition_enabled else {}
    turn_baseline = context_cycle.baseline if context_cycle is not None else snapshot_baseline(snapshot_values)
    head, definition_seen = (
        decide_turn_head(head_values, req.history, turn_baseline) if definition_enabled else (None, None)
    )
    if is_resume:
        effective_content = ""
    elif head is not None and req.system_origin in (FOOT_SUBAGENT_RESULTS, FOOT_PEER_MESSAGE, FOOT_PLUGIN_RESUME):
        # 结论唤醒 / 跨对话来信 / 插件续跑都写进同名 foot 键：没有 body，按约定就不是用户说的话。
        foot_text = f"{PEER_FOOT_GUIDE}\n{req.content}" if req.system_origin == FOOT_PEER_MESSAGE else req.content
        effective_content = compose_message(head=head.entries, foot={req.system_origin: foot_text})
    elif head is not None:
        effective_content = compose_message(
            head=head.entries,
            body=req.content,
            foot=await user_turn_foot(req, explicit_skills, confirmed_plan, dropped_images_notice),
        )
    else:
        effective_content = _legacy_user_content(req, confirmed_plan, explicit_skills, dropped_images_notice)
    definition_state = head.state if head is not None and not is_resume else None
    # 附件图片在这里读盘、压缩并落对照组，都是同步 IO，放到线程里执行。
    messages = await asyncio.to_thread(
        _build_messages,
        req.history,
        effective_content,
        images,
        thread_id=req.thread_id,
        stream_id=req.stream_id or "",
        model_key=agent_model_key,
        append_current=not is_resume,
        # 远端场景说明由此进入上下文而不是 system prompt：两端 system 段因此逐字一致，
        # 面判定的抖动也不再让整条缓存前缀作废。
        surface=req.surface,
        supports_vision=model_supports_vision,
    )
    if is_resume:
        # 没有用户消息：head 写进系统生成的消息（不落库，下一条用户消息照常补发），不发时 seen 不推进。
        resume_content, definition_seen = resume_turn_content(
            head,
            definition_seen,
            req.history,
            turn_baseline,
            harness_text=resume_message_text(resume_snapshot) if resume_snapshot is not None else None,
            compact_resume=req.resume,
        )
        if resume_content is not None:
            messages.append(HumanMessage(content=resume_content))

    initial_state = build_initial_state(
        TurnStateInputs(
            req=req,
            messages=messages,
            active_skills=initial_active_skills,
            explicit_skills=explicit_skills,
            definition_seen=definition_seen,
            head_values=turn_head_values(head_values),
            skill_runtime=skill_runtime,
            skill_allowed_tools=initial_skill_allowed_tools,
            subagent_catalog=subagent_catalog,
            context_cycle=context_cycle,
            model_config=model_config,
            model_supports_vision=model_supports_vision,
            long_term_memory=long_term_memory,
            project_instructions=project_instructions,
            active_instruction_content=active_project_instruction_content,
            active_instruction_snapshots=active_instruction_snapshots,
            instruction_bundle_fingerprint=project_instruction_bundle_fp,
            instructions_from_references=bool(referenced_instruction_snapshots),
            chat_mode=chat_mode,
            harness=resolved_harness,
            failover_fields=reset_failover_fields(),
            token_calibration=seeded_state(req.thread_id, agent_model_key),
            plugin_bindings=plugin_bindings,
            hook_context_patches=hook_context_patches,
            hook_run_records=hook_run_records,
            cache_epoch=cache_epoch,
            structure_fingerprint=previous_structure_fingerprint,
            model_config_fingerprint=model_config_fingerprint,
            mode_signature=mode_signature,
            boundary_reasons=boundary_reasons,
            scope_snapshot=scope_snapshot,
            scope_fingerprint=scope_fp,
            scope_changed=scope_changed,
            cache_snapshot=host_cache_snapshot,
            resume_snapshot=resume_snapshot,
        )
    )
    config_dict: dict[str, Any] = {
        "configurable": {"thread_id": req.thread_id},
        "recursion_limit": GRAPH_RECURSION_LIMIT,
    }
    return GraphInvocation(
        req=req,
        requested_model_key=requested_model_key,
        model_config=model_config,
        chat_mode=chat_mode,
        confirmed_plan=confirmed_plan,
        effective_content=effective_content,
        messages=messages,
        plan_conversation_id=f"{req.thread_id}:plan:{req.assistant_turn_id or req.stream_id or uuid4().hex}",
        initial_state=initial_state,
        config_dict=config_dict,
        project_instruction_issues=instruction_issues,
        definition_state=definition_state,
    )
