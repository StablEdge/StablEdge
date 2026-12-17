"""``IMAGE_OSS_PERSIST_FAILED`` 子原因常量与统一异常工厂。

OSS 持久化链路有四条独立的失败路径，外部 ``error_code`` 都映射到
:data:`ErrorCodeEnum.IMAGE_OSS_PERSIST_FAILED`（HTTP 502）：

* :data:`OSS_PERSIST_SUB_CODE_URL_FETCH` —— 上游签名 URL 拉取，受 TTL /
  网络抖动影响最大；服务内部已经有指数退避重试。
* :data:`OSS_PERSIST_SUB_CODE_UPLOAD` —— ``put_object`` 上传到 OSS 失败，
  服务在此之上叠加同桶轻量重试。
* :data:`OSS_PERSIST_SUB_CODE_RECORD_WRITE` —— OSS 已落盘但 ``record`` 写库
  失败，留有孤儿对象，**禁止**自动重试避免重复入库 / 制造补偿语义不清。
* :data:`OSS_PERSIST_SUB_CODE_PAYLOAD_MALFORMED` —— ``b64_json`` 解码失败 /
  缩略图生成失败，属于"上游 payload 自身就有问题"，重试也救不回；保留旧
  公共文案（"upstream payload was malformed"）以兼容旧前端解析。

把这四类常量化的好处：

1. 上游调用方（业务后端 / 前端）能按 ``sub_code`` 区分
   "瞬时重试" vs "配置/资源故障" vs "上游内容损坏"，无需正则匹配错误文案。
2. 测试可以稳定锁定 ``upstream_error["sub_code"]``，避免后续扩展失败子原因
   时悄悄破坏契约。
3. 错误公共文案保留旧版以兼容历史前端，**只新增**结构化诊断字段。

``make_oss_persist_failed`` 是这四条失败路径的唯一异常构造入口。
``upstream_error`` 字段约定（按需出现，``None`` 与空串自动剔除）：

- ``sub_code`` —— 四个稳定子原因之一，永远存在；构造时白名单校验。
- ``trace_id`` / ``request_id`` —— ``ImageGenerationRequest`` 字段，用于
  跨服务（CAB / model-hub / OSS 日志）按 ``trace_id`` join。
- ``record_id`` —— 当前 persist 调用生成的 record uuid（即使最终未入库，
  也能让运维定位日志 / 孤儿对象）。
- ``index`` —— 单张图在 ``result.images`` 里的 1-based 序号。
- ``attempts`` —— 已重试次数（URL fetch / OSS upload）。

故意**不**写入：OSS credential、object_key、完整 base64、prompt、用户级
content，避免诊断字段成为信息泄漏点。
"""

from __future__ import annotations

from http import HTTPStatus
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.services.image_oss_persist_payload import PAYLOAD_MALFORMED_PUBLIC_MESSAGE

# ── sub_code 稳定值（``upstream_error.sub_code`` 字段） ─────────────────────
#
# 字符串值是跨服务契约：前端 / CAB / 运维 dashboard 都按字面值匹配，
# 改名等于破坏 API。新增子原因时**只能新增不删**。

OSS_PERSIST_SUB_CODE_URL_FETCH: str = "url_fetch"
"""上游图片签名 URL 拉取失败（含 ``_fetch_url_payload`` 已退避耗尽）。"""

OSS_PERSIST_SUB_CODE_UPLOAD: str = "upload"
"""``put_object`` 上传 OSS 失败（含同桶 retry 与跨桶 failover 均耗尽）。"""

OSS_PERSIST_SUB_CODE_RECORD_WRITE: str = "record_write"
"""OSS 已落盘但 record repository 写库失败。"""

OSS_PERSIST_SUB_CODE_PAYLOAD_MALFORMED: str = "payload_malformed"
"""``b64_json`` 解码 / 缩略图生成失败（上游 payload 自身损坏，不可重试）。"""


# 用户可见错误文案——刻意保持旧版字面值，方便前端的兼容判断。
OSS_PERSIST_PUBLIC_MESSAGE: str = (
    "image_generation result persistence failed; please retry. "
    "Operators: see logs filtered by the request trace_id."
)

# 已知的 sub_code 白名单。构造异常时强校验，防止笔误污染 DB metadata。
_VALID_SUB_CODES: frozenset[str] = frozenset(
    {
        OSS_PERSIST_SUB_CODE_URL_FETCH,
        OSS_PERSIST_SUB_CODE_UPLOAD,
        OSS_PERSIST_SUB_CODE_RECORD_WRITE,
        OSS_PERSIST_SUB_CODE_PAYLOAD_MALFORMED,
    }
)


