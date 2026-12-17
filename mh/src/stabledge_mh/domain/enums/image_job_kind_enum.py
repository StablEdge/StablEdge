"""Discriminator enum for async image tasks (generation vs edit).

The async submission surface accepts two submission shapes:

* ``POST /v1/image/generations`` -> ``IMAGE_GENERATION``
* ``POST /v1/image/edits``       -> ``IMAGE_EDIT``

They share the same request body / billing identity contract but
route through different ``RouteCapabilityEnum`` values on the
worker side. Storing the kind on the job row keeps the worker
self-contained -- a worker restart can read the row and rebuild
the correct command without referencing the original HTTP route.

The enum class name keeps the internal ``ImageJob`` prefix because
the domain / repository / worker / DB layer are all still
job-centric. The projection layer flips the wire shape from
``job_id`` to the public ``task_id``.

The enum values intentionally mirror the
:class:`FeatureTypeEnum` literals so log fields, multimedia_usage
audit rows, and the API response stay consistent across the
code paths.
"""

from __future__ import annotations

from enum import Enum

from stabledge_mh.config.constants import (
    IMAGE_JOB_KIND_EDIT,
    IMAGE_JOB_KIND_GENERATION,
)
from stabledge_mh.domain.enums.route_capability_enum import RouteCapabilityEnum


class ImageJobKindEnum(str, Enum):
    """Closed set of submission kinds for an image job row."""

    IMAGE_GENERATION = IMAGE_JOB_KIND_GENERATION
    IMAGE_EDIT = IMAGE_JOB_KIND_EDIT


def kind_to_route_capability(kind: ImageJobKindEnum) -> RouteCapabilityEnum:
    """Map an async job kind onto the matching adapter dispatch enum.

    Workers reconstruct an
    :class:`app.application.commands.image_generation_create_command.ImageGenerationCreateCommand`
    from a stored job row; that command carries
    :class:`RouteCapabilityEnum` to tell adapters whether to run a
    generation or an edit. Centralising the mapping here keeps the
    two enums from drifting (e.g. adding a future
    ``IMAGE_INPAINT`` kind requires updating exactly one place).
    """
    if kind is ImageJobKindEnum.IMAGE_EDIT:
        return RouteCapabilityEnum.IMAGE_EDIT
    return RouteCapabilityEnum.IMAGE_GENERATION


__all__ = [
    "ImageJobKindEnum",
    "kind_to_route_capability",
]
