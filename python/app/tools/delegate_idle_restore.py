"""空闲子代理实例与落库 JSON 的互转（方案 5e「空闲实例持久化」，落库流程见 ``subagent_runtime.idle_store``）。

续跑模板 ``SubagentRun`` 里有引擎、工具、存储等进程内对象，不能落库。这里只存重建要用的数据：
实例身份、预设名与覆盖后的交付 / 对话开关 / 档位、标题、报告键与报告路径（全文不存，重建时用宿主
从报告文件读回的 ``report_content``）、沙箱分支、模型、项目规则快照、
父请求元数据里续跑会读到的几个键，以及编码后的对话记忆。重建时引擎、工具与预设取自最近一次
``create_subagent_tool`` 登记的 :class:`Provider`，工具面按当前预设重新算；派发时的请求上下文已不在，
用户续聊的一轮在只带父对话 ID 的新上下文里跑。
"""

from __future__ import annotations

import contextvars
import dataclasses
import logging
from dataclasses import dataclass
from typing import Any

from app.agent.services.unattended_policy import (
    META_UNATTENDED,
    META_UNATTENDED_ALLOWED_TOOLS,
    META_UNATTENDED_PROFILE,
)
from app.agent.slot_effort import ENABLE_THINKING_KEY, REASONING_EFFORT_KEY
from app.agent.subagent_runtime import idle_store
from app.agent.subagent_runtime.report_tool import ReportDraft, report_draft, seed_report_draft
from app.agent.subagent_store import SubagentStore, decode_checkpoint, encode_checkpoint
from app.agent.subagents import SubAgentRegistry
from app.primitives.tools import BaseTool
from app.runtime.context import current_thread_id
from app.runtime.detached_context import detached_context
from app.tools import delegate_overrides as ov
from app.tools.delegate_run import SubagentRun

logger = logging.getLogger(__name__)

#: payload 结构版本；不认识的版本不重建。
PAYLOAD_VERSION = 1
#: 父请求元数据里续跑会读到的键（模型配置、迭代上限、技能、无人值守档与父轮次思考设置），其余不落库。
KEPT_META_KEYS = (
    "model_config",
    "max_iterations",
    "active_skills",
    "chat_mode",
    META_UNATTENDED,
    META_UNATTENDED_PROFILE,
    META_UNATTENDED_ALLOWED_TOOLS,
    ENABLE_THINKING_KEY,
    REASONING_EFFORT_KEY,
)
#: 预设上可被单次覆盖的字段（与 ``RunOverrides`` 同名）。
SPEC_OVERRIDE_FIELDS = tuple(field.name for field in dataclasses.fields(ov.RunOverrides))


@dataclass(frozen=True)
class Provider:
    """重建模板要用的进程内对象，由 ``create_subagent_tool`` 登记。"""

    engine: Any
    skill_registry: Any
    store: SubagentStore
    registry: SubAgentRegistry
    base_tools: list[BaseTool]


_provider: Provider | None = None


def register_provider(provider: Provider) -> None:
    global _provider
    _provider = provider
    idle_store.set_codec(encode, decode)


def encode(run: SubagentRun) -> dict[str, Any] | None:
    if run.fork_run is not None:
        return None
    draft = report_draft(run.parent_thread_id, run.report_key)
    return {
        "version": PAYLOAD_VERSION,
        "spec_name": run.name,
        "spec_overrides": {name: getattr(run.spec, name) for name in SPEC_OVERRIDE_FIELDS},
        "task": run.task,
        "instance_id": run.instance_id,
        "uses_instance": run.uses_instance,
        "sub_model": run.sub_model,
        "sub_supports_vision": run.sub_supports_vision,
        "project_snapshot": run.project_snapshot,
        "project_fingerprint": run.project_fingerprint,
        "isolated": run.isolated,
        "branch": run.branch,
        "repo": run.repo,
        "steerable": run.steerable,
        "report_id": run.report_key,
        "report": {"path": draft.path} if draft is not None else None,
        "meta": {key: run.meta[key] for key in KEPT_META_KEYS if key in run.meta},
        "final_state": encode_checkpoint(run.final_state),
    }


def _context(parent_thread_id: str) -> contextvars.Context:
    context = detached_context()
    context.run(current_thread_id.set, parent_thread_id)
    return context


def decode(payload: dict[str, Any]) -> SubagentRun | None:
    provider = _provider
    if provider is None or payload.get("version") != PAYLOAD_VERSION:
        return None
    preset = provider.registry.get(str(payload.get("spec_name") or ""))
    if preset is None:
        return None
    overrides = payload.get("spec_overrides") or {}
    spec = dataclasses.replace(preset, **{k: v for k, v in overrides.items() if k in SPEC_OVERRIDE_FIELDS})
    parent_thread_id = str(payload.get("parent_thread_id") or "")
    worker_id = str(payload.get("worker_id") or "")
    report_id = str(payload.get("report_id") or worker_id)
    report = payload.get("report")
    content = payload.get(idle_store.REPORT_CONTENT_KEY)
    # 报告文件已不在时不种账本：续跑当作还没有报告，第一次 write_report 重新建。
    if isinstance(report, dict) and isinstance(content, str):
        seed_report_draft(parent_thread_id, report_id, ReportDraft(str(report.get("path") or ""), content))
    meta = dict(payload.get("meta") or {})
    return SubagentRun(
        engine=provider.engine,
        skill_registry=provider.skill_registry,
        store=provider.store,
        spec=spec,
        name=str(payload.get("spec_name")),
        task=str(payload.get("task") or ""),
        display_title=str(payload.get("title") or ""),
        config={},
        meta=meta,
        worker_id=worker_id,
        parent_thread_id=parent_thread_id,
        instance_id=str(payload.get("instance_id") or ""),
        instance_thread_id=str(payload.get("instance_thread_id") or ""),
        uses_instance=bool(payload.get("uses_instance")),
        background=False,
        spawn_key=parent_thread_id,
        sub_model=str(payload.get("sub_model") or ""),
        sub_tools=ov.report_tools(spec.tools if spec.tools is not None else provider.base_tools, spec.deliver),
        sub_prompt=spec.system_prompt or None,
        sub_supports_vision=bool(payload.get("sub_supports_vision")),
        project_snapshot=dict(payload.get("project_snapshot") or {}),
        project_fingerprint=str(payload.get("project_fingerprint") or ""),
        isolated=bool(payload.get("isolated")),
        branch=str(payload.get("branch") or ""),
        repo=str(payload.get("repo") or ""),
        steerable=bool(payload.get("steerable")),
        dialog=bool(payload.get("dialog")),
        interactive=bool(payload.get("interactive")),
        resumable=True,
        report_id=report_id,
        context=_context(parent_thread_id),
        final_state=decode_checkpoint(payload.get("final_state")),
    )


def reset_for_tests() -> None:
    global _provider
    _provider = None
    idle_store.reset_for_tests()
