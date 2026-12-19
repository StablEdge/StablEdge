"""差分场景的公共现场：宿主桥打桩、请求级 ContextVar、临时用户目录、``LLMEngine`` 替身。

每次运行都进同一份现场（批 1 录黄金文件时也是这份）：

- **宿主桥**：``RustSecurityProxy`` 上会在一轮里被调到的读写换成内存实现（``HostStub``）。不换的话会去连
  ``127.0.0.1:0``，Windows 上每次约 2 s 超时，既拖慢测试，也让时序不稳。
  ``app/conftest.py`` 已经桩了子代理占用登记、空闲实例和 issues_gate，这里不重复；
- **请求级 ContextVar**：照 ``stream_endpoint._with_request_context`` 设（会话 id、流 id、LLM 请求上下文、无人值守）；
- **进程级缓存**：同一进程里各次运行用同一个 thread_id，模块级的按会话缓存（token 校准、
  cache_epoch 账本、子代理实例表、取消登记……）不清就会把上一次的状态带进下一次。每次运行换成同类型的空容器，
  退出时换回（``_PROCESS_CACHES``；首轮桌面跑出「两遍不一致」时先查这张表漏了哪个）；
- **重试退避**：``llm_retry.LLM_RETRY_BACKOFF_SECONDS`` 换成等长的全 0 序列（重试次数不变，只是不等）。不打桩
  ``asyncio.sleep``：那是整个模块的属性，会连引擎自己的让权一起改掉；
- **临时目录**：``config.user_root`` / ``conversations_dir`` / ``cache_dir`` 指到每次运行新建的临时目录
  （harness sqlite、用量日志、图片都落在这里）；
- **head 里的 time**：``definition_message.time_value`` 固定成 ``PARITY_TIME``。它精确到分钟、会写进子代理任务消息
  和插话的 head，不固定的话两遍跨分钟就不同（批 1 r4 的 s27），黄金文件里也会录进录制时刻；
- **``ParityEngine``**：模型一律是真实的 ``BackendProxyChatModel(streaming=True)``，HTTP 由 ``ScriptedDab`` 回放。
"""

from __future__ import annotations

import importlib
import tempfile
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass, field
from typing import Any, Final
from unittest.mock import AsyncMock, patch

import httpx

PARITY_MODEL_KEY: Final = "parity-model"
CONTEXT_WINDOW: Final = 200_000
_HOST_URL: Final = "http://host.parity"
_CONFIG_DIRS: Final = ("user_root", "conversations_dir", "cache_dir")
#: 宿主规则请求 / 响应里的字段（``app.agent.context.project_instructions.load_project_instructions``）。
_TOOL_PATH_KEY: Final = "tool_path"
_CONFIGURED_KEY: Final = "configured"
#: ``HostStub`` 里替换的 ``RustSecurityProxy`` 方法（调研报告结论 8 列出的那几处）。
_HOST_METHODS: Final = (
    "read_context_cycle",
    "commit_context_cycle",
    "commit_cache_boundary",
    "read_project_instructions",
    "browser_tool_close",
    "subagent_state",
)
#: 按会话 / 按流记在模块级容器里的状态（``dict`` / ``OrderedDict`` / ``set``）。
_PROCESS_CACHES: Final = (
    ("app.agent.context.token_calibration", ("_seeds",)),
    ("app.agent.context.cache_epoch_ledger", ("_ledger",)),
    ("app.agent.context.cache_boundary_lineage", ("_unpersisted",)),
    ("app.agent.context_fork", ("_latest", "_active", "_batches")),
    ("app.agent.midround_ledger", ("_ledgers",)),
    ("app.agent.prompts.scope_hint", ("_scope_cache",)),
    ("app.agent.subagent_runtime.registry", ("_live", "_idle", "_worker_instance", "_reserved")),
    ("app.agent.subagent_runtime.report_tool", ("_ledger",)),
    ("app.agent.team.team_runs", ("_runs",)),
    ("app.agent.team.role_memory", ("_snapshots",)),
    ("app.agent.team.experience", ("_pending",)),
    ("app.agent.user_steer", ("_pending", "_applied", "_closed")),
    ("app.api.agent.cancel_state", ("_stream_cancel_events", "_stream_cancel_threads")),
    ("app.api.agent.cancel_state", ("_pending_cancel_streams", "_completed_streams")),
    ("app.tools.delegate_admission", ("_queues", "_direct_running", "_background_reserved")),
    ("app.tools.delegate_background", ("_threads",)),
    ("app.tools.delegate_cancel", ("_running", "_user_cancelled")),
)
#: 固定的 head time（格式同 ``time_value``，不带本机时区名，换机器录也一样）。
PARITY_TIME: Final = "2026-01-01T00:00Z (UTC+00:00)"
_TIME_VALUE_MODULE: Final = "app.api.agent.definition_message"
_PROFILE_CONTEXT_WINDOW: Final = "context_window"
_PROFILE_MULTIMODAL: Final = "supports_multimodal"


