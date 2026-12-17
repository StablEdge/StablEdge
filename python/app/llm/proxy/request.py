"""发往 DAB 的请求构造：API base 解析、payload / 请求头组装与 payload 抓取。

stream / non-stream 共用同一套组包，保证两条路径的 wire 完全一致。
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

from app.agent.team_hooks import TRIGGER_REF_FIELD, trigger_ref_extra
from app.llm.model_key import require_concrete_model_key
from app.primitives.messages import BaseMessage

from .cache_ttl import with_prompt_cache_ttl
from .capture_switch import capture_dir, capture_enabled
from .constants import (
    MAX_TOKENS_STOP_DONE,
    MAX_TOKENS_STOP_FIELD,
    PARAM_REASONING_EFFORT,
    PARAM_THINKING,
)
from .context import (
    acquire_attempt_id,
    current_cache_epoch,
    current_cache_metadata_capability,
    current_context_meta,
    current_conversation_id,
    current_quota_request_id,
    current_request_purpose,
    payload_fingerprint,
    wire_cache_affinity,
)
from .context_dump import dump_full_context
from .output_limit import current_max_tokens_stop
from .serialization import _messages_to_dicts
from .system_prompt_dump import dump_system_prompt
from .tool_schema import normalize_and_validate_tools

logger = logging.getLogger(__name__)

_VALID_URL_SCHEMES = ("http://", "https://")
BACKEND_URL_NOT_CONFIGURED_MSG = (
    "desktopAgentBackend 地址未配置（缺少 http(s) 协议）。"
    "sidecar 尚未收到后端凭证（常见于 dev 热重载后前端未重新推送，或登录态丢失）。"
    "请重新登录或重启应用以重新下发后端地址。"
)


def _resolve_api_base(base_url: str) -> str:
    """Resolve the desktopAgentBackend API base, failing fast if misconfigured.

    `base_url` 只能来自本次请求的**凭据租约**——它与同一次请求用的 token 出自同一
    个值。这里不再回落到全局 config：那条回落让"新 token 打到旧源站"成为可达状态，
    而那类错配的表现就是一次难以复现的 401。

    取不到时 fail-fast 给出可诊断错误，而不是让 httpx 在底层抛 cryptic 的
    ``UnsupportedProtocol``。
    """
    from app.config import derive_desktop_agent_api_base

    api_base = derive_desktop_agent_api_base(base_url)
    if not api_base.startswith(_VALID_URL_SCHEMES):
        raise RuntimeError(BACKEND_URL_NOT_CONFIGURED_MSG)
    return api_base


def _build_params(kwargs: dict, stop: list[str] | None) -> dict:
    """构造发往后端的 `params`。

    - `stop`：LangChain 透传的停止序列。
    - `thinking` / `reasoning_effort`：agent_node 经 `.bind(...)` 按深度思考
      开关 + 选中档位注入到 kwargs，落到 `params` 让后端 `_prepare_chat_model`
      据此设定 thinking 与强度（详见后端的 thinking 归一化）。
      未绑定时此处也不带，由模型默认行为决定。
    """
    params: dict[str, Any] = {}
    if stop:
        params["stop"] = stop
    thinking = kwargs.get(PARAM_THINKING)
    if thinking:
        params[PARAM_THINKING] = thinking
    reasoning_effort = kwargs.get(PARAM_REASONING_EFFORT)
    if reasoning_effort:
        params[PARAM_REASONING_EFFORT] = reasoning_effort
    return params


def _build_extra(kwargs: dict) -> dict:
    """Extract tool-related kwargs into the 'extra' payload dict.

    `tool_choice` 用 `key in kwargs` 而非 truthy 判定：OpenAI 协议中
    `"none"`（明确禁用工具）、`{"type":"function",...}` 都是合法值，但前者
    会被 `kwargs.get("tool_choice")` 的 truthy 检查吞掉，导致后端误以为
    没指定工具策略。只有 `None` 才视为"未提供"。
    """
    extra: dict[str, Any] = {}
    if kwargs.get("tools"):
        # bind_tools 已先校验；出站组包再做一次，覆盖直接 bind(kwargs) 等旁路。
        extra["tools"] = normalize_and_validate_tools(kwargs["tools"])
    if "tool_choice" in kwargs and kwargs["tool_choice"] is not None:
        extra["tool_choice"] = kwargs["tool_choice"]
    purpose = current_request_purpose.get()
    if purpose:
        extra["purpose"] = purpose
    # 同事请求触发的轮次：白名单内的 trigger_ref 透传给 DAB 记账与审计，非白名单类型不带。
    trigger_ref = trigger_ref_extra()
    if trigger_ref:
        extra[TRIGGER_REF_FIELD] = trigger_ref
    return extra


def _build_request_payload(
    model_key: str,
    messages: list[BaseMessage],
    kwargs: dict,
    stop: list[str] | None,
) -> dict[str, Any]:
    """组装发往 DAB 的请求体（stream / non-stream 共用，确保 wire 完全一致）。"""
    return _build_request_payload_with_fingerprint(model_key, messages, kwargs, stop)[0]


def _build_request_payload_with_fingerprint(
    model_key: str,
    messages: list[BaseMessage],
    kwargs: dict,
    stop: list[str] | None,
) -> tuple[dict[str, Any], str | None]:
    """`_build_request_payload` 的内部版本，额外返回 attempt 追踪用的 payload 指纹。

    `quota_request_id` 按用户回合固定（DAB 配额 / 用量归属靠它）；`attempt_id` 对每次
    实际发出的请求唯一（见 `context.AttemptTracker`），两者在此解耦。没有
    `quota_request_id` 时两者都不带，指纹为 `None`。
    """
    model_key = require_concrete_model_key(model_key)
    payload: dict[str, Any] = {
        "model_key": model_key,
        "messages": _messages_to_dicts(messages),
        "params": _build_params(kwargs, stop),
    }
    # 输出上限截断照常收尾（P-040c）：只有主对话请求在续写包装里经 `current_max_tokens_stop` 带上；
    # 起标题、压缩摘要等辅助请求不带，仍是错误口径。老 DAB 忽略未知字段。
    if current_max_tokens_stop.get() == MAX_TOKENS_STOP_DONE:
        payload[MAX_TOKENS_STOP_FIELD] = MAX_TOKENS_STOP_DONE
    conv_id = current_conversation_id.get()
    if conv_id:
        payload["conversation_id"] = conv_id
    quota_request_id = current_quota_request_id.get()
    if quota_request_id:
        payload["quota_request_id"] = quota_request_id
    if current_cache_metadata_capability.get():
        payload["cache_epoch"] = max(1, int(current_cache_epoch.get()))
        cache_affinity = wire_cache_affinity()
        if cache_affinity:
            payload["cache_affinity"] = cache_affinity
        context_meta = current_context_meta.get()
        required_snapshot_fields = {
            "system_fingerprint",
            "tools_fingerprint",
            "history_prefix_fingerprint",
            "model_fingerprint",
            "request_options_fingerprint",
            "scope_fingerprint",
            "instruction_snapshot_fingerprint",
            "mode_signature",
            "structure_fingerprint",
        }
        if not context_meta or not required_snapshot_fields.issubset(context_meta):
            missing = sorted(required_snapshot_fields - set(context_meta or {}))
            raise RuntimeError(f"LLM cache metadata bypassed CacheBoundaryCoordinator; missing={','.join(missing)}")
        payload["context_meta"] = dict(context_meta)

    extra = with_prompt_cache_ttl(_build_extra(kwargs), model_key)
    if extra:
        payload["extra"] = extra
    if not quota_request_id:
        return payload, None
    fingerprint = payload_fingerprint(payload)
    payload["attempt_id"] = acquire_attempt_id(quota_request_id, fingerprint)
    return payload, fingerprint


def _request_headers(token: str, device_uuid: str) -> dict[str, str]:
    """组装到 DAB 的请求头。

    设备标识来自租约而非全局配置：租约与 token 同源同代，全局配置则可能是上一份
    登录上下文遗留的。
    """
    headers = {"Authorization": f"Bearer {token}"}
    if device_uuid:
        headers["X-Device-UUID"] = device_uuid
    return headers


def _capture_request_payload(url: str, payload: dict[str, Any], *, stream: bool) -> Path | None:
    """Best-effort dump of the exact sidecar -> desktopAgentBackend payload.

    只在记录开关打开时写盘（环境变量或设置页「文件」里的按钮），平时不把对话原文落盘。
    每次调用写一份完整 JSON，并更新对话级 index 供相邻轮次比对；返回这份文件，
    请求结束后把用量补记进 index。
    """
    dump_system_prompt(payload)
    if not capture_enabled():
        return None
    try:
        out_path = dump_full_context(capture_dir(), payload, url=url, stream=stream)
        if out_path is not None:
            logger.warning("Captured LLM upstream payload: %s", out_path)
        return out_path
    except Exception:
        logger.warning("Failed to capture LLM upstream payload", exc_info=True)
        return None