def _put_diagnostic_if_present(
    bag: dict[str, Any],
    *,
    key: str,
    value: object,
) -> None:
    """把非空诊断字段写进 bag；空串 / None / 空 dict / 空 list 全部丢弃。

    把"None vs 空串 vs 0"的取舍集中到一个函数里，避免 errors / metadata 模块
    各自实现"什么算空"的判定漂移。
    """
    if value is None:
        return
    if isinstance(value, str) and not value:
        return
    if isinstance(value, dict | list) and not value:
        return
    bag[key] = value


def make_oss_persist_failed(
    *,
    sub_code: str,
    trace_id: str | None,
    request_id: str | None = None,
    record_id: str | None = None,
    index: int | None = None,
    attempts: int | None = None,
    message: str | None = None,
) -> ProviderException:
    """构造一个统一的 ``IMAGE_OSS_PERSIST_FAILED`` ``ProviderException``。

    调用方负责自行 ``raise ... from cause`` 链接原异常——这里不直接 ``raise``，
    让调用点保留 ``except ... as exc`` 上下文，便于日志层附加 ``exc``。

    :param sub_code: 四个稳定 ``OSS_PERSIST_SUB_CODE_*`` 之一；非白名单值
        会立刻抛 :class:`ValueError`，避免笔误悄悄进入 DB metadata。
    :param trace_id: ``ImageGenerationRequest.trace_id``——跨服务 join 日志
        的唯一锚点。空串 / ``None`` 都会被丢弃，避免无效字段污染。
    :param request_id: ``ImageGenerationRequest.request_id``，可选。
    :param record_id: 当前 persist 调用的 record uuid，可选。
    :param index: 出错图片在 ``result.images`` 中的 1-based 序号，可选。
    :param attempts: 该子原因下已经累计的尝试次数（含首次），可选。
    :param message: 可选的公共错误文案；默认使用通用
        :data:`OSS_PERSIST_PUBLIC_MESSAGE`（旧前端兼容）。仅在
        ``payload_malformed`` 等需要保留旧文案的路径上由调用方显式传入。
    """
    if sub_code not in _VALID_SUB_CODES:
        raise ValueError(
            f"unknown OSS persist sub_code: {sub_code!r}; "
            f"expected one of {sorted(_VALID_SUB_CODES)}"
        )
    upstream_error: dict[str, Any] = {"sub_code": sub_code}
    _put_diagnostic_if_present(upstream_error, key="trace_id", value=trace_id)
    _put_diagnostic_if_present(upstream_error, key="request_id", value=request_id)
    _put_diagnostic_if_present(upstream_error, key="record_id", value=record_id)
    if index is not None:
        upstream_error["index"] = int(index)
    if attempts is not None:
        upstream_error["attempts"] = int(attempts)
    return ProviderException(
        message=message or OSS_PERSIST_PUBLIC_MESSAGE,
        code=ErrorCodeEnum.IMAGE_OSS_PERSIST_FAILED,
        status_code=HTTPStatus.BAD_GATEWAY,
        upstream_error=upstream_error,
    )


def make_payload_malformed_exception(
    *,
    trace_id: str | None = None,
    request_id: str | None = None,
    record_id: str | None = None,
    index: int | None = None,
) -> ProviderException:
    """``IMAGE_OSS_PERSIST_FAILED`` with the legacy malformed-payload message.

    b64 解码 / 缩略图生成失败时使用：保留旧公共文案不变（旧前端按文案兼容
    匹配），同时携带 ``sub_code=payload_malformed`` + trace/index 诊断字段，
    让 CAB / 前端 / 运维能在不解析文案的前提下识别这一类。
    """
    return make_oss_persist_failed(
        sub_code=OSS_PERSIST_SUB_CODE_PAYLOAD_MALFORMED,
        trace_id=trace_id,
        request_id=request_id,
        record_id=record_id,
        index=index,
        message=PAYLOAD_MALFORMED_PUBLIC_MESSAGE,
    )


__all__ = [
    "OSS_PERSIST_PUBLIC_MESSAGE",
    "OSS_PERSIST_SUB_CODE_PAYLOAD_MALFORMED",
    "OSS_PERSIST_SUB_CODE_RECORD_WRITE",
    "OSS_PERSIST_SUB_CODE_UPLOAD",
    "OSS_PERSIST_SUB_CODE_URL_FETCH",
    "make_oss_persist_failed",
    "make_payload_malformed_exception",
]
