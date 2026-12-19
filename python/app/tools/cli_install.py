"""Agent 安装本地 CLI（两段式：先 preview，再 commit；W4b）。

- 所有副作用都在宿主：preview 只校验、定位安装器、发一次性票据；commit 才执行安装并登记（登记后默认不启用）。
- 来源只有 winget、npm（``npm_mode`` 为 ``global`` 全局安装，或 ``npx`` 只登记按需下载）、pip、系统包管理器（``system``：
  以管理员身份装系统软件包，密码框由系统弹在电脑屏幕上）；这台机器上能用其中哪几种由宿主给出
  （:mod:`app.cli.install_sources`），工具说明和 ``source`` 的取值按清单生成（:func:`build_tools`），清单为空时不提供本工具。
- 审批卡由本工具在 commit 时弹（kind=``ability_install``，subject=``cli``，每次 1 个条目），只有「批准一次 / 拒绝」；
  拒绝与超时也要把 ``deny`` 告诉宿主，让票据立即作废。
- 无人值守一律拒绝，且不发任何请求。
- 安装被中断（宿主超时回收安装器，或等待宿主时连接中断）时，结果带 ``partial_install_hint: true``。
- commit 等宿主多久按来源定（:func:`app.cli.install_gateway.commit_timeout_seconds`）：系统包管理器要等用户输管理员密码，
  而且开始安装后宿主不会结束它，等得比别的来源久。
- Q359：弹卡前先登记宿主审批票据，登记失败不弹卡；commit 带 ``turn_id`` / ``gate_thread_id`` 给宿主核销；
  票据被拒、执行封顶拒绝原样回给模型并附「不要重试」（:mod:`app.install_approval.ticket`）。
"""

from __future__ import annotations

import asyncio
import json
import logging
import platform
import time
from collections import OrderedDict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel

from app.agent.services.ability_visibility import FOCUS_CLI_INSTALL_MESSAGE, focus_mode_active, mode_blocked_text
from app.agent.services.tool_permissions import ApprovalOutcome
from app.agent.services.unattended_policy import is_unattended_metadata
from app.cli.errors import (
    LOCAL_CLI_INSTALL_FAILED,
    LOCAL_CLI_INSTALL_TOKEN_EXPIRED,
    LOCAL_CLI_INSTALL_UNATTENDED_DENIED,
    error_text,
)
from app.cli.install_constants import (
    ACTION_COMMIT,
    ACTION_PREVIEW,
    CLI_INSTALL_TOOL_NAME,
    INSTALL_DECISION_DENY,
    INSTALL_DECISION_ONCE,
    PARTIAL_INSTALL_HINT_KEY,
    PREVIEW_CACHE_MAX,
    PREVIEW_CACHE_TTL_SECONDS,
    RESULT_INSTALLED_KEY,
    RESULT_NOTE_KEY,
    RESULT_NPX_KEY,
    RESULT_PATH_KEY,
)
from app.cli.install_gateway import CliInstallResult, commit_timeout_seconds, install_gateway
from app.cli.install_sources import available_sources, tool_description
from app.install_approval.ask import approval_id_for, ask_install_approval
from app.install_approval.constants import KEY_ARGS, KEY_COMMAND, KEY_RISK, KEY_SOURCE, SUBJECT_CLI
from app.install_approval.payload import build_item, build_payload
from app.install_approval.rejection import rejection_receipt
from app.install_approval.ticket import install_thread_id, install_turn_id
from app.primitives.config import ensure_config
from app.primitives.tools import BaseTool
from app.runtime.context import current_tool_call_id
from app.tools.cli_install_schema import CliInstallToolInput, input_model

logger = logging.getLogger(__name__)

_TOKEN_KEY = "preview_token"
_ITEM_KEY = "item"
_UNATTENDED_MESSAGE = (
    "unattended runs cannot install CLI tools; ask the user to install it or add it in Abilities › CLI."
)
_FIELDS_REQUIRED_MESSAGE = "name, source and package are required for action='preview'."
_TOKEN_REQUIRED_MESSAGE = "preview_token is required for action='commit'."
_TOKEN_UNKNOWN_MESSAGE = "preview_token is unknown or expired; call action='preview' again."
_ASYNC_ONLY_MESSAGE = "Error: cli_install requires asynchronous execution."
#: 写在失败文本末尾、给模型与前端结果卡识别的「可能没装完」标记（前端 ``CLI_PARTIAL_INSTALL_HINT_MARKER`` 同值）。
PARTIAL_INSTALL_HINT_LINE = f"{PARTIAL_INSTALL_HINT_KEY}: true"
_PARTIAL_NOTE = "The install was interrupted and may have left partial files; installing again overwrites them."
_INSTALLED_NOTE = "Installed and registered disabled; the user enables it in Abilities › CLI."
#: 装好了但宿主当前环境里找不到可执行文件（PATH 要重启后才生效）。
NOT_LOCATED_NOTE = (
    "Installed, but the executable was not found yet; ask the user to restart the app and click "
    "Re-detect in Abilities › CLI, then enable it."
)
_NPX_NOTE = "Registered as an on-demand npx CLI (nothing was installed), disabled until the user enables it."


