"""Image generation record domain model.

A hub-side persistence primitive for image-generation results. Each
successful image call gets one ``ImageGenerationRecord`` that captures
the model / provider / OSS URLs / usage snapshot, keyed by
``record_id`` (a hub-side UUID, distinct from the OSS object key and
from any provider's request id).

The repository is either in-memory or a SqlAlchemy implementation
backed by the ``image_generation_record`` table. The dataclass shape
fits both — fields that map 1:1 to a SQL column are documented inline.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from stabledge_mh.domain.enums.provider_enum import ProviderEnum


@dataclass(slots=True, frozen=True)
class ImageGenerationRecord:
    """One persisted image-generation result.

    :ivar record_id: hub-side UUID; primary key of the future SQL
        table. Distinct from any OSS object key or vendor request id.
    :ivar trace_id: distributed trace identifier (echoed from the API
        request envelope).
    :ivar request_id: per-request identifier (echoed from the API
        request envelope).
    :ivar model_id: client-supplied model slug (e.g. ``gpt-image-2``);
        not the vendor model name. Stored for analytics joins.
    :ivar provider: provider that actually served the call (one of
        :class:`ProviderEnum`'s image-domain values).
    :ivar provider_model: vendor-side model identifier (e.g. Azure
        deployment name). Stored alongside ``model_id`` to keep the
        SQL row diagnosable without joining the model_config table.
    :ivar oss_urls: list of OSS public URLs for each generated image.
        Empty when the OSS persist toggle is off (caller may still
        receive ``b64_json`` directly in that case).
    :ivar thumbnail_oss_urls: OSS public URLs for max-side-512px
        thumbnails. Kept parallel to ``oss_urls`` by image order.
    :ivar b64_json_persisted: True when the response also carried
        b64_json payloads even after OSS upload (callers requesting
        ``response_format=b64_json`` get both URL + base64 to keep
        upstream contract intact).
    :ivar usage_json: serialized ``ImageUsage`` snapshot for billing
        / analytics. Stored as plain JSON so the SQL row does not
        require a structured type.
    :ivar created_at: unix epoch seconds; populated at record creation
        time (not the upstream provider's "created" timestamp, which
        may be 0 for some providers).
    """

    record_id: str
    trace_id: str
    request_id: str
    model_id: str
    provider: ProviderEnum
    provider_model: str
    oss_urls: list[str] = field(default_factory=list)
    thumbnail_oss_urls: list[str] = field(default_factory=list)
    b64_json_persisted: bool = False
    usage_json: dict[str, Any] = field(default_factory=dict)
    created_at: int = 0
