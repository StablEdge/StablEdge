"""OSS persistence service for image-generation results.

服务职责：

1. 把每个 adapter 返回的 image item 从 ``b64_json`` 或上游 URL 解析为字节。
2. 用 deterministic 的 object key 将字节 + 缩略图上传到 OSS；对单桶 / 整体
   瞬时故障在 :mod:`image_oss_upload_retry` 中做轻量同桶重试，仍然兼容
   :class:`FailoverObjectStorage` 的跨桶 failover。
3. 写一条 ``ImageGenerationRecord`` 记录 OSS URL、usage、tracing 元数据。
4. 任一阶段失败时统一抛 ``IMAGE_OSS_PERSIST_FAILED``，并通过
   :func:`make_oss_persist_failed` 在 ``upstream_error`` 中带上稳定的
   ``sub_code`` + 诊断元数据，便于 CAB / 前端按子原因区分。

模块拆分：

* :mod:`image_oss_persist_errors` —— ``sub_code`` 常量与异常工厂。
* :mod:`image_oss_upload_retry` —— OSS ``put_object`` 同桶重试 + 失败日志回调。
* :mod:`image_oss_persist_payload` —— b64 解码、URL 拉取（含 retry）、缩略图等纯函数。

本文件只保留 :class:`ImageOssPersistService` 的编排主线。
"""

from __future__ import annotations

import asyncio
import logging
import time
import uuid
from dataclasses import dataclass

from stabledge_mh.config.constants import IMAGE_GENERATION_LOGGER
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.models.image_generation_record import ImageGenerationRecord
from stabledge_mh.domain.models.image_generation_request import ImageGenerationRequest
from stabledge_mh.domain.models.image_generation_result import (
    ImageGenerationResult,
    ImageItem,
)
from stabledge_mh.domain.models.object_storage import StoredObject
from stabledge_mh.infra.storage.failover_object_storage import maybe_pin_scope
from stabledge_mh.infra.storage.object_storage import ObjectStorage
from stabledge_mh.repo.image_generation_record_repository import (
    ImageGenerationRecordRepository,
)
from stabledge_mh.services.image_oss_persist_errors import (
    OSS_PERSIST_SUB_CODE_RECORD_WRITE,
    OSS_PERSIST_SUB_CODE_UPLOAD,
    OSS_PERSIST_SUB_CODE_URL_FETCH,
    make_oss_persist_failed,
    make_payload_malformed_exception,
)
from stabledge_mh.services.image_oss_persist_payload import (
    DEFAULT_EXTENSION,
    DEFAULT_THUMBNAIL_MAX_SIDE,
    MIME_TO_EXTENSION,
    THUMBNAIL_CONTENT_TYPE,
    THUMBNAIL_EXTENSION,
    PayloadMalformedError,
    UrlFetcher,
    _ImagePayload,
    build_thumbnail,
    decode_b64_payload,
    fetch_url_payload,
    fetch_url_payload_with_retry,
    usage_to_json,
)
from stabledge_mh.services.image_oss_upload_retry import (
    OSS_UPLOAD_DEFAULT_BACKOFF_FACTOR,
    OSS_UPLOAD_DEFAULT_INITIAL_BACKOFF_SECONDS,
    OSS_UPLOAD_DEFAULT_MAX_ATTEMPTS,
    AsyncSleeper,
    make_upload_attempt_logger,
    put_with_retry,
)

logger = logging.getLogger(IMAGE_GENERATION_LOGGER)

# 单张图 ``put_object`` 的"角色"——只用于日志区分原图还是缩略图。
# 故意常量化避免拼写漂移；新增 role 时必须同步更新日志检索规则。
_UPLOAD_ROLE_IMAGE: str = "image"
_UPLOAD_ROLE_THUMBNAIL: str = "thumbnail"

# ── URL fetch retry policy defaults ───────────────────────────────────────
#
# 上游图片 URL（Volcengine / Vertex AI 临时签名 URL；OpenAI ``b64_json``
# 不走这里）有 TTL，是 OSS 持久化最脆弱的一环；这里只暴露默认值。
_URL_FETCH_DEFAULT_MAX_ATTEMPTS = 3
_URL_FETCH_DEFAULT_INITIAL_BACKOFF_SECONDS = 0.5
_URL_FETCH_DEFAULT_BACKOFF_FACTOR = 2.0
_BACKOFF_FLOOR_SECONDS = 0.0


@dataclass(slots=True, frozen=True)
class _PersistedImage:
    image_url: str
    thumbnail_url: str
    from_b64_json: bool


