"""Process-wide objects of one Me core, reachable from routes as ``app.state.lite``."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from fastapi import Request

from stabledge_mh.lite.config_store import ConfigStore
from stabledge_mh.lite.core_db import CoreDatabase
from stabledge_mh.lite.credentials import CredentialBroker
from stabledge_mh.lite.file_store import LocalObjectStorage, SqliteUploadedFileRepository
from stabledge_mh.lite.origins import TrustStore
from stabledge_mh.lite.paths import LiteDataDir
from stabledge_mh.lite.test_results import TestResults
from stabledge_mh.lite.tokens import LiteTokens
from stabledge_mh.lite.usage_store import UsageStore

if TYPE_CHECKING:
    from stabledge_mh.application.services.messages_application_service import MessagesAdapterRouter


@dataclass(eq=False)
class LiteRuntime:
    data_dir: LiteDataDir
    version: str
    tokens: LiteTokens
    config_store: ConfigStore
    broker: CredentialBroker
    db: CoreDatabase
    usage_store: UsageStore
    file_storage: LocalObjectStorage
    file_repository: SqliteUploadedFileRepository
    trust: TrustStore
    request_shutdown: Callable[[], None]
    test_results: TestResults = field(default_factory=TestResults)
    # The text services' adapter router, set by ``create_lite_app``: the model
    # view and the component's attempt cap resolve a model's adapter with it.
    text_adapter_router: MessagesAdapterRouter | None = None


def get_lite_runtime(request: Request) -> LiteRuntime:
    runtime = getattr(request.app.state, "lite", None)
    if not isinstance(runtime, LiteRuntime):  # pragma: no cover - wiring error
        raise RuntimeError("Me core runtime is not attached to the app")
    return runtime


__all__ = ["LiteRuntime", "get_lite_runtime"]