@dataclass(frozen=True, slots=True)
class _Preview:
    created_at: float
    thread_id: str
    item: dict[str, Any]


class _PreviewCache:
    """preview_token → 宿主给的安装计划摘要；commit 时组卡用。带上限与 TTL，取出即删。"""

    def __init__(self, max_entries: int = PREVIEW_CACHE_MAX, ttl_seconds: float = PREVIEW_CACHE_TTL_SECONDS) -> None:
        self._entries: OrderedDict[str, _Preview] = OrderedDict()
        self._max = max_entries
        self._ttl = ttl_seconds

    def put(self, token: str, preview: _Preview) -> None:
        self._entries[token] = preview
        self._entries.move_to_end(token)
        while len(self._entries) > self._max:
            self._entries.popitem(last=False)

    def take(self, token: str, thread_id: str, now: float) -> _Preview | None:
        preview = self._entries.pop(token, None)
        if preview is None or now - preview.created_at > self._ttl or preview.thread_id != thread_id:
            return None
        return preview

    def clear(self) -> None:
        self._entries.clear()


preview_cache = _PreviewCache()


def failure_text(result: CliInstallResult) -> str:
    """失败回给模型的文本；宿主的不可重试拒绝带处置提示，可能没装完时末尾另起一行带标记。"""
    if result.rejected:
        return rejection_receipt(result.code, result.reason)
    text = error_text(result.code, result.message)
    if result.partial_install:
        return f"{text}\n{PARTIAL_INSTALL_HINT_LINE}. {_PARTIAL_NOTE}"
    return text


def _strings(value: Any) -> list[str]:
    return [item for item in value if isinstance(item, str)] if isinstance(value, list) else []


def _item_of(name: str, data: Mapping[str, Any]) -> dict[str, Any]:
    """宿主 preview 的 ``{command, args, source, risk}`` → 卡片条目（CLI 没有 env，env_names 恒为空）。"""
    return build_item(
        name=name,
        command=str(data.get(KEY_COMMAND) or ""),
        args=_strings(data.get(KEY_ARGS)),
        env_names=[],
        source=str(data.get(KEY_SOURCE) or ""),
        risk=_strings(data.get(KEY_RISK)),
    )


async def run_preview(
    thread_id: str, name: str | None, source: str | None, package: str | None, npm_mode: str | None
) -> str:
    if not name or not source or not package:
        return error_text(LOCAL_CLI_INSTALL_FAILED, _FIELDS_REQUIRED_MESSAGE)
    result = await install_gateway().preview(thread_id, name, source, package, npm_mode)
    if not result.ok:
        return failure_text(result)
    token = str(result.data.get(_TOKEN_KEY) or "")
    try:
        item = _item_of(name, result.data)
    except ValueError as error:
        return error_text(LOCAL_CLI_INSTALL_FAILED, str(error))
    preview_cache.put(token, _Preview(created_at=time.monotonic(), thread_id=thread_id, item=item))
    return json.dumps({_TOKEN_KEY: token, _ITEM_KEY: item}, ensure_ascii=False)


def _note_for(data: Mapping[str, Any]) -> str:
    if data.get(RESULT_NPX_KEY) is True:
        return _NPX_NOTE
    if data.get(RESULT_INSTALLED_KEY) is True and not data.get(RESULT_PATH_KEY):
        return NOT_LOCATED_NOTE
    return _INSTALLED_NOTE


async def _commit_on_host(
    thread_id: str, preview_token: str, approval_id: str, decision: str, turn_id: str, timeout: float
) -> CliInstallResult:
    try:
        return await install_gateway().commit(thread_id, preview_token, approval_id, decision, turn_id, timeout)
    except asyncio.CancelledError:
        # 取消时工具结果多半回不到模型；宿主侧安装器随连接断开被结束，可能留下没装完的文件
        # （系统包管理器来源例外：已经开始装的不会被结束，只是结果不再登记）。
        if decision == INSTALL_DECISION_ONCE:
            logger.warning("cli_install cancelled during commit; the install may be partial")
        raise


