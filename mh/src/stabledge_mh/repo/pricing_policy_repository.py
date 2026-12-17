"""Repository boundary for the LLM pricing-policy aggregate."""

from __future__ import annotations

from typing import Iterable, Protocol

from stabledge_mh.domain.models.pricing_policy import PricingPolicy


class PricingPolicyRevisionConflictError(Exception):
    """The stored revision differs from the caller's expected revision."""


class PricingPolicyPersistenceConflictError(Exception):
    """The aggregate violates a database uniqueness or FK invariant."""


class PricingPolicyRepository(Protocol):
    async def get_by_model_id(self, model_id: str) -> PricingPolicy | None:
        """Read the model and all policy children in one transaction."""
        ...

    async def get_by_model_ids(self, model_ids: Iterable[str]) -> dict[str, PricingPolicy]:
        """Batch-read persisted policies without per-model queries."""
        ...

    async def replace(
        self,
        model_id: str,
        policy: PricingPolicy,
        *,
        expected_revision: int,
        actor: str | None,
    ) -> PricingPolicy | None:
        """Atomically create or replace the aggregate.

        Returns ``None`` when the model does not exist.
        """
        ...
