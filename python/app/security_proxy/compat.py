from __future__ import annotations

from importlib import import_module

import httpx


def loopback_client() -> httpx.AsyncClient:
    """Resolve the facade factory at call time so package-level patches work."""
    facade = import_module("app.security_proxy")
    return facade._loopback_client()