async def run_commit(
    *,
    thread_id: str,
    preview_token: str | None,
    metadata: Mapping[str, Any],
    config: Any,
    timeout_seconds: float,
) -> str:
    if not preview_token:
        return error_text(LOCAL_CLI_INSTALL_TOKEN_EXPIRED, _TOKEN_REQUIRED_MESSAGE)
    preview = preview_cache.take(preview_token, thread_id, time.monotonic())
    if preview is None:
        return error_text(LOCAL_CLI_INSTALL_TOKEN_EXPIRED, _TOKEN_UNKNOWN_MESSAGE)
    payload = build_payload(SUBJECT_CLI, preview_token, [preview.item])
    call_id = str(metadata.get("tool_call_id") or current_tool_call_id.get() or "")
    approval_id = approval_id_for(thread_id, CLI_INSTALL_TOOL_NAME, call_id)
    registered = await install_gateway().register_approval(approval_id, thread_id, preview_token)
    if not registered.ok:  # 登记不上就不弹卡：宿主不认没登记的批准
        return failure_text(registered)
    outcome = await ask_install_approval(
        tool_name=CLI_INSTALL_TOOL_NAME,
        payload=payload,
        approval_id=approval_id,
        metadata=metadata,
        config=config,
        timeout_seconds=timeout_seconds,
    )
    decision = INSTALL_DECISION_ONCE if outcome is ApprovalOutcome.APPROVED else INSTALL_DECISION_DENY
    timeout = commit_timeout_seconds(str(preview.item.get(KEY_SOURCE) or ""))
    result = await _commit_on_host(thread_id, preview_token, approval_id, decision, install_turn_id(metadata), timeout)
    if not result.ok:
        return failure_text(result)
    return json.dumps({**result.data, RESULT_NOTE_KEY: _note_for(result.data)}, ensure_ascii=False)


class CliInstallTool(BaseTool):
    """经宿主两段式安装本地 CLI（winget / npm / pip / 系统包管理器），装好后登记进能力页的 CLI 清单。

    用途：用户要用某个命令行工具而本机没有时，安装并登记它；登记后默认不启用，由用户在能力页打开。
    参数：``action`` 为 ``preview``（带 ``name`` / ``source`` / ``package``，npm 可带 ``npm_mode``；只校验不执行，
    返回一次性 ``preview_token`` 与要执行的命令、风险码）或 ``commit``（带 ``preview_token``，弹安装审批卡后执行）；
    ``action_name`` 是给用户看的短标签。
    返回：成功时 JSON（preview 为 ``preview_token`` 与条目；commit 为 ``installed`` / ``version`` / ``path`` /
    ``npx`` 与 ``note``）；失败时 ``Error: LOCAL_CLI_INSTALL_*: 说明``，安装被中断时末尾另有
    ``partial_install_hint: true`` 一行。
    边界：只能用宿主给出的来源（各平台不同）；包名不能是路径、URL 或 user/repo；npm 全局与 pip 可能执行包的安装脚本（审批卡标出）；
    系统包管理器要有人在电脑前输管理员密码，开始安装后不能取消（审批卡标出）；
    票据单次有效、只认本对话；无人值守任务一律拒绝；审批卡只能单次批准，不进「本轮全部允许」；
    同时只能跑一个安装；装好后若提示找不到可执行文件，请用户重启应用后在能力页重新检测。
    """

    name: str = CLI_INSTALL_TOOL_NAME
    #: 说明随可用来源和操作系统名生成，由 :func:`build_tools` 传入，类上不留默认值。
    description: str
    args_schema: type[BaseModel] = CliInstallToolInput

    def _run(self, *args: Any, **kwargs: Any) -> str:
        return _ASYNC_ONLY_MESSAGE

    async def _arun(
        self,
        action_name: str,
        action: str,
        name: str | None = None,
        source: str | None = None,
        package: str | None = None,
        npm_mode: str | None = None,
        preview_token: str | None = None,
    ) -> str:
        from app.config import config as app_config

        config = ensure_config()
        metadata = dict(config.get("metadata") or {})
        if is_unattended_metadata(metadata):
            return error_text(LOCAL_CLI_INSTALL_UNATTENDED_DENIED, _UNATTENDED_MESSAGE)
        if focus_mode_active(metadata):  # 专注模式不安装：不请求宿主、不弹卡
            return mode_blocked_text(FOCUS_CLI_INSTALL_MESSAGE)
        thread_id = install_thread_id(metadata, config)
        if action == ACTION_PREVIEW:
            return await run_preview(thread_id, name, source, package, npm_mode)
        if action == ACTION_COMMIT:
            return await run_commit(
                thread_id=thread_id,
                preview_token=preview_token,
                metadata=metadata,
                config=config,
                timeout_seconds=app_config.approval_timeout_seconds,
            )
        return f"Error: unknown cli_install action '{action}'."


def build_tools(sources: Sequence[str], system_name: str) -> list[BaseTool]:
    """按可用来源生成工具；一个来源都没有时不提供。"""
    if not sources:
        return []
    return [CliInstallTool(description=tool_description(sources, system_name), args_schema=input_model(sources))]


ALL_CLI_INSTALL_TOOLS = build_tools(available_sources(), platform.system())
