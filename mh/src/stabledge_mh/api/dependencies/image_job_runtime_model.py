"""The :class:`ImageJobRuntime` aggregate, apart from its builders.

:mod:`app.api.dependencies.image_job_runtime` builds it from the SQL / Redis
graph and re-exports it, so ``from app.api.dependencies.image_job_runtime
import ImageJobRuntime`` keeps working and names the same class. Code that only
needs the type (the workers, an embedding host that wires its own
collaborators) imports it from here and does not load the server builders.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from stabledge_mh.application.services.image_generation_service import (
        ImageGenerationApplicationService,
    )
    from stabledge_mh.config.settings import Settings
    from stabledge_mh.infra.job_queue import (
        ImageJobCancelStore,
        ImageJobIdempotencyStore,
        ImageJobLock,
        ImageJobQueue,
        ImageJobStatusStore,
    )
    from stabledge_mh.repo.image_generation_job_repository import ImageGenerationJobRepository
    from stabledge_mh.services.image_model_registry_service import ImageModelRegistryService


@dataclass(frozen=True)
class ImageJobRuntime:
    """
    Aggregate of every collaborator used by the async job surface.

    The aggregate is the worker's composition entry point: a worker
    process constructs one instance during startup and reuses it
    for the whole lifecycle. The API path consumes the same
    primitives but goes through dedicated FastAPI ``Depends``
    factories so request-time overrides keep working.
    """

    settings: Settings
    job_repository: ImageGenerationJobRepository
    job_queue: ImageJobQueue
    status_store: ImageJobStatusStore
    cancel_store: ImageJobCancelStore
    idempotency_store: ImageJobIdempotencyStore
    job_lock: ImageJobLock
    model_registry: ImageModelRegistryService
    image_generation_service: ImageGenerationApplicationService


__all__ = ["ImageJobRuntime"]
