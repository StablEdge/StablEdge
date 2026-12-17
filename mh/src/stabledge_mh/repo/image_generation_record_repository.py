"""Repository contract for image generation records.

The interface only; the in-memory implementation lives in
``app/repo/impl/in_memory_image_generation_record_repository.py`` and
the SqlAlchemy one plugs in without touching this protocol.

Method semantics are intentionally minimal:

* ``create`` is the only write path; the application service builds
  the record after a successful OSS upload and hands it to the repo.
* Read paths (``get_by_record_id``, ``find_by_trace_id``) are present
  so future routes (``GET /v1/image/records/{record_id}`` is one
  candidate, see plan §12) and operator scripts can already program
  against the protocol; the in-memory repo returns the in-process state.
"""

from __future__ import annotations

from typing import Protocol

from stabledge_mh.domain.models.image_generation_record import ImageGenerationRecord


class ImageGenerationRecordRepository(Protocol):
    """Protocol for persisting and reading image generation records."""

    async def create(self, record: ImageGenerationRecord) -> ImageGenerationRecord:
        """Persist one record and return the stored instance.

        Implementations may copy-and-augment the input (e.g. add a
        SQL-assigned identifier); the in-memory repo stores as-is and
        returns verbatim. Implementations MUST raise (any subclass of
        :class:`Exception`) when the write fails so the application
        service can surface ``IMAGE_OSS_PERSIST_FAILED``.
        """
        ...

    async def get_by_record_id(self, record_id: str) -> ImageGenerationRecord | None:
        """Look up one record by ``record_id``; return ``None`` when missing."""
        ...

    async def find_by_trace_id(self, trace_id: str) -> list[ImageGenerationRecord]:
        """Return every record sharing the supplied trace id, in insertion order."""
        ...
