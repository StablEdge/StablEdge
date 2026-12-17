"""``/v1/config/*`` of the Me core, increment 1 (config token only, §3.4).

* ``GET  /v1/config/status``     active revision, last load result with lines, provider states,
  ``server.usage_retention_days``, ``features`` (what this core supports);
* ``POST /v1/config/reload``     re-read config.yaml now;
* ``GET  /v1/config/document``   whole config.yaml text plus its revision;
* ``PUT  /v1/config/document``   replace it (``{content, revision}``), 409 / 422;
* ``PUT  /v1/config/credentials``    ``{key_ref: secret}`` into memory;
* ``DELETE /v1/config/credentials``  ``{key_refs: [...]}``;
* ``GET / POST / DELETE /v1/config/credentials/{key_ref}/origins``  origins a
  key may be sent to (§4.6, ``data/trust.json``). ``key_ref`` is one path
  segment encoded by the host; ``:path`` also accepts it unencoded;
* ``GET  /v1/config/effective/models/{model_id}``  one model as the active
  snapshot makes it callable, with its per-call upstream request bound (§3.5).

The resource-style CRUD of contract v0.2 (providers / keys / models,
provider-types, pricing-schema, tests) lives in :mod:`app.lite.routes_resources`
on top of the same store.
"""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field

from stabledge_mh.lite.capability_table import capability_table, capability_table_status
from stabledge_mh.lite.config_loader import KEY_REF_RE
from stabledge_mh.lite.config_model import ConfigIssue
from stabledge_mh.lite.config_resources import not_found
from stabledge_mh.lite.config_store import (
    ConfigDocumentInvalidError,
    ConfigRevisionConflictError,
    ConfigSnapshot,
)
from stabledge_mh.lite.constants import (
    CONFIG_DOCUMENT_MAX_BYTES,
    CORE_FEATURES,
    LITE_CONFIG_PREFIX,
    LITE_VALIDATION_ERROR,
    MODEL_CONFIG_INVALID,
    MODEL_CONFIG_REVISION_CONFLICT,
    ORIGINS_PER_CALL_MAX,
)
from stabledge_mh.lite.effective_view import effective_model_view
from stabledge_mh.lite.errors import LiteHttpError
from stabledge_mh.lite.origins import OriginInvalidError, TrustLimitError, normalize_origin
from stabledge_mh.lite.provider_presets import preset_catalog, presets_status
from stabledge_mh.lite.registry import effective_base_url, effective_origin, provider_status
from stabledge_mh.lite.runtime import LiteRuntime, get_lite_runtime

router = APIRouter(prefix=LITE_CONFIG_PREFIX, tags=["lite-config"])

_SECRET_MAX = 4096
_CREDENTIALS_PER_CALL_MAX = 200


class ConfigDocumentWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")

    content: str = Field(max_length=CONFIG_DOCUMENT_MAX_BYTES)
    revision: str = Field(min_length=1, max_length=100)


