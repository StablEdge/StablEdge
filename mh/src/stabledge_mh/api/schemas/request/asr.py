"""Request schemas of ``/v1/asr/*``: the recognition form and endpoint admin body."""

from __future__ import annotations

from typing import Any

from fastapi import Form
from pydantic import BaseModel, ConfigDict, Field

from stabledge_mh.config.asr_constants import (
    ASR_BATCH_SIZE_S_MAX,
    ASR_BATCH_SIZE_S_MIN,
    ASR_DEFAULT_BATCH_SIZE_S,
    ASR_DEFAULT_LANGUAGE,
    ASR_DEFAULT_MERGE_LENGTH_S,
    ASR_DEFAULT_MERGE_VAD,
    ASR_DEFAULT_USE_ITN,
    ASR_ENDPOINT_KIND,
    ASR_LANGUAGE_MAX_LENGTH,
    ASR_MERGE_LENGTH_S_MAX,
    ASR_MERGE_LENGTH_S_MIN,
    ASR_MODEL_DOMAIN,
    ASR_MODEL_ID_MAX_LENGTH,
)
from stabledge_mh.config.constants import (
    DEFAULT_MULTIMEDIA_AUTH_KIND,
    DEFAULT_MULTIMEDIA_PRIORITY,
    DEFAULT_MULTIMEDIA_STATUS,
    DEFAULT_MULTIMEDIA_WEIGHT,
)


class AsrRecognitionForm(BaseModel):
    """Recognition parameters; names and defaults match the original service.

    ``model`` picks the engine (``None`` -> ``funasr``); the other fields are
    FunASR options and are not used by the other engines. Out-of-range values
    are refused by :func:`asr_recognition_form`.
    """

    language: str = ASR_DEFAULT_LANGUAGE
    batch_size_s: int = ASR_DEFAULT_BATCH_SIZE_S
    merge_length_s: int = ASR_DEFAULT_MERGE_LENGTH_S
    merge_vad: bool = ASR_DEFAULT_MERGE_VAD
    use_itn: bool = ASR_DEFAULT_USE_ITN
    model: str | None = None


def asr_recognition_form(
    language: str = Form(ASR_DEFAULT_LANGUAGE, max_length=ASR_LANGUAGE_MAX_LENGTH),
    batch_size_s: int = Form(
        ASR_DEFAULT_BATCH_SIZE_S, ge=ASR_BATCH_SIZE_S_MIN, le=ASR_BATCH_SIZE_S_MAX
    ),
    merge_length_s: int = Form(
        ASR_DEFAULT_MERGE_LENGTH_S, ge=ASR_MERGE_LENGTH_S_MIN, le=ASR_MERGE_LENGTH_S_MAX
    ),
    merge_vad: bool = Form(ASR_DEFAULT_MERGE_VAD),
    use_itn: bool = Form(ASR_DEFAULT_USE_ITN),
    model: str | None = Form(None, max_length=ASR_MODEL_ID_MAX_LENGTH),
) -> AsrRecognitionForm:
    """FastAPI dependency collecting the recognition form fields.

    A blank ``model`` counts as absent (original FunASR behaviour).
    """
    return AsrRecognitionForm(
        language=language,
        batch_size_s=batch_size_s,
        merge_length_s=merge_length_s,
        merge_vad=merge_vad,
        use_itn=use_itn,
        model=(model or "").strip() or None,
    )


class AsrModelEndpointUpsertRequest(BaseModel):
    """Body of ``POST /v1/asr/model_endpoints`` (one ``multimedia_models`` row).

    Without ``uuid`` a new row is added; with it that row is updated. Allowed
    ``domain`` / ``endpoint_kind`` / ``status`` values, the YAML match and
    ``extra_config.allowed_company_uuids`` are checked by the route so the
    caller gets a field-specific 400. An update rewrites every field from this
    body (defaults included) except ``api_key_ciphertext``: left out, the
    stored key is kept; ``null`` clears it.
    """

    model_config = ConfigDict(extra="forbid", protected_namespaces=())

    uuid: str | None = Field(default=None, description="Existing row UUID to update")
    domain: str = Field(default=ASR_MODEL_DOMAIN, max_length=20)
    model_id: str = Field(min_length=1, max_length=ASR_MODEL_ID_MAX_LENGTH)
    provider: str = Field(min_length=1, max_length=50)
    provider_model_name: str = Field(min_length=1, max_length=200)
    endpoint_kind: str = Field(default=ASR_ENDPOINT_KIND, max_length=64)
    base_url: str | None = Field(default=None, max_length=500)
    api_key_ciphertext: str | None = Field(default=None)
    auth_kind: str = Field(default=DEFAULT_MULTIMEDIA_AUTH_KIND, max_length=50)
    priority: int = Field(default=DEFAULT_MULTIMEDIA_PRIORITY, ge=0)
    weight: int = Field(default=DEFAULT_MULTIMEDIA_WEIGHT, ge=1)
    max_concurrency: int | None = Field(default=None, ge=1)
    rpm_limit: int | None = Field(default=None, ge=1)
    status: str = Field(default=DEFAULT_MULTIMEDIA_STATUS, max_length=20)
    extra_config: dict[str, Any] = Field(default_factory=dict)


__all__ = ["AsrModelEndpointUpsertRequest", "AsrRecognitionForm", "asr_recognition_form"]
