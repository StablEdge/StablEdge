"""待确定表工具到宿主 `/secure/question/*` 的调用：身份由运行时填写，结果原样透传。

`from_thread_id` 取当前轮的 `current_thread_id`，`turn_id` 取 `current_turn_id`，都不在工具参数里，
模型传了也进不来。宿主业务拒绝以 `{ok: false, error}` 返回；网关异常折成 `QUESTION_GATEWAY_FAILED`。
四个 proxy 方法由宿主那一路加在 `RustSecurityProxy` 上，这里按名字取，缺了按网关失败处理。
"""

from __future__ import annotations

import json
import logging
from collections.abc import Awaitable, Callable
from typing import Any

from app.config import config
from app.runtime.context import current_thread_id, current_turn_id
from app.security_proxy import RustSecurityProxy
from app.tools.question_constants import QUESTION_GATEWAY_FAILED, QUESTION_NOT_PERMITTED

logger = logging.getLogger(__name__)

ProxyMethod = Callable[[dict[str, Any]], Awaitable[dict[str, Any]]]


class QuestionCallError(Exception):
    """sidecar 侧拒绝或网关失败；`code` 写进回执。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def _proxy() -> RustSecurityProxy:
    return RustSecurityProxy(config.rust_security_url)


def error_json(code: str, message: str) -> str:
    return json.dumps({"ok": False, "error": {"code": code, "message": message}}, ensure_ascii=False)


def identity(*, with_turn: bool = False) -> dict[str, Any]:
    """运行时身份字段；当前轮没有对话 id 时拒绝。"""
    thread_id = current_thread_id.get() or ""
    if not thread_id:
        raise QuestionCallError(QUESTION_NOT_PERMITTED, "current conversation is unknown")
    fields: dict[str, Any] = {"from_thread_id": thread_id}
    turn_id = current_turn_id.get()
    if with_turn and turn_id:
        fields["turn_id"] = turn_id
    return fields


async def call_proxy(method_name: str, payload: dict[str, Any], proxy: Any = None) -> Any:
    """调宿主，返回宿主响应的 data；方法缺失或网关异常抛 `QuestionCallError(QUESTION_GATEWAY_FAILED)`。"""
    method: ProxyMethod | None = getattr(proxy if proxy is not None else _proxy(), method_name, None)
    if method is None:
        raise QuestionCallError(QUESTION_GATEWAY_FAILED, f"security gateway has no {method_name}")
    try:
        result = await method(payload)
    except Exception as error:  # noqa: BLE001 -- 网关故障以错误码回给模型
        raise QuestionCallError(QUESTION_GATEWAY_FAILED, str(error)) from error
    return result


def result_json(data: Any, list_field: str) -> str:
    """宿主 data 写成回执：业务拒绝（`ok: false`）原样透传，列表放进 *list_field*，其余补 `ok: true`。"""
    if isinstance(data, list):
        return json.dumps({"ok": True, list_field: data}, ensure_ascii=False)
    body = dict(data) if isinstance(data, dict) else {}
    if body.get("ok") is False:
        return json.dumps(body, ensure_ascii=False)
    return json.dumps({"ok": True, **{k: v for k, v in body.items() if k != "ok"}}, ensure_ascii=False)


async def run_call(
    method_name: str, payload: dict[str, Any], *, with_turn: bool = False, list_field: str = "items"
) -> str:
    """组好身份后调宿主，返回给模型的英文 JSON 文本；身份字段最后写入，参数里同名的值被覆盖。"""
    try:
        request = {**payload, **identity(with_turn=with_turn)}
        data = await call_proxy(method_name, request)
    except QuestionCallError as error:
        return error_json(error.code, str(error))
    return result_json(data, list_field)
