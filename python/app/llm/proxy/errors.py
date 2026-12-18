"""LLM/Sidecar 409 的结构化分类与安全透传。

只从上游 JSON 的错误元数据和响应头提取有限字段；不透传请求正文、响应正文、
绝对路径、凭据或疑似 base64。409 一律视为不可泛化重放。`upstream_error` 只按
显式键白名单读取数值 / 短码（见 `upstream_error.py`），其余键一律不碰。
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any, Final

import httpx

from app.logging_redaction import log_digest, redact_paths

from .cache_conflict import next_free_epoch_from
from .context_overflow import normalize_context_overflow
from .gateway_codes import GATEWAY_NON_RETRYABLE_CODES as _GATEWAY_NON_RETRYABLE_CODES
from .personal_balance import PERSONAL_BALANCE_FIELD, PERSONAL_GATE_STATUS, personal_balance_snapshot
from .retry_after import retry_after_from_fields, retry_after_from_response
from .skill_validation import skill_validation_ids
from .upstream_error import as_mapping as _mapping
from .upstream_error import passthrough_category as _upstream_category
from .upstream_error import safe_id as _safe_id
from .upstream_error import upstream_error_snapshot as _upstream_error_snapshot

CATEGORY_HARNESS_STALE: Final = "harness_stale_revision"
CATEGORY_LOCAL_CAS: Final = "local_cas_conflict"
CATEGORY_PROMPT_CACHE: Final = "dab_prompt_cache_conflict"
CATEGORY_QUOTA_PERMISSION: Final = "quota_or_permission_conflict"
CATEGORY_UNKNOWN: Final = "unknown_conflict"
CATEGORY_UPSTREAM_HTTP: Final = "upstream_http_error"
CATEGORY_INTERNAL: Final = "internal_error"

#: 桌面端自己的 JWT 自然到期。本地可修复——换取更高 generation 的凭据租约后即可
#: 恢复，是唯一允许首帧前自动重试的 401 分类。
CODE_DESKTOP_TOKEN_EXPIRED: Final = "DESKTOP_TOKEN_EXPIRED"
#: 桌面端 JWT 非法 / 会话被撤销。刷新无用，必须重新登录，绝不重试。
CODE_DESKTOP_TOKEN_INVALID: Final = "DESKTOP_TOKEN_INVALID"
CODE_DESKTOP_SESSION_REVOKED: Final = "DESKTOP_SESSION_REVOKED"
#: DAB 对上游 provider 凭据失败的稳定映射；与桌面端凭据无关。
CODE_PROVIDER_AUTH_FAILED: Final = "PROVIDER_AUTH_FAILED"

_ID_FIELDS = ("request_id", "requestId", "trace_id", "traceId")
_ATTEMPT_FIELDS = ("attempt_id", "attemptId")
#: DAB 用量结算 outbox 事件 ID；`USAGE_ACCOUNTING_UNAVAILABLE` 时桌面端凭它轮询
#: `GET /usage-settlements/{event_uuid}` 确认结算是否已落地。
_SETTLEMENT_EVENT_FIELDS = ("settlement_event_uuid", "settlementEventUuid")
#: 稳定 wire code 优先；`category` 只是 DAB 的粗分类（如 `dab_encryption_skill`、
#: `dab_prompt_cache_conflict`），仅在信封没有 code 时兜底，否则桌面端目录永远匹配不到具体码。
_CODE_FIELDS = ("code", "error_code", "errorCode", "category", "type")
_DETAIL_FIELDS = ("detail", "message", "error")
_REQUEST_HEADERS = ("x-request-id", "x-trace-id", "request-id")
_ATTEMPT_HEADERS = ("x-attempt-id", "attempt-id")
_QUOTA_FIELDS = ("yyyymm", "budget", "used", "remaining", "unlimited", "source")
_STABLE_ERROR_STATUS = {
    "USAGE_ACCOUNTING_UNAVAILABLE": 503,
    "QUOTA_EXHAUSTED": 403,
    "PROVIDER_QUOTA_EXHAUSTED": 402,  # 该模型服务额度用尽（DAB 固定文案）：只换模型，不原样重试
    **PERSONAL_GATE_STATUS,  # 个人余额不足 / 未实名：充值或实名后由用户手动重试
    "COMPANY_BALANCE_INSUFFICIENT": 402,  # 公司钱包用完（P-037）：只能管理员充值，不重试、不换模型
    "ENTITLEMENT_UNAVAILABLE": 503,
    "DESKTOP_PRODUCT_DISABLED": 403,
    "AGENT_ACCESS_DENIED": 403,
}
NON_RETRYABLE_ERROR_CODES = tuple(
    dict.fromkeys(name.lower() for name in (*_STABLE_ERROR_STATUS, *_GATEWAY_NON_RETRYABLE_CODES))
)
_CREDENTIAL = re.compile(
    r"(?i)\b(authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret)"
    r"\b\s*[:=]\s*[^\s,;]+"
)
_BASE64 = re.compile(r"\b[A-Za-z0-9+/]{80,}={0,2}\b")


def _safe_text(value: Any, *, fallback: str = "", limit: int = 500) -> str:
    if isinstance(value, dict):
        value = next((value.get(key) for key in (*_DETAIL_FIELDS, *_CODE_FIELDS) if value.get(key)), "")
    if not isinstance(value, str | int | float):
        return fallback
    text = " ".join(str(value).split())
    text = _CREDENTIAL.sub(r"\1=[REDACTED]", text)
    text = redact_paths(text)
    text = _BASE64.sub("[REDACTED_BASE64]", text)
    return text[:limit] or fallback


def _first(mapping: dict[str, Any], fields: tuple[str, ...]) -> Any:
    return next((mapping.get(field) for field in fields if mapping.get(field) is not None), None)


def _quota_snapshot(value: Any) -> dict[str, Any] | None:
    mapping = _mapping(value)
    if not mapping or "budget" not in mapping or "remaining" not in mapping:
        return None
    return {key: mapping[key] for key in _QUOTA_FIELDS if key in mapping} or None


def classify_conflict(*, status: int, code: str = "", detail: str = "") -> str | None:
    """只分类 409；非冲突状态不借用 unknown_conflict。"""
    text = f"{code} {detail}".lower().replace("-", "_")
    if status != 409:
        return None
    if "harness" in text and ("stale" in text or "revision" in text):
        return CATEGORY_HARNESS_STALE
    if any(marker in text for marker in ("cas_conflict", "compare_and_swap", "state_conflict", "etag_conflict")):
        return CATEGORY_LOCAL_CAS
    prompt_cache = (
        any(
            marker in text
            for marker in (
                "historical_cache_prefix_changed",
                "historical cache prefix changed",
                "cache_prefix_changed",
                "cache prefix changed",
                "cache_epoch_mismatch",
                "cache epoch mismatch",
                "cache_prefix_mismatch",
                "cache prefix mismatch",
                "cache_prefix_drift",
                "cache prefix drift",
            )
        )
        or ("prompt_cache" in text or "prompt cache" in text)
        and any(marker in text for marker in ("prefix", "epoch", "conflict", "mismatch"))
    )
    if prompt_cache:
        return CATEGORY_PROMPT_CACHE
    if any(marker in text for marker in ("quota", "permission", "forbidden", "entitlement", "capability")):
        return CATEGORY_QUOTA_PERMISSION
    return CATEGORY_UNKNOWN


def error_category(*, status: int, code: str = "", detail: str = "") -> str:
    """完整错误类别：409 细分冲突，其它 HTTP 与内部错误明确分流。"""
    conflict = classify_conflict(status=status, code=code, detail=detail)
    if conflict:
        return conflict
    return CATEGORY_UPSTREAM_HTTP if status >= 400 else CATEGORY_INTERNAL


def log_id_digest(value: Any) -> str:
    """日志关联 ID 的不可逆短摘要；payload 仍可保留校验后的原 ID。"""
    safe = _safe_id(value)
    if not safe:
        return "-"
    return log_digest(safe)


@dataclass(frozen=True)
class UpstreamErrorInfo:
    status: int
    category: str
    detail: str
    request_id: str | None = None
    attempt_id: str | None = None
    code: str | None = None
    quota: dict[str, Any] | None = None
    retryable: bool | None = None
    upstream_service: str | None = None
    upstream_http_status: int | None = None
    upstream_trace_id: str | None = None
    upstream_request_id: str | None = None
    settlement_event_uuid: str | None = None
    #: `upstream_error` 白名单投影（见 `upstream_error.upstream_error_snapshot`），仅限数值 / 短码键。
    upstream_error: dict[str, Any] | None = None
    personal_balance: dict[str, str] | None = None  # 见 `personal_balance.py`，只在余额不足时有
    #: 上游建议的重试等待秒数（`Retry-After` 头 / 信封 `retry_after[_ms]`）；只供限流交接裁决，不透传。
    retry_after_seconds: float | None = None
    #: Skill 结果校验拒绝（Q279）：非该类为 None；命中时为待替换的 tool_use_id（可能为空）。不外发。
    skill_validation_ids: tuple[str, ...] | None = None
    #: 前缀冲突 409 信封顶层的 DAB 建议空闲 epoch（见 `cache_conflict`）；只供 rebase 使用，不外发。
    next_free_epoch: int | None = None

    def as_payload(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "status": self.status,
            "category": self.category,
            "detail": self.detail,
        }
        for key in ("request_id", "attempt_id", "code"):
            value = getattr(self, key)
            if value:
                payload[key] = value
        if self.quota:
            payload["quota"] = self.quota
        if self.retryable is not None:
            payload["retryable"] = self.retryable
        if self.upstream_service:
            payload["upstream_service"] = self.upstream_service
        if self.upstream_http_status is not None:
            payload["upstream_http_status"] = self.upstream_http_status
        if self.upstream_trace_id:
            payload["upstream_trace_id"] = self.upstream_trace_id
        if self.upstream_request_id:
            payload["upstream_request_id"] = self.upstream_request_id
        if self.settlement_event_uuid:
            payload["settlement_event_uuid"] = self.settlement_event_uuid
        if self.upstream_error:
            payload["upstream_error"] = dict(self.upstream_error)
        payload |= {PERSONAL_BALANCE_FIELD: dict(self.personal_balance)} if self.personal_balance else {}
        return payload


class BackendProxyHttpError(RuntimeError):
    """保留脱敏后的上游 HTTP 错误元数据，不保留原始 body；被压成参数错误码的超长在此统一改判。"""

    def __init__(self, info: UpstreamErrorInfo) -> None:
        super().__init__(f"Backend LLM HTTP {info.status}: {info.detail}")  # 改判只换 code，文案不变
        self.info = self.display_info = info = normalize_context_overflow(info)
        self.status = info.status
        self.category = info.category


def is_prompt_cache_conflict(exc: BaseException | None) -> bool:
    """异常链里是否有 DAB 的前缀冲突 409。

    走整条 `__cause__` / `__context__` 链而不是只看最外层：LangChain 及其它
    包装器常把原异常压成只剩 message 的 RuntimeError，这时按文本回退分类
    （限定 proxy 自己的稳定前缀，避免正文里的 409 被误判）。
    """
    current: BaseException | None = exc
    seen: set[int] = set()
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, BackendProxyHttpError):
            if current.status == 409 and current.category == CATEGORY_PROMPT_CACHE:
                return True
        else:
            text = str(current)
            if "backend llm http 409:" in text.lower():
                if classify_conflict(status=409, detail=text) == CATEGORY_PROMPT_CACHE:
                    return True
        current = current.__cause__ or current.__context__
    return False


def is_desktop_credential_stale(exc: BaseException | None) -> bool:
    """异常链里是否有"桌面端 JWT 到期"这一类**本地可修复**的 401。

    这是流式请求首帧前自动重试的唯一闸门，因此必须 fail-closed：只认 DAB 明确
    下发的 `DESKTOP_TOKEN_EXPIRED`。裸 401、未知 code、`PROVIDER_AUTH_FAILED`
    与会话撤销全部返回 `False`——流式重放会重复计费、重复执行工具并可能产出重复
    内容，宁可让用户显式重试，也不能靠猜测自动重放。

    走整条 `__cause__` / `__context__` 链：LangChain 等包装器常把原异常压成只剩
    message 的 RuntimeError，与 `is_prompt_cache_conflict` 同一考虑。这里**不做**
    文本兜底判定——文本里出现 401 不足以证明它是我方 token 到期。
    """
    current: BaseException | None = exc
    seen: set[int] = set()
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, BackendProxyHttpError):
            info = current.info
            if info.upstream_http_status == 401:
                return False
            return (info.code or "") == CODE_DESKTOP_TOKEN_EXPIRED
        current = current.__cause__ or current.__context__
    return False


def error_from_response(response: httpx.Response) -> BackendProxyHttpError:
    try:
        raw = json.loads(response.content)
    except (json.JSONDecodeError, UnicodeDecodeError):
        raw = {}
    root = _mapping(raw)
    nested = _mapping(root.get("error"))
    detail_value = _first(root, _DETAIL_FIELDS)
    if isinstance(detail_value, dict):
        nested = {**detail_value, **nested}
    code = _safe_text(_first(nested, _CODE_FIELDS) or _first(root, _CODE_FIELDS), limit=100)
    detail = _safe_text(
        _first(nested, _DETAIL_FIELDS) or _first(root, _DETAIL_FIELDS),
        fallback=f"Backend LLM HTTP {response.status_code}",
    )
    quota = _quota_snapshot(nested.get("quota") or root.get("quota"))
    request_id = _safe_id(_first(nested, _ID_FIELDS) or _first(root, _ID_FIELDS))
    attempt_id = _safe_id(_first(nested, _ATTEMPT_FIELDS) or _first(root, _ATTEMPT_FIELDS))
    if not request_id:
        request_id = next(
            (_safe_id(response.headers.get(name)) for name in _REQUEST_HEADERS if response.headers.get(name)), None
        )
    if not attempt_id:
        attempt_id = next(
            (_safe_id(response.headers.get(name)) for name in _ATTEMPT_HEADERS if response.headers.get(name)), None
        )
    info = UpstreamErrorInfo(
        status=response.status_code,
        category=_upstream_category(response.status_code, nested, root)
        or error_category(status=response.status_code, code=code, detail=detail),
        detail=detail,
        request_id=request_id,
        attempt_id=attempt_id,
        code=code or None,
        quota=quota,
        retryable=(
            nested.get("retryable")
            if isinstance(nested.get("retryable"), bool)
            else root.get("retryable")
            if isinstance(root.get("retryable"), bool)
            else None
        ),
        upstream_service=_safe_text(nested.get("upstream_service") or root.get("upstream_service"), limit=64) or None,
        upstream_http_status=(
            int(nested.get("upstream_http_status") or root.get("upstream_http_status"))
            if str(nested.get("upstream_http_status") or root.get("upstream_http_status") or "").isdigit()
            else None
        ),
        upstream_trace_id=_safe_id(nested.get("upstream_trace_id") or root.get("upstream_trace_id")),
        upstream_request_id=_safe_id(nested.get("upstream_request_id") or root.get("upstream_request_id")),
        settlement_event_uuid=_safe_id(
            _first(nested, _SETTLEMENT_EVENT_FIELDS) or _first(root, _SETTLEMENT_EVENT_FIELDS)
        ),
        upstream_error=_upstream_error_snapshot(nested.get("upstream_error") or root.get("upstream_error")),
        personal_balance=personal_balance_snapshot(code, nested, root),
        retry_after_seconds=retry_after_from_response(response, nested, root),
        skill_validation_ids=skill_validation_ids(raw),
        next_free_epoch=next_free_epoch_from(nested, root),
    )
    return BackendProxyHttpError(info)


def error_from_event(event: dict[str, Any]) -> BackendProxyHttpError | RuntimeError:
    """解析 HTTP 200 流内的 error 事件；只读取错误元数据白名单。"""
    status_value = event.get("status") or event.get("status_code") or event.get("statusCode")
    try:
        status = int(status_value or 0)
    except (TypeError, ValueError):
        status = 0
    code = _safe_text(_first(event, _CODE_FIELDS), limit=100)
    detail = _safe_text(
        _first(event, _DETAIL_FIELDS),
        fallback="LLM stream error (no detail)",
    )
    if not status:
        status = _STABLE_ERROR_STATUS.get((code or "").upper(), 0)
    retryable = event.get("retryable") if isinstance(event.get("retryable"), bool) else None
    if not status and not code and retryable is None:
        return RuntimeError(f"Backend LLM error: {detail}")
    info = UpstreamErrorInfo(
        status=status,
        category=_upstream_category(status, event) or error_category(status=status, code=code, detail=detail),
        detail=detail,
        request_id=_safe_id(_first(event, _ID_FIELDS)),
        attempt_id=_safe_id(_first(event, _ATTEMPT_FIELDS)),
        code=code or None,
        quota=_quota_snapshot(event.get("quota")),
        retryable=retryable,
        upstream_service=_safe_text(event.get("upstream_service"), limit=64) or None,
        upstream_http_status=(
            int(event["upstream_http_status"]) if str(event.get("upstream_http_status") or "").isdigit() else None
        ),
        upstream_trace_id=_safe_id(event.get("upstream_trace_id")),
        upstream_request_id=_safe_id(event.get("upstream_request_id")),
        settlement_event_uuid=_safe_id(_first(event, _SETTLEMENT_EVENT_FIELDS)),
        upstream_error=_upstream_error_snapshot(event.get("upstream_error")),
        personal_balance=personal_balance_snapshot(code, event),
        retry_after_seconds=retry_after_from_fields(event),
        skill_validation_ids=skill_validation_ids(event),
        next_free_epoch=next_free_epoch_from(event),
    )
    return BackendProxyHttpError(info)


def structured_error_payload(exc: BaseException) -> dict[str, Any]:
    """生成 sidecar SSE 可安全透传的错误字段。"""
    if isinstance(exc, BackendProxyHttpError):
        return {"message": str(exc), **exc.display_info.as_payload()}
    detail = _safe_text(str(exc), fallback=type(exc).__name__)
    status = int(getattr(exc, "status_code", 0) or 0)
    code = _safe_text(getattr(exc, "code", ""), limit=100)
    return {
        "message": detail,
        "status": status,
        "category": error_category(status=status, code=code, detail=detail),
        "detail": detail,
        **({"code": code} if code else {}),
    }


def conflict_detail(detail: str, *, category: str | None = None, code: str | None = None) -> dict[str, Any]:
    """FastAPI HTTPException 的 409 detail 形状。"""
    safe_detail = _safe_text(detail, fallback="Conflict")
    safe_code = _safe_text(code or "", limit=100)
    return {
        "status": 409,
        "category": category or classify_conflict(status=409, code=safe_code, detail=safe_detail),
        "detail": safe_detail,
        **({"code": safe_code} if safe_code else {}),
    }
