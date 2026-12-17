"""
Repository protocol for ``multimedia_models``.

Role boundary
-------------

``multimedia_models`` is the **runtime credential pool** for image-domain
provider calls. It does NOT carry catalog metadata (display name,
description, pricing) — those live in ``model_catalog`` and
are addressed by the catalog repository. Keeping the split explicit
prevents the pool from being mistaken for a catalog, which would imply
``(domain, provider, provider_model_name)`` uniqueness and silently
collapse credential pool members.

One row = one schedulable runtime credential:

* ``base_url`` + ``api_key_ciphertext`` form the wire-level credential.
* ``priority`` / ``weight`` / ``max_concurrency`` / ``rpm_limit`` /
  ``status`` / ``circuit_state`` control scheduling.
* ``extra_config`` carries provider-specific knobs (Vertex
  ``credential_kind``, a relay gateway id, etc.).

Multiplicity rules:

* The same ``(domain, model_id, provider, provider_model_name)`` may
  legitimately have **many** active rows — these are pool members for
  failover or capacity scaling.
* The natural identity of a row is its ``uuid``. The admin write API
  treats "no uuid" as "append a new pool member" and "uuid provided"
  as "update that pool member". The runtime identity tuple is never
  used as an upsert key here.

The repository exposes three read shapes that the SQL image-domain
services need:

* ``list_active_for_model`` returns every active row for a model_id,
  ordered for scheduling. The SQL image registry uses it to project
  one :class:`ImageModelConfig`; the SQL key selector uses it to build
  one :class:`ProviderCredential` per distinct credential row.
* ``list_active_for_provider`` returns every active row for a provider,
  used by the SQL key selector when ``model_id`` is unknown (legacy
  call shape compatibility) and by the admin list endpoint.
* ``get_by_runtime_identity`` is a **legacy lookup helper** for callers
  that historically guessed "is there already a row for this identity
  tuple?". It MUST NOT be used to derive the natural key for upsert —
  the pool can contain multiple rows for the same identity, so any
  single lookup result is just one pool member. ``upsert`` always
  keys by ``uuid``.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Protocol


@dataclass(slots=True)
class MultimediaModelRecord:
    """
    Domain projection of one ``multimedia_models`` row.

    The shape is wider than the LLM-domain :class:`ModelConfigRecord`
    because the multimedia row also carries the credential / endpoint
    routing surface that the LLM domain keeps in
    ``provider_api_key``. Treat each record as one (model_id, endpoint
    kind, key) tuple.

    :ivar id: BIGSERIAL identifier; surfaces in audit traces.
    :ivar uuid: stable UUID; written to
        ``multimedia_usage.multimedia_models_uuid`` for joins.
    :ivar domain: ``image`` / ``video`` / ``audio``.
    :ivar model_id: hub-side public model slug (e.g. ``gpt-image-1``).
    :ivar provider: enum value (``azure_openai`` / ``vertex_ai`` / ...).
    :ivar provider_model_name: vendor-side model identifier.
    :ivar endpoint_kind: ``image_generation`` / ``image_edit`` / etc.;
        used by the key selector to map a row's ``base_url`` into the
        merged credential's ``endpoint_base_urls`` keyed by endpoint.
    :ivar extra_config: free-form JSON; the SQL key selector copies
        relevant keys (``credential_kind``, ``edit_token``, ...) into
        the resulting :class:`ProviderCredential.extra_config`.
    """

    id: int
    uuid: str
    domain: str
    model_id: str
    provider: str
    provider_model_name: str
    endpoint_kind: str
    base_url: str | None
    api_key_ciphertext: str | None
    auth_kind: str = "bearer"
    priority: int = 100
    weight: int = 1
    max_concurrency: int | None = None
    rpm_limit: int | None = None
    status: str = "active"
    circuit_state: str = "closed"
    extra_config: dict[str, Any] = field(default_factory=dict)


@dataclass(slots=True)
class MultimediaModelUpsertCommand:
    """
    Input payload for ``MultimediaModelRepository.upsert``.

    The natural key is ``uuid`` (a stable identifier set by the caller).
    Passing the same UUID a second time updates the existing row.
    """

    uuid: str
    domain: str
    model_id: str
    provider: str
    provider_model_name: str
    endpoint_kind: str
    base_url: str | None
    api_key_ciphertext: str | None
    auth_kind: str = "bearer"
    priority: int = 100
    weight: int = 1
    max_concurrency: int | None = None
    rpm_limit: int | None = None
    status: str = "active"
    extra_config: dict[str, Any] = field(default_factory=dict)


class MultimediaModelRepository(Protocol):
    """Protocol for the ``multimedia_models`` table."""

    async def list_active_for_model(
        self, *, model_id: str, domain: str = "image"
    ) -> list[MultimediaModelRecord]:
        """
        Return every active row for a (domain, model_id) tuple,
        ordered by ``priority`` ascending then ``weight`` descending so
        the highest-preference key surfaces first."""
        ...

    async def list_active_for_provider(
        self, *, provider: str, domain: str = "image"
    ) -> list[MultimediaModelRecord]:
        """Return every active row for a (domain, provider) tuple."""
        ...

    async def list_all(self, *, domain: str | None = None) -> list[MultimediaModelRecord]:
        """Return every row regardless of status; used by management pages."""
        ...

    async def get_by_runtime_identity(
        self,
        *,
        domain: str,
        model_id: str,
        provider: str,
        provider_model_name: str,
        endpoint_kind: str,
    ) -> MultimediaModelRecord | None:
        """
        Return the first pool row matching the runtime identity tuple.

        This is a legacy read helper — pool members are not unique on
        the identity tuple, so the returned row is just one of possibly
        many. Callers MUST NOT use it as a natural key for upsert; pool
        membership is tracked exclusively via ``uuid``.
        """
        ...

    async def get_by_uuid(self, uuid: str) -> MultimediaModelRecord | None:
        """
        Return the pool row whose ``uuid`` equals ``uuid``, else ``None``.

        ``uuid`` is the only natural key the pool exposes for writes,
        so the admin "update a pool member" path uses this lookup to
        decide whether to allow an ``upsert`` to proceed: a missing
        UUID must surface as a not-found error rather than silently
        materialising a new pool row under the supplied UUID.
        """
        ...

    async def upsert(self, command: MultimediaModelUpsertCommand) -> MultimediaModelRecord:
        """
        Insert or update a pool row keyed exclusively by ``uuid``.

        Pool semantics: a fresh UUID inserts a new pool member; an
        existing UUID updates that exact row. The runtime identity
        tuple is intentionally ignored when locating the target row
        because the pool may legitimately hold multiple rows under the
        same identity (failover / capacity members).
        """
        ...
