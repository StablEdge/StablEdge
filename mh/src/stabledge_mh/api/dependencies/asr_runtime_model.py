"""The :class:`AsrModelRuntime` aggregate, apart from its builders.

:mod:`app.api.dependencies.asr_runtime` builds it from the SQL graph and
re-exports it, so ``from app.api.dependencies.asr_runtime import
AsrModelRuntime`` keeps working and names the same class. Route modules that
only need the type import it from here and do not load the server builders.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from stabledge_mh.providers.asr.asr_provider_adapter_router import AsrProviderAdapterRouter
    from stabledge_mh.providers.asr.base_asr_adapter import AsrStatusAdapter
    from stabledge_mh.repo.multimedia_model_repository import MultimediaModelRepository
    from stabledge_mh.services.sql_asr_credential_selector import AsrCredentialSelector
    from stabledge_mh.services.sql_asr_model_registry_service import AsrModelRegistry


@dataclass(frozen=True, slots=True)
class AsrModelRuntime:
    """Process-wide ASR model components (task service + model admin routes)."""

    repository: MultimediaModelRepository
    registry: AsrModelRegistry
    credential_selector: AsrCredentialSelector
    adapter_router: AsrProviderAdapterRouter
    status_adapter: AsrStatusAdapter


__all__ = ["AsrModelRuntime"]