class CredentialsDelete(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key_refs: list[str] = Field(max_length=_CREDENTIALS_PER_CALL_MAX)


class OriginsChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # Count checked in the route so the refusal is the contract's 422, not a 400.
    origins: list[str]


def _issues(items: tuple[ConfigIssue, ...] | list[ConfigIssue]) -> list[dict[str, Any]]:
    return [issue.to_dict() for issue in items]


def _status_body(runtime: LiteRuntime, snapshot: ConfigSnapshot) -> dict[str, Any]:
    providers = []
    for provider in snapshot.config.providers:
        state, last_error = provider_status(provider, runtime.broker, runtime.trust)
        providers.append(
            {
                "id": provider.id,
                "status": state,
                "last_error": last_error,
                "effective_base_url": effective_base_url(provider),
                "effective_origin": effective_origin(provider),
            }
        )
    referenced = snapshot.config.referenced_key_refs()
    return {
        "active_revision": snapshot.active_revision,
        "loaded_at": snapshot.loaded_at.isoformat().replace("+00:00", "Z"),
        "file": {
            "path": str(runtime.config_store.path),
            "revision": snapshot.file_revision,
            "valid": snapshot.file_valid,
            "errors": _issues(snapshot.errors),
            "warnings": _issues(snapshot.warnings),
        },
        "providers": providers,
        "credentials": {
            "referenced": len(referenced),
            "missing": sorted(ref for ref in referenced if not runtime.broker.has(ref)),
        },
        # Built-in provider presets (model page v0.2 §2): skipped entries are listed here.
        "presets": presets_status(preset_catalog()),
        # Local capability table (P-005 fields r1 §3): skipped rules / ignored file.
        "capability_table": capability_table_status(capability_table()),
        # Me P-030 heat map: days older than the retention are blank, not 0. The
        # active config's value, the one the purge loop uses.
        "server": {"usage_retention_days": snapshot.config.server.usage_retention_days},
        # A host treats a core without this list (or without an entry) as
        # not supporting that feature.
        "features": list(CORE_FEATURES),
    }


@router.get("/status")
async def config_status(runtime: LiteRuntime = Depends(get_lite_runtime)) -> dict[str, Any]:
    return _status_body(runtime, runtime.config_store.snapshot())


@router.get("/effective/models/{model_id:path}")
async def effective_model(
    model_id: str, runtime: LiteRuntime = Depends(get_lite_runtime)
) -> dict[str, Any]:
    """One model of the active snapshot, read in one go (§3.5). No secrets."""
    view = effective_model_view(
        runtime.config_store.snapshot(), model_id, runtime.text_adapter_router
    )
    if view is None:
        raise not_found("model", model_id)
    return view


@router.post("/reload")
async def config_reload(runtime: LiteRuntime = Depends(get_lite_runtime)) -> dict[str, Any]:
    snapshot = await asyncio.to_thread(runtime.config_store.reload)
    return _status_body(runtime, snapshot)


@router.get("/document")
async def config_document(runtime: LiteRuntime = Depends(get_lite_runtime)) -> dict[str, Any]:
    text, revision = await asyncio.to_thread(runtime.config_store.read_document)
    return {"content": text, "revision": revision}


@router.put("/document")
async def config_document_write(
    body: ConfigDocumentWrite,
    runtime: LiteRuntime = Depends(get_lite_runtime),
) -> dict[str, Any]:
    try:
        snapshot = await asyncio.to_thread(
            runtime.config_store.write_document, body.content, expected_revision=body.revision
        )
    except ConfigRevisionConflictError as exc:
        raise LiteHttpError(
            409,
            MODEL_CONFIG_REVISION_CONFLICT,
            "config.yaml was changed since it was read",
            {"current_revision": exc.current_revision},
        ) from exc
    except ConfigDocumentInvalidError as exc:
        raise LiteHttpError(
            422,
            MODEL_CONFIG_INVALID,
            "config document is invalid",
            {"errors": _issues(exc.result.errors), "warnings": _issues(exc.result.warnings)},
        ) from exc
    return _status_body(runtime, snapshot)


def _invalid(path: str, message: str, rule: str) -> LiteHttpError:
    return LiteHttpError(
        422,
        MODEL_CONFIG_INVALID,
        message,
        {"errors": [{"path": path, "message": message, "rule": rule}]},
    )


@router.put("/credentials")
async def credentials_put(
    request: Request,
    runtime: LiteRuntime = Depends(get_lite_runtime),
) -> dict[str, Any]:
    try:
        payload = await request.json()
    except ValueError as exc:
        raise _invalid("", "body must be a JSON object", "type") from exc
    if not isinstance(payload, dict) or not payload:
        raise _invalid("", "body must be a non-empty JSON object", "type")
    if len(payload) > _CREDENTIALS_PER_CALL_MAX:
        raise _invalid("", f"at most {_CREDENTIALS_PER_CALL_MAX} entries per call", "maxItems")
    secrets: dict[str, str] = {}
    for key_ref, secret in payload.items():
        pointer = "/" + str(key_ref).replace("~", "~0").replace("/", "~1")
        if not KEY_REF_RE.match(str(key_ref)):
            raise _invalid(pointer, "key_ref must look like 'keychain:<name>'", "pattern")
        if not isinstance(secret, str) or not secret or len(secret) > _SECRET_MAX:
            raise _invalid(pointer, f"secret must be 1-{_SECRET_MAX} characters", "type")
        secrets[str(key_ref)] = secret
    applied = runtime.broker.injected.put_many(secrets)
    runtime.broker.forget_cached(applied)
    return {"applied": applied}


@router.delete("/credentials")
async def credentials_delete(
    body: CredentialsDelete,
    runtime: LiteRuntime = Depends(get_lite_runtime),
) -> dict[str, Any]:
    removed = runtime.broker.injected.delete_many(body.key_refs)
    runtime.broker.forget_cached(body.key_refs)
    return {"removed": removed}


# ----- key -> origin trust (§4.6) -----


def _checked_key_ref(key_ref: str) -> str:
    if not KEY_REF_RE.match(key_ref):
        raise LiteHttpError(
            422,
            LITE_VALIDATION_ERROR,
            "key_ref must look like 'keychain:<name>'",
            {"errors": [{"path": "/key_ref", "message": "invalid key_ref", "rule": "pattern"}]},
        )
    return key_ref


def _normalized_origins(raw: list[str]) -> list[str]:
    if not 1 <= len(raw) <= ORIGINS_PER_CALL_MAX:
        message = f"give 1-{ORIGINS_PER_CALL_MAX} origins per call"
        raise LiteHttpError(
            422,
            LITE_VALIDATION_ERROR,
            message,
            {"errors": [{"path": "/origins", "message": message, "rule": "maxItems"}]},
        )
    result: list[str] = []
    for index, item in enumerate(raw):
        try:
            origin = normalize_origin(item)
        except OriginInvalidError as exc:
            raise LiteHttpError(
                422,
                LITE_VALIDATION_ERROR,
                f"origins[{index}]: {exc}",
                {"errors": [{"path": f"/origins/{index}", "message": str(exc), "rule": "format"}]},
            ) from exc
        if origin not in result:
            result.append(origin)
    return result


def _origins_body(key_ref: str, origins: list[str]) -> dict[str, Any]:
    return {"key_ref": key_ref, "origins": origins}


@router.get("/credentials/{key_ref:path}/origins")
async def credential_origins(
    key_ref: str, runtime: LiteRuntime = Depends(get_lite_runtime)
) -> dict[str, Any]:
    key_ref = _checked_key_ref(key_ref)
    origins = await asyncio.to_thread(runtime.trust.origins, key_ref)
    return _origins_body(key_ref, origins)


@router.post("/credentials/{key_ref:path}/origins")
async def credential_origins_add(
    key_ref: str,
    body: OriginsChange,
    runtime: LiteRuntime = Depends(get_lite_runtime),
) -> dict[str, Any]:
    key_ref = _checked_key_ref(key_ref)
    origins = _normalized_origins(body.origins)
    try:
        merged = await asyncio.to_thread(runtime.trust.add, key_ref, origins)
    except TrustLimitError as exc:
        raise LiteHttpError(
            422,
            LITE_VALIDATION_ERROR,
            str(exc),
            {"errors": [{"path": "/origins", "message": str(exc), "rule": "maxItems"}]},
        ) from exc
    return _origins_body(key_ref, merged)


@router.delete("/credentials/{key_ref:path}/origins")
async def credential_origins_remove(
    key_ref: str,
    body: OriginsChange,
    runtime: LiteRuntime = Depends(get_lite_runtime),
) -> dict[str, Any]:
    key_ref = _checked_key_ref(key_ref)
    origins = _normalized_origins(body.origins)
    remaining = await asyncio.to_thread(runtime.trust.remove, key_ref, origins)
    return _origins_body(key_ref, remaining)


__all__ = ["router"]