@dataclass(slots=True)
class PersistResult:
    """单次 ``persist`` 调用的产物。

    同时回带 record 与按 image 顺序排列的 OSS URL，让 application service
    无需二次扫描 ``record.oss_urls`` 即可拼装 API envelope；顺序由本服务
    定义为权威顺序。
    """

    record: ImageGenerationRecord
    image_oss_urls: list[str]
    thumbnail_oss_urls: list[str]
    b64_json_persisted: bool


class ImageOssPersistService:
    """Upload image-generation results to OSS and write hub records."""

    def __init__(
        self,
        object_storage: ObjectStorage,
        record_repository: ImageGenerationRecordRepository,
        *,
        object_prefix: str,
        thumbnail_prefix: str | None = None,
        thumbnail_max_side: int = DEFAULT_THUMBNAIL_MAX_SIDE,
        thumbnail_enabled: bool = True,
        url_fetcher: UrlFetcher | None = None,
        url_fetch_max_attempts: int = _URL_FETCH_DEFAULT_MAX_ATTEMPTS,
        url_fetch_initial_backoff_seconds: float = (_URL_FETCH_DEFAULT_INITIAL_BACKOFF_SECONDS),
        url_fetch_backoff_factor: float = _URL_FETCH_DEFAULT_BACKOFF_FACTOR,
        oss_upload_max_attempts: int = OSS_UPLOAD_DEFAULT_MAX_ATTEMPTS,
        oss_upload_initial_backoff_seconds: float = (OSS_UPLOAD_DEFAULT_INITIAL_BACKOFF_SECONDS),
        oss_upload_backoff_factor: float = OSS_UPLOAD_DEFAULT_BACKOFF_FACTOR,
        async_sleep: AsyncSleeper | None = None,
    ) -> None:
        """
        :param object_storage: OSS implementation; ``put_object`` is the
            only method invoked.
        :param record_repository: image-generation record repository.
        :param object_prefix: leading path component for OSS object keys.
        :param thumbnail_enabled: when ``True`` (default — preserves the
            original behaviour) every uploaded image gets a
            Pillow-downscaled JPEG sibling and a second ``put_object``
            call. When ``False``, ``build_thumbnail`` and the thumbnail
            PUT are skipped entirely; ``thumbnail_oss_urls`` is filled
            with the original image URL so callers reading
            ``thumbnail_url`` still see a working CDN-served image
            instead of ``null``. Toggle via
            ``IMAGE_OSS_THUMBNAIL_ENABLED``.
        :param url_fetch_max_attempts: total attempts for upstream URL
            fetch, including the first try. ``1`` disables retry.
        :param oss_upload_max_attempts: total attempts for ``put_object``
            on the same ``object_key``, including the first try.
            ``FailoverObjectStorage`` may still cross-bucket failover
            within a single attempt; this retry is the outer guard for
            "all configured buckets transiently down".
        :param async_sleep: injectable async sleep; tests use a no-op
            to keep retry assertions fast.
        """
        self._object_storage = object_storage
        self._record_repository = record_repository
        self._object_prefix = object_prefix.strip().strip("/") or "image-generations"
        self._thumbnail_prefix = (
            thumbnail_prefix.strip().strip("/")
            if thumbnail_prefix and thumbnail_prefix.strip()
            else f"{self._object_prefix}/thumbnails"
        )
        self._thumbnail_max_side = max(1, int(thumbnail_max_side))
        self._thumbnail_enabled = bool(thumbnail_enabled)
        self._url_fetcher = url_fetcher or fetch_url_payload
        self._url_fetch_max_attempts = max(1, int(url_fetch_max_attempts))
        self._url_fetch_initial_backoff_seconds = max(
            _BACKOFF_FLOOR_SECONDS, float(url_fetch_initial_backoff_seconds)
        )
        self._url_fetch_backoff_factor = max(1.0, float(url_fetch_backoff_factor))
        self._oss_upload_max_attempts = max(1, int(oss_upload_max_attempts))
        self._oss_upload_initial_backoff_seconds = max(
            _BACKOFF_FLOOR_SECONDS, float(oss_upload_initial_backoff_seconds)
        )
        self._oss_upload_backoff_factor = max(1.0, float(oss_upload_backoff_factor))
        self._async_sleep = async_sleep or asyncio.sleep

    async def persist(
        self,
        *,
        request: ImageGenerationRequest,
        result: ImageGenerationResult,
        provider: ProviderEnum,
        provider_model: str,
    ) -> PersistResult:
        """Run the upload-then-record-write sequence.

        所有 per-image 上传都包在 :func:`maybe_pin_scope` 中，让
        :class:`FailoverObjectStorage` 在同一次 persist 内的图片 + 缩略图
        尽量落在同一个 bucket；非 failover storage 时该 helper 是 no-op。

        :raises ProviderException: 当上传 / 写库失败时；
            ``ErrorCodeEnum.IMAGE_OSS_PERSIST_FAILED`` (HTTP 502)，
            ``upstream_error.sub_code`` 标识具体子原因。
        """
        record_id = uuid.uuid4().hex
        oss_urls: list[str] = []
        thumbnail_oss_urls: list[str] = []
        b64_json_persisted = False

        async with maybe_pin_scope(self._object_storage):
            for index, item in enumerate(result.images, start=1):
                persisted = await self._upload_one_item(
                    item=item,
                    request=request,
                    record_id=record_id,
                    index=index,
                )
                if persisted is not None:
                    oss_urls.append(persisted.image_url)
                    thumbnail_oss_urls.append(persisted.thumbnail_url)
                    if persisted.from_b64_json:
                        b64_json_persisted = True

        record = ImageGenerationRecord(
            record_id=record_id,
            trace_id=request.trace_id,
            request_id=request.request_id,
            model_id=request.model_id,
            provider=provider,
            provider_model=provider_model,
            oss_urls=list(oss_urls),
            thumbnail_oss_urls=list(thumbnail_oss_urls),
            b64_json_persisted=b64_json_persisted,
            usage_json=usage_to_json(result.usage),
            created_at=int(time.time()),
        )
        try:
            stored = await self._record_repository.create(record)
        except Exception as exc:
            # OSS 已成功上传但 record write 失败：留有孤儿对象。**不**自动 retry——
            # 重复写记录或制造补偿语义不清的问题风险更高；compensation
            # 由独立任务负责（plan §8.3 / §12）。
            logger.error(
                "image_oss_persist record_write_failed record_id=%s "
                "trace_id=%s oss_urls=%d error=%s; orphan OSS objects "
                "left in place for compensation",
                record_id,
                request.trace_id,
                len(oss_urls),
                exc,
            )
            raise make_oss_persist_failed(
                sub_code=OSS_PERSIST_SUB_CODE_RECORD_WRITE,
                trace_id=request.trace_id,
                request_id=request.request_id,
                record_id=record_id,
            ) from exc

        return PersistResult(
            record=stored,
            image_oss_urls=oss_urls,
            thumbnail_oss_urls=thumbnail_oss_urls,
            b64_json_persisted=b64_json_persisted,
        )

    async def _upload_one_item(
        self,
        *,
        item: ImageItem,
        request: ImageGenerationRequest,
        record_id: str,
        index: int,
    ) -> _PersistedImage | None:
        payload = await self._resolve_payload(
            item=item,
            request=request,
            record_id=record_id,
            index=index,
        )
        if payload is None:
            return None

        extension = MIME_TO_EXTENSION.get(payload.content_type, DEFAULT_EXTENSION)
        object_key = f"{self._object_prefix}/{request.trace_id}/{record_id}/{index:02d}{extension}"

        # 缩略图禁用路径：跳过 Pillow decode + 第二次 put_object，
        # 由调用方决定是否需要 thumbnail。原图 PUT 仍然执行（OSS
        # 持久化的核心义务），thumbnail_url 在 _PersistedImage 里
        # 用原图 url 兜底，让 API 契约和 record 形状保持稳定。
        thumbnail: bytes | None = None
        thumbnail_key: str | None = None
        if self._thumbnail_enabled:
            thumbnail_key = (
                f"{self._thumbnail_prefix}/"
                f"{request.trace_id}/{record_id}/{index:02d}{THUMBNAIL_EXTENSION}"
            )
            try:
                thumbnail = build_thumbnail(
                    payload.content,
                    max_side=self._thumbnail_max_side,
                    record_id=record_id,
                    trace_id=request.trace_id,
                    index=index,
                )
            except PayloadMalformedError as exc:
                raise make_payload_malformed_exception(
                    trace_id=request.trace_id,
                    request_id=request.request_id,
                    record_id=record_id,
                    index=index,
                ) from exc

        image_attempts: dict[str, int] = {"n": 0}
        stored = await self._put_with_retry(
            object_key=object_key,
            content=payload.content,
            content_type=payload.content_type,
            request=request,
            record_id=record_id,
            index=index,
            role=_UPLOAD_ROLE_IMAGE,
            counter=image_attempts,
        )

        thumbnail_attempts: dict[str, int] = {"n": 0}
        if thumbnail is not None and thumbnail_key is not None:
            thumbnail_stored = await self._put_with_retry(
                object_key=thumbnail_key,
                content=thumbnail,
                content_type=THUMBNAIL_CONTENT_TYPE,
                request=request,
                record_id=record_id,
                index=index,
                role=_UPLOAD_ROLE_THUMBNAIL,
                counter=thumbnail_attempts,
            )
            thumbnail_url = thumbnail_stored.storage_url
        else:
            thumbnail_url = stored.storage_url

        if image_attempts["n"] > 1 or thumbnail_attempts["n"] > 1:
            logger.info(
                "image_oss_persist upload_succeeded_after_retry record_id=%s "
                "trace_id=%s index=%d image_attempts=%d thumbnail_attempts=%d",
                record_id,
                request.trace_id,
                index,
                image_attempts["n"],
                thumbnail_attempts["n"],
            )

        return _PersistedImage(
            image_url=stored.storage_url,
            thumbnail_url=thumbnail_url,
            from_b64_json=bool(item.b64_json),
        )

    async def _put_with_retry(
        self,
        *,
        object_key: str,
        content: bytes,
        content_type: str,
        request: ImageGenerationRequest,
        record_id: str,
        index: int,
        role: str,
        counter: dict[str, int],
    ) -> StoredObject:
        """对一次 ``put_object`` 包装同桶重试；失败时映射到 ``sub_code=upload``。

        :param role: ``"image"`` 或 ``"thumbnail"``，仅用于日志区分原图 / 缩略
            图，不参与 retry 决策。
        :param counter: 一个 ``{"n": int}`` 字典，``do_put`` 每次进入时自增
            ``counter["n"]``——失败抛错时用作 ``attempts`` 精确上报，避免
            缩略图等不到 ``max_attempts`` 就失败时报告偏大。
        """

        async def _do_put() -> StoredObject:
            counter["n"] += 1
            return await self._object_storage.put_object(
                object_key=object_key,
                content=content,
                content_type=content_type,
            )

        try:
            return await put_with_retry(
                do_put=_do_put,
                max_attempts=self._oss_upload_max_attempts,
                initial_backoff_seconds=self._oss_upload_initial_backoff_seconds,
                backoff_factor=self._oss_upload_backoff_factor,
                async_sleep=self._async_sleep,
                on_attempt_failed=make_upload_attempt_logger(
                    record_id=record_id,
                    trace_id=request.trace_id,
                    index=index,
                    object_key=object_key,
                    role=role,
                ),
            )
        except Exception as exc:
            attempts_seen = counter["n"] or 1
            logger.error(
                "image_oss_persist upload_failed record_id=%s trace_id=%s "
                "index=%d role=%s object_key=%s attempts=%d error=%s",
                record_id,
                request.trace_id,
                index,
                role,
                object_key,
                attempts_seen,
                exc,
            )
            raise make_oss_persist_failed(
                sub_code=OSS_PERSIST_SUB_CODE_UPLOAD,
                trace_id=request.trace_id,
                request_id=request.request_id,
                record_id=record_id,
                index=index,
                attempts=attempts_seen,
            ) from exc

    async def _resolve_payload(
        self,
        *,
        item: ImageItem,
        request: ImageGenerationRequest,
        record_id: str,
        index: int,
    ) -> _ImagePayload | None:
        if item.b64_json:
            try:
                return decode_b64_payload(
                    item.b64_json,
                    record_id=record_id,
                    trace_id=request.trace_id,
                    index=index,
                )
            except PayloadMalformedError as exc:
                raise make_payload_malformed_exception(
                    trace_id=request.trace_id,
                    request_id=request.request_id,
                    record_id=record_id,
                    index=index,
                ) from exc
        if item.url:
            try:
                return await fetch_url_payload_with_retry(
                    item.url,
                    fetcher=self._url_fetcher,
                    max_attempts=self._url_fetch_max_attempts,
                    initial_backoff_seconds=self._url_fetch_initial_backoff_seconds,
                    backoff_factor=self._url_fetch_backoff_factor,
                    async_sleep=self._async_sleep,
                    record_id=record_id,
                    trace_id=request.trace_id,
                    index=index,
                )
            except Exception as exc:
                raise make_oss_persist_failed(
                    sub_code=OSS_PERSIST_SUB_CODE_URL_FETCH,
                    trace_id=request.trace_id,
                    request_id=request.request_id,
                    record_id=record_id,
                    index=index,
                    attempts=self._url_fetch_max_attempts,
                ) from exc
        return None


# 历史 test 直接 ``from app.services.image_oss_persist_service import _ImagePayload``，
# 保留此别名维持兼容；新代码应直接从 ``image_oss_persist_payload`` 导入。
__all__ = [
    "ImageOssPersistService",
    "PersistResult",
    "_ImagePayload",
]
