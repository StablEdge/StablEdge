"""cli_install / mcp_install 的宿主审批票据衔接（Q359，参照 Skill 的 ``tool_confirm_skill_install``）。

宿主只认自己登记过、用户在审批卡上批准过的票据（``security/approval_ticket``）。时序：

1. preview 拿到 ``preview_token``；
2. 生成 ``approval_id = {thread_id}:{tool}:{call_id}``，**先登记**
   （``POST /secure/{cli|mcp}/install/approval``，请求体 ``{approval_id, thread_id, preview_token}``，
   不带候选：绑定由宿主从 preview 冻结的 Pending 推导）；登记失败就不弹卡，把错误回给模型；
3. 弹审批卡，用户作答时宿主同步记下结果；
4. commit 带 ``approval_id`` / ``thread_id`` / ``turn_id`` / ``gate_thread_id`` 给宿主核销。

``thread_id`` 的取法与 Skill 的 ``install_claim`` 一致：宿主 turn 表按父对话登记，所以
``parent_thread_id`` 优先；approval_id、登记、commit（以及 preview）用同一个值。纯 Python。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.install_approval.rejection import host_rejection
from app.issues_gate.gate_thread import with_gate_thread
from app.runtime.context import current_stream_id, current_thread_id, current_turn_id

#: 登记请求体 / commit 请求体字段名（宿主 ``ApprovalRegisterRequest`` 与 commit ``*Request`` 同名）。
FIELD_APPROVAL_ID = "approval_id"
FIELD_THREAD_ID = "thread_id"
FIELD_PREVIEW_TOKEN = "preview_token"
FIELD_TURN_ID = "turn_id"
#: 登记成功的回包 ``{registered: true}``（契约）；带错误码或 ``status: error`` 的一律算失败。
FIELD_REGISTERED = "registered"
_ERROR_KEYS = ("code", "error_code")
_STATUS_KEY = "status"
_STATUS_ERROR = "error"

#: 运行 metadata 里的轮次键（取不到时回落到同名 ContextVar）。
META_PARENT_THREAD_ID = "parent_thread_id"
META_THREAD_ID = "thread_id"
META_TURN_ID = "current_turn_id"
META_STREAM_ID = "current_stream_id"

REGISTER_FAILED_MESSAGE = "无法向宿主登记安装审批，本次安装未执行，也没有弹出审批卡。"


def install_thread_id(metadata: Mapping[str, Any], config: Mapping[str, Any]) -> str:
    """父对话优先的 thread（与 Skill ``install_claim`` 同口径）。"""
    for key in (META_PARENT_THREAD_ID, META_THREAD_ID):
        value = str(metadata.get(key) or "").strip()
        if value:
            return value
    configurable = config.get("configurable")
    if isinstance(configurable, Mapping):
        value = str(configurable.get("thread_id") or "").strip()
        if value:
            return value
    return str(current_thread_id.get() or "").strip()


def install_turn_id(metadata: Mapping[str, Any]) -> str:
    """宿主 turn 表的索引：``current_turn_id``，没有时回落到 ``current_stream_id``。"""
    for value in (
        metadata.get(META_TURN_ID),
        current_turn_id.get(),
        metadata.get(META_STREAM_ID),
        current_stream_id.get(),
    ):
        text = str(value or "").strip()
        if text:
            return text
    return ""


def registration_body(approval_id: str, thread_id: str, preview_token: str) -> dict[str, Any]:
    return {FIELD_APPROVAL_ID: approval_id, FIELD_THREAD_ID: thread_id, FIELD_PREVIEW_TOKEN: preview_token}


def with_commit_claim(body: dict[str, Any], turn_id: str) -> dict[str, Any]:
    """commit 请求体补上 ``turn_id``（有才写）与 ``gate_thread_id``（有作用域才写），返回同一个 dict。

    宿主两个字段都是 ``#[serde(default)]``：缺省时 turn 判定按「状态未知」处理（要用户确认），
    来源判定按 ``thread_id``。发空串会让「没带」看起来像带了一个值，所以不发。
    """
    if turn_id:
        body[FIELD_TURN_ID] = turn_id
    else:
        body.pop(FIELD_TURN_ID, None)
    return with_gate_thread(body)


def _registered(data: Any) -> bool:
    """2xx 且没有错误码：``registered`` 字段缺省也算成功（与 Skill 登记一致，只认 HTTP 成功），
    但显式 ``registered: false`` 算失败。错误体由网关原样返回，带 ``code`` / ``error_code``。"""
    if not isinstance(data, Mapping) or data.get(FIELD_REGISTERED) is False:
        return False
    if any(data.get(key) for key in _ERROR_KEYS) or data.get(_STATUS_KEY) == _STATUS_ERROR:
        return False
    return True


def parse_registration(data: Any) -> tuple[bool, str, str, str | None]:
    """登记回包 → ``(ok, code, message, reason)``；``code`` 为空表示不是可识别的拒绝。"""
    if _registered(data):
        return True, "", "", None
    rejection = host_rejection(data)
    if rejection is not None:
        message = str(data.get("message") or "") if isinstance(data, Mapping) else ""
        return False, rejection[0], message, rejection[1]
    return False, "", REGISTER_FAILED_MESSAGE, None
