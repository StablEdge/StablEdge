"""对话定时工具到宿主 `/secure/schedule/*` 的调用：身份由运行时填写，业务结果原样透传。

- `from_thread_id` 取当前轮的 `current_thread_id`（确认门可显式传入审批所在的对话），不在工具参数里，
  模型传了也进不来；所在项目由宿主按对话查出，sidecar 不填。
- 调宿主前 `require_scope("user_root")`：定时项落在当前账号的 user.db，宿主还没下发 scope
  （账号未就绪）时不发请求，回 `SCOPE_NOT_PUSHED`。
- 宿主业务拒绝以 `{ok: false, error}` 返回，原样交给模型；网关异常 / proxy 缺方法 / 响应不是对象
  折成 `SCHEDULE_GATEWAY_FAILED`。
"""

from __future__ import annotations

import json
import logging
from collections.abc import Awaitable, Callable, Mapping
from typing import Any

from app.agent.services.unattended_policy import current_unattended, is_unattended_metadata
from app.config import config
from app.runtime.context import current_thread_id
from app.scope_guard import ScopeNotPushedError, require_scope
from app.security_proxy import RustSecurityProxy
from app.tools.schedule_constants import SCHEDULE_GATEWAY_FAILED, THREAD_SCHEDULE_TARGET_MISSING

logger = logging.getLogger(__name__)

ProxyMethod = Callable[[dict[str, Any]], Awaitable[dict[str, Any]]]

#: 宿主信封的字段名（`task_sched/thread/routes.rs`）。
KEY_OK = "ok"
KEY_ERROR = "error"
KEY_CODE = "code"
KEY_MESSAGE = "message"
KEY_FROM_THREAD_ID = "from_thread_id"
#: 定时项归属的 scope 字段：user.db 在当前账号的 user_root 下。
SCOPE_FIELD = "user_root"


class ScheduleCallError(Exception):
    """sidecar 侧拒绝或网关失败；`code` 写进回执。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def unattended_turn(metadata: Mapping[str, Any]) -> bool:
    """本轮是否无人值守：metadata 标记与 ContextVar 任一为真即是。"""
    return is_unattended_metadata(dict(metadata)) or current_unattended.get()


def error_json(code: str, message: str) -> str:
    return json.dumps({KEY_OK: False, KEY_ERROR: {KEY_CODE: code, KEY_MESSAGE: message}}, ensure_ascii=False)


def identity(thread_id: str = "") -> dict[str, Any]:
    """运行时身份字段；scope 未下发或当前轮没有对话 id 时抛 `ScheduleCallError`。"""
    try:
        require_scope(SCOPE_FIELD)
    except ScopeNotPushedError as error:
        raise ScheduleCallError(error.code, str(error)) from error
    resolved = thread_id or current_thread_id.get() or ""
    if not resolved:
        raise ScheduleCallError(THREAD_SCHEDULE_TARGET_MISSING, "current conversation is unknown")
    return {KEY_FROM_THREAD_ID: resolved}


def _proxy() -> RustSecurityProxy:
    return RustSecurityProxy(config.rust_security_url)


async def call_host(method_name: str, payload: dict[str, Any], *, thread_id: str = "") -> dict[str, Any]:
    """组好身份后调宿主，返回宿主信封；身份字段最后写入，参数里同名的值被覆盖。"""
    request = {**payload, **identity(thread_id)}
    method: ProxyMethod | None = getattr(_proxy(), method_name, None)
    if method is None:
        raise ScheduleCallError(SCHEDULE_GATEWAY_FAILED, f"security gateway has no {method_name}")
    try:
        result = await method(request)
    except Exception as error:
        logger.warning("schedule gateway call %s failed: %s", method_name, error)
        raise ScheduleCallError(SCHEDULE_GATEWAY_FAILED, str(error)) from error
    if not isinstance(result, dict) or not isinstance(result.get(KEY_OK), bool):
        raise ScheduleCallError(SCHEDULE_GATEWAY_FAILED, "security gateway returned an unexpected body")
    return result


async def run_call(method_name: str, payload: dict[str, Any], extra: Mapping[str, Any] | None = None) -> str:
    """调宿主并写成给模型的 JSON 回执；成功时并入 *extra*，业务拒绝原样透传。"""
    try:
        body = await call_host(method_name, payload)
    except ScheduleCallError as error:
        return error_json(error.code, str(error))
    if body.get(KEY_OK) and extra:
        body = {**body, **extra}
    return json.dumps(body, ensure_ascii=False)
