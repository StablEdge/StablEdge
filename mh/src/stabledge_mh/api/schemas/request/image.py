from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from stabledge_mh.config.constants import (
    DEFAULT_IMAGE_ASPECT_RATIO,
    DEFAULT_IMAGE_MODE,
    DEFAULT_IMAGE_N,
    DEFAULT_IMAGE_NORMALIZE_TO_OSS,
    DEFAULT_IMAGE_QUALITY,
    DEFAULT_IMAGE_RESPONSE_FORMAT,
    DEFAULT_IMAGE_SIZE,
    IMAGE_N_MAX,
    IMAGE_N_MIN,
    IMAGE_PROMPT_MAX_LENGTH,
    IMAGE_PROMPT_MIN_LENGTH,
)


class ImageGenerationRequest(BaseModel):
    """OpenAI Images API-compatible request shape.

    The schema is intentionally a superset of OpenAI Images API to allow
    multi-provider passthrough; provider-specific knobs go through the
    ``extra`` escape hatch. The model rejects unknown top-level fields to
    keep the wire shape strict and forward-compatible.
    """

    model_config = ConfigDict(extra="forbid")

    model: str = Field(min_length=1, description="model_id slug resolved by the registry")
    prompt: str = Field(min_length=IMAGE_PROMPT_MIN_LENGTH, max_length=IMAGE_PROMPT_MAX_LENGTH)
    image_urls: list[str] = Field(
        default_factory=list,
        description=(
            "Reference images for image-to-image (publicly reachable URLs in v0; "
            "callers should upload local files via /v1/files first to get a URL)."
        ),
    )
    aspect_ratio: Literal[
        "auto",
        "1:1",
        "1:4",
        "1:8",
        "2:3",
        "3:2",
        "3:4",
        "4:1",
        "4:3",
        "4:5",
        "5:4",
        "8:1",
        "9:16",
        "16:9",
        "21:9",
    ] = DEFAULT_IMAGE_ASPECT_RATIO
    size: str = Field(
        default=DEFAULT_IMAGE_SIZE,
        description=(
            "Empty for provider default; otherwise common values like '2K'/'3K'/"
            "'4K' or pixel-level like '1024x1024' depending on provider support."
        ),
    )
    quality: Literal["none", "low", "medium", "high"] = DEFAULT_IMAGE_QUALITY
    background: Literal["auto", "transparent", "opaque"] = Field(
        default="auto",
        description=(
            "Output background policy. ``transparent`` requires a transparency-capable "
            "``output_format`` (png or webp) and model capability support."
        ),
    )
    output_format: Literal["auto", "png", "webp", "jpeg"] = Field(
        default="auto",
        description="Generated image file format; independent from response_format.",
    )
    mode: str = Field(
        default=DEFAULT_IMAGE_MODE,
        min_length=1,
        description=(
            "Provider/model specific image generation/edit mode. ``none`` "
            "(default) means 'no special mode': provider adapters must not "
            "parse, map, or forward the field. Providers whose model YAML "
            "declares ``constraints.mode_required=true`` (currently "
            "Volcengine Seedream) must reject ``mode=none`` and require "
            "callers to send one of the values exposed in "
            "``/v1/image/models`` ``constraints.mode_values``."
        ),
    )
    n: int = Field(default=DEFAULT_IMAGE_N, ge=IMAGE_N_MIN, le=IMAGE_N_MAX)
    response_format: Literal["url", "b64_json"] = DEFAULT_IMAGE_RESPONSE_FORMAT
    normalize_to_oss: bool = Field(
        default=DEFAULT_IMAGE_NORMALIZE_TO_OSS,
        description=(
            "Legacy per-request hint. When IMAGE_OSS_PERSIST_ENABLED is true, "
            "the server always normalizes image outputs into hub-hosted OSS URLs "
            "and returns record_id/thumbnail_url regardless of this value. "
            "When persistence is disabled, provider-normalized url/b64_json fields "
            "are returned unchanged."
        ),
    )
    extra: dict[str, Any] = Field(
        default_factory=dict,
        description=(
            "Provider-specific passthrough escape hatch; treat as non-stable "
            "API surface. Common fields are promoted to first-class on demand."
        ),
    )
    user: str | None = Field(
        default=None,
        description=(
            "OpenAI-compatible opaque end-user identifier echoed verbatim "
            "to upstream providers for **attribution only**. P1.5 caller "
            "identity (the audit ``user_uuid`` / ``company_uuid`` / "
            "``caller_service`` columns on ``multimedia_usage``) is "
            "sourced from the mandatory ``X-User-UUID`` / ``X-Company-UUID`` "
            "/ ``X-Caller-Service`` HTTP headers; this body field does "
            "**not** influence billing identity, the ledger, or rate "
            "limiting. Provide a stable per-end-user string so providers "
            "can attribute abuse signals back to the originating user."
        ),
    )

    @model_validator(mode="after")
    def _validate_transparent_output(self) -> "ImageGenerationRequest":
        if self.background == "transparent" and self.output_format not in {"png", "webp"}:
            raise ValueError("background=transparent requires output_format=png or webp")
        return self

    @field_validator("image_urls")
    @classmethod
    def _reject_blank_image_urls(cls, value: list[str]) -> list[str]:
        """Reject empty / whitespace-only entries up-front.

        Keeping the check at the schema layer protects every downstream
        provider adapter equally and prevents the ``image_urls=["   "]``
        bypass where ``/v1/image/edits`` would pass its non-empty list
        check but the request would still hit text-to-image flows once
        the builder strips the blank entry. See review finding
        "中风险：/v1/image/edits 可以用空白字符串绕过 reference image 校验".
        """
        cleaned: list[str] = []
        for index, item in enumerate(value):
            if not isinstance(item, str) or not item.strip():
                raise ValueError(f"image_urls[{index}] must be a non-empty string")
            cleaned.append(item.strip())
        return cleaned