class ParityEngine:
    """``LLMEngine`` 的替身：节点只用到 ``get_model`` / ``get_model_profile``（见调研报告）。"""

    def __init__(self, *, multimodal: bool = False, context_window: int = CONTEXT_WINDOW) -> None:
        self._multimodal = multimodal
        self._context_window = context_window

    async def get_model(self, model_id: str) -> Any:
        from app.llm.proxy.model import BackendProxyChatModel

        # 生产里流式靠运行时挂的 streaming handler；显式 streaming=True 让模型一律走 SSE 路径。
        return BackendProxyChatModel(model_key=model_id, streaming=True)

    async def get_model_profile(self, _model_id: str) -> dict[str, Any]:
        return {_PROFILE_CONTEXT_WINDOW: self._context_window, _PROFILE_MULTIMODAL: self._multimodal}


def build_agent(
    tools: list[Any], *, multimodal: bool = False, context_window: int = CONTEXT_WINDOW, **kwargs: Any
) -> Any:
    """真实的 ``build_agent_graph``。

    *context_window* 压小时，几条长消息就能触发自动压缩（触发线 = 窗口 × ``AUTOCOMPACT_TRIGGER_RATIO``）。
    """
    from app.agent.graph import build_agent_graph

    engine = ParityEngine(multimodal=multimodal, context_window=context_window)
    return build_agent_graph(engine, tools, **kwargs)


@dataclass
class HostStub:
    """宿主桥的内存实现。``boundaries`` 记下每次缓存边界提交的参数，场景可以拿来断言。"""

    cycles: dict[str, dict[str, Any]] = field(default_factory=dict)
    boundaries: list[dict[str, Any]] = field(default_factory=list)

    async def read_context_cycle(self, thread_id: str) -> dict[str, Any] | None:
        return self.cycles.get(thread_id)

    async def commit_context_cycle(
        self, *, thread_id: str, expected_cycle_id: str, cycle: dict[str, Any]
    ) -> dict[str, Any]:
        self.cycles[thread_id] = cycle
        return {"committed": True, "cycle_id": cycle["cycle_id"]}

    async def commit_cache_boundary(self, **kwargs: Any) -> dict[str, Any]:
        self.boundaries.append(kwargs)
        return {"persisted": True, "cache_epoch": kwargs["final_epoch"]}

    async def read_project_instructions(self, request: Any) -> dict[str, Any]:
        # 工具执行前的规则预检（请求带 tool_path）是 fail-closed：宿主离线时工具不执行，场景就测不到工具了，
        # 所以答「没有配置项目规则」。其余请求（提示词加载、索引）照旧走现成的「宿主离线」分支
        # （test_project_instructions 同法），不等超时。
        if isinstance(request, dict) and _TOOL_PATH_KEY in request:
            return {_CONFIGURED_KEY: False}
        raise httpx.ConnectError("offline", request=httpx.Request("POST", _HOST_URL))

    async def browser_tool_close(self, **_kwargs: Any) -> dict[str, Any]:
        return {"message": "closed"}

    async def subagent_state(self, _payload: dict[str, Any]) -> dict[str, Any]:
        return {}


def _parity_time(_now: Any = None) -> str:
    return PARITY_TIME


