"""OSS ``put_object`` 同桶轻量重试 helper。

背景：
    ``ImageOssPersistService._upload_one_item`` 一次需要 ``put_object`` 两次
    （原图 + 缩略图）。当 ``self._object_storage`` 是
    :class:`FailoverObjectStorage` 时，单次 ``put_object`` 内部已经能在桶之间
    failover；但单 bucket 部署 / 当前 pin 住的桶整体出现瞬时 5xx 时，
    failover 兜不住，整张图片 → 整次 persist 失败 → ``IMAGE_OSS_PERSIST_FAILED``。

设计要点：
    1. **只重试 transient 异常**：拦截任何 ``Exception``（注入的 storage 不一定是
       httpx / aiooss，强假设异常类型会破坏未来扩展）。
    2. **不替代 failover**：每次 retry 仍然走原 ``put_object``，
       :class:`FailoverObjectStorage` 内部仍可跨桶切换；外层 retry 只是对
       "单桶 / 整体瞬时故障" 的兜底。
    3. **指数退避**：与 ``_fetch_url_payload`` 的退避语义保持一致——
       ``initial_backoff * factor ** (attempt - 1)``，0 表示不等待。
    4. **可观测**：每次失败通过 ``on_attempt_failed`` 透出 ``attempt``、
       ``max_attempts``、``exc``、``is_final``，由调用方决定如何写日志，
       避免本模块强依赖具体 logger。
    5. **签名稳定**：``do_put`` 是无参 awaitable，调用方负责绑定
       ``object_key/content/content_type`` 与所有 metadata，本 helper 完全
       不感知 OSS key 结构。
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable

from stabledge_mh.config.constants import IMAGE_GENERATION_LOGGER
from stabledge_mh.domain.exceptions.configuration_exception import ConfigurationException
from stabledge_mh.domain.models.object_storage import StoredObject
from stabledge_mh.infra.storage.storage_errors import NonRetryableStorageError

logger = logging.getLogger(IMAGE_GENERATION_LOGGER)

# 同桶 retry 的 fast-path 退出：
#
# 1. ``NonRetryableStorageError`` —— :class:`FailoverObjectStorage` 已经判定
#    为"任何桶都会观察到同样错误"的故障（坏 ak、403、签名错配等），重试
#    只会推迟最终失败 / 触发不必要的断路器 open。
# 2. ``ConfigurationException`` —— ``AliyunOss.__init__`` 等启动期失败会抛
#    出此异常。``FailoverObjectStorage`` 在自身包装层把它映射成
#    ``NonRetryableStorageError``，但单桶直连场景下原异常会直达 retry，
#    显式纳入避免"启动配置错"被默认 retry 掩盖。
#
# 其他异常（``RetryableStorageError`` / 任意 ``Exception``）走重试链路。
_NON_RETRYABLE_EXCEPTIONS: tuple[type[BaseException], ...] = (
    NonRetryableStorageError,
    ConfigurationException,
)

# ── 默认重试参数 ───────────────────────────────────────────────────────────
#
# 这些数值同时被 ``ImageOssPersistService.__init__`` 默认值 ``oss_upload_*``
# 引用：在 service 层暴露 kwargs 以便测试 / 配置注入；保持本模块的常量为
# **唯一来源**，避免 service 与 helper 出现两份默认值。

OSS_UPLOAD_DEFAULT_MAX_ATTEMPTS: int = 3
"""总尝试次数（含首次）。``1`` 等价于关闭 retry。"""

OSS_UPLOAD_DEFAULT_INITIAL_BACKOFF_SECONDS: float = 0.5
"""第二次尝试前的等待秒数；后续按 ``factor`` 指数放大。``0`` 关闭退避。"""

OSS_UPLOAD_DEFAULT_BACKOFF_FACTOR: float = 2.0
"""退避倍数；最小为 ``1.0``。"""

_BACKOFF_FLOOR_SECONDS: float = 0.0


AsyncSleeper = Callable[[float], Awaitable[None]]
PutAttempt = Callable[[], Awaitable[StoredObject]]
AttemptFailedCallback = Callable[[int, int, BaseException, bool], None]


def upload_backoff_seconds(
    attempt: int,
    *,
    initial_backoff_seconds: float,
    backoff_factor: float,
) -> float:
    """按 ``attempt`` (1-indexed) 返回下一次重试前的等待秒数。

    ``attempt`` 是刚失败的那次（``1`` 表示首次失败、即将进入第二次尝试）。
    """
    if initial_backoff_seconds <= _BACKOFF_FLOOR_SECONDS:
        return _BACKOFF_FLOOR_SECONDS
    factor = max(1.0, float(backoff_factor))
    return initial_backoff_seconds * (factor ** max(0, attempt - 1))


async def put_with_retry(
    *,
    do_put: PutAttempt,
    max_attempts: int,
    initial_backoff_seconds: float,
    backoff_factor: float,
    async_sleep: AsyncSleeper,
    on_attempt_failed: AttemptFailedCallback,
) -> StoredObject:
    """重试包装一次 ``put_object`` 调用。

    成功时返回 :class:`StoredObject`；所有尝试失败后重新抛出最后一次异常，
    保留原始 traceback 供调用方 ``raise ... from exc`` 链接。

    :param do_put: 无参 awaitable，每次重试都重新执行；调用方自行绑定
        ``object_key/content/content_type`` 以及 FailoverObjectStorage 的
        scope 等上下文。
    :param max_attempts: 总尝试次数（含首次），``1`` 即关闭重试。
    :param initial_backoff_seconds: 首次失败后的等待秒数。
    :param backoff_factor: 后续等待时间的指数放大倍率。
    :param async_sleep: 可注入的 ``asyncio.sleep`` 等价物，方便测试。
    :param on_attempt_failed: 每次失败后回调 ``(attempt, max_attempts,
        exc, is_final)``；本模块不直接写日志，保留调用方上下文。
    :raises Exception: 所有尝试均失败时重新抛出最后一次的异常。
    """
    total_attempts = max(1, int(max_attempts))
    last_exc: BaseException | None = None
    for attempt in range(1, total_attempts + 1):
        try:
            return await do_put()
        except _NON_RETRYABLE_EXCEPTIONS as exc:
            # 同桶 retry 与跨桶 failover 都无法救援此类故障，立刻抛出避免
            # 推迟最终失败 / 触发不必要的 breaker open。这里**不**走
            # ``on_attempt_failed``（其语义是"瞬时失败 + 是否最终"），改用
            # 单独的日志记录，避免日志里出现误导性的 ``attempt=1/3 final=True``。
            logger.warning(
                "image_oss_persist upload_non_retryable error_type=%s error=%s attempt=%d/%d",
                type(exc).__name__,
                exc,
                attempt,
                total_attempts,
            )
            raise
        except Exception as exc:
            last_exc = exc
            is_final = attempt >= total_attempts
            on_attempt_failed(attempt, total_attempts, exc, is_final)
            if is_final:
                break
            await async_sleep(
                upload_backoff_seconds(
                    attempt,
                    initial_backoff_seconds=initial_backoff_seconds,
                    backoff_factor=backoff_factor,
                )
            )
    # 到达此处必定意味着 ``for`` 循环跑过至少一次失败分支；用显式 raise
    # 而不是 ``assert`` 是为了让 ``python -O`` 模式下仍能精确抛出，不会
    # 退化为 ``raise None`` 遮盖原始 bug。
    if last_exc is None:
        raise RuntimeError(
            "put_with_retry exhausted attempts but captured no exception; "
            "this indicates a programming error in retry loop control"
        )
    raise last_exc


def make_upload_attempt_logger(
    *,
    record_id: str,
    trace_id: str,
    index: int,
    object_key: str,
    role: str = "image",
) -> AttemptFailedCallback:
    """构造 ``on_attempt_failed`` 回调；闭包绑定单次上传的 metadata。

    日志格式与历史 ``image_oss_persist upload_attempt_failed`` 对齐，方便已有
    日志检索 / 告警规则继续命中；同时附加 ``attempt/max/final`` 计数与
    ``role``（原图 / 缩略图）以方便区分同一 index 下的两次 put_object。
    """

    def _on_failed(
        attempt: int,
        max_attempts: int,
        exc: BaseException,
        is_final: bool,
    ) -> None:
        logger.warning(
            "image_oss_persist upload_attempt_failed record_id=%s trace_id=%s "
            "index=%d role=%s object_key=%s attempt=%d/%d error_type=%s "
            "error=%s final=%s",
            record_id,
            trace_id,
            index,
            role,
            object_key,
            attempt,
            max_attempts,
            type(exc).__name__,
            exc,
            is_final,
        )

    return _on_failed


__all__ = [
    "AsyncSleeper",
    "AttemptFailedCallback",
    "OSS_UPLOAD_DEFAULT_BACKOFF_FACTOR",
    "OSS_UPLOAD_DEFAULT_INITIAL_BACKOFF_SECONDS",
    "OSS_UPLOAD_DEFAULT_MAX_ATTEMPTS",
    "PutAttempt",
    "make_upload_attempt_logger",
    "put_with_retry",
    "upload_backoff_seconds",
]
