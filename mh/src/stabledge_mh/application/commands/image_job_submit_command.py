"""Application-layer command to submit a new asynchronous image job.

Sibling of
:class:`app.application.commands.image_generation_create_command.ImageGenerationCreateCommand`
but cleanly separated so the synchronous and asynchronous code
paths do not import each other's command shape: the sync command
is consumed end-to-end inside one request, while the submit command
is persisted into PG before any provider call happens.

The submit command captures everything the worker needs to rebuild
the sync command later -- request snapshot, identity triple, kind,
idempotency key -- without depending on the FastAPI request object.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from stabledge_mh.domain.enums.image_job_kind_enum import ImageJobKindEnum
from stabledge_mh.domain.models.caller_identity import BillingIdentity


@dataclass(slots=True, frozen=True)
class ImageJobSubmitCommand:
    """One submission for the async image surface.

    :ivar kind: :class:`ImageJobKindEnum` discriminator selecting
        generation vs edit.
    :ivar trace_id: distributed trace identifier from the submit
        request envelope.
    :ivar request_id: per-submission identifier from the submit
        request envelope.
    :ivar model_id: client-supplied model slug; resolved by the
        registry on submit so the API can reject ``MODEL_NOT_FOUND``
        upfront.
    :ivar request_snapshot: serialised submit request body produced
        by the Pydantic ``model_dump(mode="json")`` call. Kept as a
        plain ``dict[str, Any]`` so the worker can reconstruct an
        :class:`ImageGenerationCreateCommand` without re-importing
        the request schema.
    :ivar billing_identity: P1.5 caller identity triple.
    :ivar idempotency_key: optional client-supplied retry safety
        key. ``None`` disables idempotency for this submission.
    :ivar max_attempts: optional override for worker attempts.
        ``None`` means "use runtime default from settings".
    """

    kind: ImageJobKindEnum
    trace_id: str
    request_id: str
    model_id: str
    request_snapshot: dict[str, Any]
    billing_identity: BillingIdentity
    idempotency_key: str | None = None
    max_attempts: int | None = None
    extra: dict[str, Any] = field(default_factory=dict)


__all__ = ["ImageJobSubmitCommand"]
