from dataclasses import dataclass, field
from typing import Any

from stabledge_mh.domain.enums.capability_type_enum import CapabilityTypeEnum
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.enums.route_capability_enum import RouteCapabilityEnum
from stabledge_mh.domain.models.image_size_route import ImageSizeRouteRule


@dataclass(slots=True)
class ImageModelConfig:
    """One row in the in-memory image-model catalog.

    The shape mirrors the future ``model_config`` PG row for the image
    capability so that the InMemory implementation can be swapped to a
    SqlAlchemy implementation without touching call sites.

    Three foundation fields are used by the
    YAML loader and downstream adapters:

    * ``default_params``: vendor-side generation parameters merged into
      adapter requests when callers omit them (e.g. ``{"size": "1024x1024",
      "n": 1, "response_format": "b64_json"}``).
    * ``size_constraints``: optional per-model dimension surface
      (``mode: enum`` for fixed enumerations, ``mode: free`` for
      WIDTHxHEIGHT under pixel-budget / alignment / aspect rules).
    * ``capabilities``: ``frozenset[RouteCapabilityEnum]`` declaring
      which routes a given model can serve (``image_generation`` /
      ``image_edit`` / ``image_vision``); empty default keeps existing
      callers compatible.

    These fields are populated from ``app/providers/<provider>/models/
    <model>.yaml`` by the YAML loader; inline catalog entries default
    to empty values for backwards compatibility.

    :ivar model_id: client-facing slug (e.g. ``doubao-seedream-5-0-lite-260128``).
    :ivar provider: upstream vendor.
    :ivar provider_model_name: vendor-side model identifier.
    :ivar capability_type: ``IMAGE`` for text-to-image / image-to-image,
        ``VISION`` for image understanding.
    :ivar timeout_seconds: per-call timeout for the provider HTTP request.
    :ivar uuid: optional registry UUID; ``None`` without PG
        backing. Surfaces in ``RelayContext`` only when populated.
    :ivar default_params: vendor-side generation parameter defaults.
    :ivar size_constraints: optional per-model dimension surface.
    :ivar constraints: optional capability-side constraints (``max_n`` /
        ``supports_mask`` / ``quality_levels`` / etc.). Populated from
        the YAML ``constraints`` block; surfaces verbatim through the
        ``/v1/image/models`` discovery endpoint so callers never need
        to read provider yaml directly.
    :ivar capabilities: route-level capabilities served by this model.
    :ivar notes: optional free-form multi-line ``notes`` block from the
        YAML file. Free text by design — it carries prompt contracts,
        mode semantics and group-output behaviour that the structured
        ``size_constraints`` / ``constraints`` blocks cannot express.
        The public capability detail endpoints surface it verbatim so
        internal agents can read it without opening the YAML file; the
        registry itself does not interpret the contents.
    :ivar size_routes: 0.4.5 configuration-only size routing rules, read
        solely from SQL ``extra_config.size_routes`` (never from YAML).
        Empty means "never route this model".
    """

    model_id: str
    provider: ProviderEnum
    provider_model_name: str
    capability_type: CapabilityTypeEnum
    timeout_seconds: int
    uuid: str | None = None
    default_params: dict[str, Any] = field(default_factory=dict)
    size_constraints: dict[str, Any] | None = None
    constraints: dict[str, Any] | None = None
    capabilities: frozenset[RouteCapabilityEnum] = field(default_factory=frozenset)
    notes: str | None = None
    size_routes: tuple[ImageSizeRouteRule, ...] = ()
