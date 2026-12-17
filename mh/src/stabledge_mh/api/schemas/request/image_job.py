"""Async image-task request schemas.

The async submission surface reuses the same body shape as the
former synchronous :class:`app.api.schemas.request.image.ImageGenerationRequest`
so callers do not need a separate adapter when migrating from the
old sync handlers. The only difference at the schema layer is that
``image_urls`` is mandatory for ``POST /v1/image/edits`` and
optional for ``POST /v1/image/generations`` -- the routes enforce
that distinction so the shared schema stays minimal.

The legacy class names ``ImageJob*Request`` are kept (rather than
renamed to ``ImageTask*Request``) because the internal domain still
uses the ``ImageJob*`` / ``image_generation_job`` naming; renaming
only the schema layer would create cross-layer naming drift. The
public URL semantics are documented inline.

We do NOT model the optional ``Idempotency-Key`` header here:
header parsing lives in the route function so the model body
cannot leak a header field into the request payload.
"""

from __future__ import annotations

from stabledge_mh.api.schemas.request.image import ImageGenerationRequest


class ImageJobGenerationsRequest(ImageGenerationRequest):
    """Body for ``POST /v1/image/generations`` (async submission).

    Returns ``202 Accepted`` + ``task_id``; callers poll via
    ``GET /v1/image/tasks/{task_id}``.
    """


class ImageJobEditsRequest(ImageGenerationRequest):
    """Body for ``POST /v1/image/edits`` (async submission).

    Returns ``202 Accepted`` + ``task_id``; callers poll via
    ``GET /v1/image/tasks/{task_id}``.
    """


__all__ = [
    "ImageJobEditsRequest",
    "ImageJobGenerationsRequest",
]