#: 黄金文件录制机的系统（运行时行写成 ``Windows 11``）。
_GOLDEN_SYSTEM: Final = ("Windows", "11")


def _pin_windows_prompts(stack: ExitStack) -> None:
    """mac 分支专属（保护清单 §98）：黄金文件是在 Windows 上录的，提示词里按平台分叉的几处
    （运行时行、终端规则、CLI 用法、终端工具描述 / 参数说明）在非 Windows 上组装成 Windows 版，
    引擎逻辑照旧在本机跑。Windows 上什么都不换。"""
    import sys
    from types import SimpleNamespace

    if sys.platform == "win32":
        return
    from app.agent.prompts import cli_head, runtime_hint, shell_runtime_rules
    from app.agent.services import cli_adapter
    from app.tools import shell_tool, terminal_description

    system, release = _GOLDEN_SYSTEM
    fake_platform = SimpleNamespace(system=lambda: system, release=lambda: release)
    stack.enter_context(patch.object(runtime_hint, "platform", fake_platform))
    stack.enter_context(patch.object(shell_runtime_rules, "_LOCAL_RULES_POSIX", shell_runtime_rules._LOCAL_RULES))
    stack.enter_context(patch.object(cli_head, "CLI_USAGE_NOTE", cli_head._usage_note_for("win32")))
    stack.enter_context(patch.object(cli_adapter, "CLI_SEARCH_USAGE", cli_adapter._search_usage_for("win32")))
    windows_doc = shell_tool._SHELL_EXECUTE_DOC_WINDOWS
    stack.enter_context(patch.object(shell_tool._shell_execute, "__doc__", windows_doc))
    field_ = shell_tool.TerminalTool.model_fields["description"]
    stack.enter_context(patch.object(field_, "default", terminal_description.TERMINAL_TOOL_DESCRIPTION_WINDOWS))


@contextmanager
def parity_env(thread_id: str, *, stream_id: str | None = None, capability: bool = False) -> Iterator[HostStub]:
    """进入一次运行的公共现场；*capability* 打开缓存元数据能力（skill 结果重试、409 rebase 两个场景要）。"""
    from app.agent import llm_retry
    from app.agent.services.tool_permissions import permission_manager
    from app.agent.services.unattended_policy import current_unattended
    from app.config import config
    from app.llm.proxy.context import reset_llm_request_context, set_llm_request_context
    from app.runtime.context import reset_agent_request_context, set_agent_request_context
    from app.security_proxy import RustSecurityProxy

    host = HostStub()
    with ExitStack() as stack:
        for module_name, names in _PROCESS_CACHES:
            module = importlib.import_module(module_name)
            for name in names:
                stack.enter_context(patch.object(module, name, type(getattr(module, name))()))
        # Windows 上 sqlite / 日志文件可能还没关，清理失败不算用例失败。
        root = stack.enter_context(tempfile.TemporaryDirectory(prefix="se-parity-", ignore_cleanup_errors=True))
        no_wait = tuple(0.0 for _ in llm_retry.LLM_RETRY_BACKOFF_SECONDS)
        stack.enter_context(patch.object(llm_retry, "LLM_RETRY_BACKOFF_SECONDS", no_wait))
        for name in _CONFIG_DIRS:
            stack.enter_context(patch.object(config, name, root))
        stack.enter_context(patch.object(importlib.import_module(_TIME_VALUE_MODULE), "time_value", _parity_time))
        _pin_windows_prompts(stack)
        for name in _HOST_METHODS:
            stack.enter_context(patch.object(RustSecurityProxy, name, new=AsyncMock(side_effect=getattr(host, name))))
        permission_manager.start_turn(thread_id)
        agent_tokens = set_agent_request_context(thread_id=thread_id, turn_id=None, stream_id=stream_id)
        unattended_token = current_unattended.set(False)
        llm_tokens = set_llm_request_context(
            conversation_id=thread_id, quota_request_id=None, cache_epoch=1, capability=capability
        )
        try:
            yield host
        finally:
            reset_llm_request_context(llm_tokens)
            current_unattended.reset(unattended_token)
            reset_agent_request_context(agent_tokens)
