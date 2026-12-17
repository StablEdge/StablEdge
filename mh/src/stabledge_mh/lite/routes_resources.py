"""Resource-style ``/v1/config/*`` of the Me core (contract v0.2 §1～§5, core section §3.4).

* ``GET /provider-types[/{type}]``, ``GET /pricing-schema?modality=``: form schemas;
* ``/providers``, ``/providers/{id}/keys``, ``/models``: list / create / read /
  patch / delete on top of ``config.yaml`` (:meth:`ConfigStore.mutate`);
* ``POST …/test``: connection tests (:mod:`app.lite.config_test`).

Conventions (Me): ids are the file's ``id`` / ``key_ref`` / ``model_id``;
``revision`` is the file revision (``sha256:…``), sent in the PATCH body and
as ``?revision=`` on DELETE; ``?dry_run=true`` validates without writing.
Resource writes rewrite the file in canonical YAML: **comments are not
kept** (use ``PUT /v1/config/document`` or edit the file to keep them).
"""

from __future__ import annotations

import asyncio
import re
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from stabledge_mh.lite.config_loader import effective_provider_type
from stabledge_mh.lite.config_model import LiteConfig, LiteModelEntry, LiteProviderEntry
from stabledge_mh.lite.config_resources import (
    REASON_LAST_ENABLED_KEY,
    REASON_PROVIDER_HAS_MODELS,
    DocumentEdit,
    PointerMap,
    ResourceContext,
    conflict,
    enabled_models_of,
    find_key,
    find_model,
    find_provider,
    in_use,
    invalid,
    items_of,
    key_items,
    key_view,
    merge_mapping,
    model_view,
    models_of,
    not_found,
    provider_view,
    set_optional,
    translated_issues,
)
from stabledge_mh.lite.config_schemas import (
    UnknownModalityError,
    pricing_schema,
    provider_type_entry,
    provider_types,
    resolve_locale,
)
from stabledge_mh.lite.config_store import (
    ConfigDocumentInvalidError,
    ConfigMutation,
    ConfigRevisionConflictError,
)
from stabledge_mh.lite.config_test import (
    ConfigTester,
    TestInProgressError,
    TestTarget,
    model_target,
    provider_target,
)
from stabledge_mh.lite.constants import (
    CONFIG_TEST_RETRY_AFTER_SECONDS,
    HEADER_CONTENT_LANGUAGE,
    HEADER_RETRY_AFTER,
    IDEMPOTENCY_REQUEST_IN_PROGRESS,
    LITE_CONFIG_PREFIX,
    MODALITY_LLM,
    MODEL_CONFIG_INVALID,
    MODEL_CONFIG_REVISION_CONFLICT,
    MODELS_BULK_MAX,
)
from stabledge_mh.lite.errors import LiteHttpError
from stabledge_mh.lite.model_discovery import fill_new_entry
from stabledge_mh.lite.provider_presets import preset_catalog
from stabledge_mh.lite.registry import is_served_type
from stabledge_mh.lite.runtime import LiteRuntime, get_lite_runtime
from stabledge_mh.providers.llm.endpoint_paths import strip_endpoint_suffix

router = APIRouter(prefix=LITE_CONFIG_PREFIX, tags=["lite-config"])

_PAGE_SIZE_DEFAULT = 100
_PAGE_SIZE_MAX = 500
_ACTION_CREATE = "create"
_ACTION_UPDATE = "update"
_ACTION_DELETE = "delete"
_REVISION_MAX = 100


def get_config_tester(request: Request) -> ConfigTester:
    tester = getattr(request.app.state, "lite_tester", None)
    if not isinstance(tester, ConfigTester):  # pragma: no cover - wiring error
        raise RuntimeError("Me core config tester is not attached to the app")
    return tester


# ----- request bodies -----


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


class KeyCreate(_Body):
    key_ref: str = Field(min_length=1, max_length=220)
    priority: int | None = None
    enabled: bool | None = None


class KeyPatch(_Body):
    revision: str | None = Field(default=None, max_length=_REVISION_MAX)
    key_ref: str | None = None
    priority: int | None = None
    enabled: bool | None = None


class ProviderCreate(_Body):
    id: str = Field(min_length=1, max_length=64)
    type: str = Field(min_length=1, max_length=100)
    name: str | None = None
    enabled: bool | None = None
    preset: str | None = None
    connection: str | None = None
    config: dict[str, Any] | None = None
    initial_key: KeyCreate | None = None


class ProviderPatch(_Body):
    revision: str | None = Field(default=None, max_length=_REVISION_MAX)
    type: str | None = None
    name: str | None = None
    enabled: bool | None = None
    preset: str | None = None
    connection: str | None = None
    config: dict[str, Any] | None = None


class ModelCreate(_Body):
    model_id: str = Field(min_length=1, max_length=100)
    provider_id: str = Field(min_length=1, max_length=64)
    display_name: str | None = None
    description: str | None = None
    modality: str | None = None
    enabled: bool | None = None
    config: dict[str, Any] = Field(default_factory=dict)
    pricing: dict[str, Any] | None = None


class ModelPatch(_Body):
    revision: str | None = Field(default=None, max_length=_REVISION_MAX)
    model_id: str | None = None
    modality: str | None = None
    provider_id: str | None = None
    display_name: str | None = None
    description: str | None = None
    enabled: bool | None = None
    config: dict[str, Any] | None = None
    pricing: dict[str, Any] | None = None


class TestRequest(_Body):
    model_id: str | None = None
    key_ref: str | None = None


class BulkModelItem(_Body):
    """One model picked from a fetched list (model page v0.2 §3.4)."""

    provider_model_name: str = Field(min_length=1, max_length=200)
    id: str | None = Field(default=None, min_length=1, max_length=100)
    display_name: str | None = None
    context_window: int | None = None
    is_multimodal: bool | None = None
    has_thinking: bool | None = None
    # P-005 capability fields (same names as the model entry; checked by the loader).
    max_output_tokens: int | None = None
    input_modalities: list[str] | None = None
    supports_tools: bool | None = None
    supports_chat: bool | None = None
    supports_thinking_disabled: bool | None = None
    thinking_forced: bool | None = None
    default_thinking: bool | None = None
    thinking_efforts: list[dict[str, Any]] | None = None
    # Where each value came from (``models[].config.field_sources``; checked by the loader).
    field_sources: dict[str, Any] | None = None
    # The list's own price, ``models[].config.upstream_pricing`` (checked by the loader).
    upstream_pricing: dict[str, Any] | None = None


_BULK_CAPABILITY_KEYS: tuple[str, ...] = (
    "context_window",
    "max_output_tokens",
    "input_modalities",
    "is_multimodal",
    "supports_tools",
    "supports_chat",
    "has_thinking",
    "supports_thinking_disabled",
    "thinking_forced",
    "default_thinking",
    "thinking_efforts",
    "field_sources",
    "upstream_pricing",
)


class ModelsBulkCreate(_Body):
    expected_revision: str = Field(min_length=1, max_length=_REVISION_MAX)
    models: list[BulkModelItem] = Field(min_length=1, max_length=MODELS_BULK_MAX)


# ----- helpers -----


def _context(runtime: LiteRuntime, config: LiteConfig, revision: str) -> ResourceContext:
    return ResourceContext(
        config=config,
        revision=revision,
        broker=runtime.broker,
        trust=runtime.trust,
        results=runtime.test_results,
    )


def _current(runtime: LiteRuntime) -> ResourceContext:
    """Fresh view: pick up a hand edit made since the last poll before answering.

    ``revision`` is the file on disk (what writes are checked against), even
    when that file is invalid and an older config is still active.
    """
    snapshot = runtime.config_store.refresh()
    return _context(runtime, snapshot.config, snapshot.file_revision)


def _require_revision(value: str | None, pointer: str) -> str:
    if not value:
        raise invalid(
            pointer, "'revision' is required (read it from the resource first)", "required"
        )
    return value


async def _mutate(
    runtime: LiteRuntime,
    edit: DocumentEdit,
    pointers: PointerMap,
    *,
    revision: str | None,
    dry_run: bool,
) -> tuple[ConfigMutation, ResourceContext]:
    try:
        mutation = await asyncio.to_thread(
            runtime.config_store.mutate, edit, expected_revision=revision, dry_run=dry_run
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
            "the change does not validate",
            {
                "errors": translated_issues(exc.result.errors, pointers),
                "warnings": translated_issues(exc.result.warnings, pointers),
            },
        ) from exc
    config = mutation.result.config
    assert config is not None  # mutate only returns valid results
    return mutation, _context(runtime, config, mutation.revision)


def _page(items: list[dict[str, Any]], page: int, page_size: int) -> dict[str, Any]:
    start = (page - 1) * page_size
    return {
        "items": items[start : start + page_size],
        "total": len(items),
        "page": page,
        "page_size": page_size,
    }


def _dry_run_body(action: str, resource: dict[str, Any] | None) -> dict[str, Any]:
    return {"dry_run": True, "action": action, "resource": resource}


def _created(response: Response, location: str) -> None:
    response.status_code = 201
    response.headers["Location"] = location


def _check_key_fields(priority: int | None, pointer: str) -> None:
    if priority is not None and not 0 <= priority <= 1000:
        raise invalid(f"{pointer}/priority", "priority must be 0-1000", "maximum")


def _key_entry(body: KeyCreate) -> dict[str, Any]:
    entry: dict[str, Any] = {"key_ref": body.key_ref}
    if body.priority is not None:
        entry["priority"] = body.priority
    if body.enabled is not None:
        entry["enabled"] = body.enabled
    return entry


def _locale(request: Request) -> str:
    return resolve_locale(request.headers.get("accept-language"))


# ----- form schemas -----


@router.get("/provider-types")
async def list_provider_types(request: Request, response: Response) -> dict[str, Any]:
    locale = _locale(request)
    response.headers[HEADER_CONTENT_LANGUAGE] = locale
    items = provider_types(locale)
    return {"items": items, "total": len(items)}


@router.get("/provider-types/{provider_type}")
async def get_provider_type(
    provider_type: str, request: Request, response: Response
) -> dict[str, Any]:
    locale = _locale(request)
    item = provider_type_entry(provider_type, locale)
    if item is None:
        raise not_found("provider type", provider_type)
    response.headers[HEADER_CONTENT_LANGUAGE] = locale
    return item


@router.get("/pricing-schema")
async def get_pricing_schema(
    request: Request, response: Response, modality: str = Query(MODALITY_LLM)
) -> dict[str, Any]:
    locale = _locale(request)
    try:
        body = pricing_schema(modality, locale)
    except UnknownModalityError as exc:
        raise invalid("/query/modality", f"unknown modality '{modality}'", "enum") from exc
    response.headers[HEADER_CONTENT_LANGUAGE] = locale
    return body


# ----- providers -----


@router.get("/providers")
async def list_providers(
    runtime: LiteRuntime = Depends(get_lite_runtime),
    type: str | None = Query(None),  # noqa: A002 - contract parameter name
    enabled: bool | None = Query(None),
    q: str | None = Query(None, max_length=100),
    page: int = Query(1, ge=1),
    page_size: int = Query(_PAGE_SIZE_DEFAULT, ge=1, le=_PAGE_SIZE_MAX),
) -> dict[str, Any]:
    ctx = _current(runtime)
    needle = q.casefold() if q else None
    items = [
        provider_view(provider, ctx)
        for provider in ctx.config.providers
        if (type is None or provider.type == type)
        and (enabled is None or provider.enabled == enabled)
        and (needle is None or needle in provider.name.casefold() or needle in provider.id)
    ]
    return _page(items, page, page_size)


@router.get("/providers/{provider_id}")
async def get_provider(
    provider_id: str, runtime: LiteRuntime = Depends(get_lite_runtime)
) -> dict[str, Any]:
    ctx = _current(runtime)
    provider = ctx.config.provider(provider_id)
    if provider is None:
        raise not_found("provider", provider_id)
    return provider_view(provider, ctx)


@router.post("/providers", status_code=201)
async def create_provider(
    body: ProviderCreate,
    response: Response,
    dry_run: bool = Query(False),
    runtime: LiteRuntime = Depends(get_lite_runtime),
) -> dict[str, Any]:
    if not is_served_type(body.type):
        raise invalid("/type", f"unknown provider type '{body.type}' (see provider-types)", "enum")
    if body.initial_key is not None:
        _check_key_fields(body.initial_key.priority, "/initial_key")
    pointers = PointerMap(renames={})

    def edit(document: dict[str, Any]) -> None:
        providers = items_of(document, "providers", create=True)
        if any(isinstance(item, dict) and item.get("id") == body.id for item in providers):
            raise conflict("/id", f"provider id '{body.id}' already exists")
        entry: dict[str, Any] = {"id": body.id, "type": body.type}
        if body.name is not None:
            entry["name"] = body.name
        if body.enabled is not None:
            entry["enabled"] = body.enabled
        if body.preset is not None:
            entry["preset"] = body.preset
        if body.connection is not None:
            entry["connection"] = body.connection
        config = _preset_defaults(body)
        config.update(
            {name: value for name, value in (body.config or {}).items() if value is not None}
        )
        _strip_saved_base_url(config)
        if config:
            entry["config"] = config
        if body.initial_key is not None:
            entry["keys"] = [_key_entry(body.initial_key)]
        index = len(providers)
        providers.append(entry)
        pointers.add(f"/providers/{index}/keys/0", "/initial_key")
        pointers.add(f"/providers/{index}", "")

    mutation, ctx = await _mutate(runtime, edit, pointers, revision=None, dry_run=dry_run)
    provider = ctx.config.provider(body.id)
    resource = provider_view(provider, ctx) if provider is not None else None
    if mutation.dry_run:
        response.status_code = 200
        return _dry_run_body(_ACTION_CREATE, resource)
    _created(response, f"{LITE_CONFIG_PREFIX}/providers/{quote(body.id, safe='')}")
    return resource or {}


def _strip_saved_base_url(config: dict[str, Any]) -> None:
    """Save the service address when a full endpoint URL was pasted (doc §5.1).

    ``config.base_url`` ending with a known endpoint path (``…/api/v3/responses``)
    is saved without it, by the same URL-shape rule the call path joins with; the
    returned resource shows the saved value so the UI can tell the user.
    """
    value = config.get("base_url")
    if isinstance(value, str) and value.strip():
        config["base_url"] = strip_endpoint_suffix(value) or value


def _preset_defaults(body: ProviderCreate) -> dict[str, Any]:
    """``base_url`` / ``auth_style`` filled from the named preset connection.

    The UI sends only what the user changed; the connection's resolved values
    fill the rest (Me model page, 12-09). Nothing is filled when the preset or
    connection is unknown or its type differs from the provider's.
    """
    if body.preset is None:
        return {}
    preset = preset_catalog().preset(body.preset)
    if preset is None:
        return {}
    connection = preset.connection(body.connection)
    if connection is None or connection.type != body.type:
        return {}
    entered = (body.config or {}).get("base_url")
    return dict(
        connection.provider_config_defaults(
            has_key=body.initial_key is not None,
            key_optional=not preset.key_required,
            base_url=entered if isinstance(entered, str) else None,
        )
    )


@router.patch("/providers/{provider_id}")
async def patch_provider(
    provider_id: str,
    body: ProviderPatch,
    dry_run: bool = Query(False),
    runtime: LiteRuntime = Depends(get_lite_runtime),
) -> dict[str, Any]:
    revision = _require_revision(body.revision, "/revision")
    fields = body.model_fields_set
    pointers = PointerMap()

    def edit(document: dict[str, Any]) -> None:
        index, entry = find_provider(document, provider_id)
        pointers.add(f"/providers/{index}", "")
        # A retired type stays in the file as written; the type it is read as
        # (what the client was shown) is the same type, not a change.
        written = entry.get("type")
        if "type" in fields and body.type not in (written, effective_provider_type(written)):
            raise invalid("/type", "'type' cannot be changed; create a new provider", "readOnly")
        if "name" in fields:
            set_optional(entry, "name", body.name)
        if "enabled" in fields and body.enabled is not None:
            entry["enabled"] = body.enabled
        if "preset" in fields:
            set_optional(entry, "preset", body.preset)
        if "connection" in fields:
            set_optional(entry, "connection", body.connection)
        if "config" in fields and body.config is not None:
            config_patch = dict(body.config)
            _strip_saved_base_url(config_patch)
            merge_mapping(entry, "config", config_patch)

    mutation, ctx = await _mutate(runtime, edit, pointers, revision=revision, dry_run=dry_run)
    provider = ctx.config.provider(provider_id)
    resource = provider_view(provider, ctx) if provider is not None else None
    if mutation.dry_run:
        return _dry_run_body(_ACTION_UPDATE, resource)
    runtime.test_results.forget_provider(provider_id)
    return provider_view(provider, ctx) if provider is not None else {}


@router.delete("/providers/{provider_id}")
async def delete_provider(
    provider_id: str,
    response: Response,
    revision: str | None = Query(None, max_length=_REVISION_MAX),
    dry_run: bool = Query(False),
    runtime: LiteRuntime = Depends(get_lite_runtime),
) -> Any:
    expected = _require_revision(revision, "/query/revision")
    pointers = PointerMap()

    def edit(document: dict[str, Any]) -> None:
        index, _ = find_provider(document, provider_id)
        count = models_of(document, provider_id)
        if count:
            raise in_use(
                REASON_PROVIDER_HAS_MODELS,
                f"{count} model(s) still use provider '{provider_id}'; delete or move them first",
                count,
            )
        del document["providers"][index]

    mutation, _ = await _mutate(runtime, edit, pointers, revision=expected, dry_run=dry_run)
    if mutation.dry_run:
        response.status_code = 200
        return _dry_run_body(_ACTION_DELETE, None)
    runtime.test_results.forget_provider(provider_id)
    return Response(status_code=204)


# ----- keys -----


def _provider_or_404(ctx: ResourceContext, provider_id: str) -> LiteProviderEntry:
    provider = ctx.config.provider(provider_id)
    if provider is None:
        raise not_found("provider", provider_id)
    return provider


@router.get("/providers/{provider_id}/keys")
async def list_keys(
    provider_id: str, runtime: LiteRuntime = Depends(get_lite_runtime)
) -> dict[str, Any]:
    ctx = _current(runtime)
    provider = _provider_or_404(ctx, provider_id)
    ordered = sorted(enumerate(provider.keys), key=lambda pair: (pair[1].priority, pair[0]))
    items = [key_view(provider, key, ctx) for _, key in ordered]
    return {"items": items, "total": len(items), "page": 1, "page_size": len(items)}


@router.post("/providers/{provider_id}/keys", status_code=201)
async def create_key(
    provider_id: str,
    body: KeyCreate,
    response: Response,
    dry_run: bool = Query(False),
    runtime: LiteRuntime = Depends(get_lite_runtime),
) -> dict[str, Any]:
    _check_key_fields(body.priority, "")
    pointers = PointerMap()

    def edit(document: dict[str, Any]) -> None:
        index, entry = find_provider(document, provider_id)
        keys = key_items(entry, "/keys", create=True)
        if any(isinstance(item, dict) and item.get("key_ref") == body.key_ref for item in keys):
            raise conflict("/key_ref", f"key '{body.key_ref}' is already in this provider")
        pointers.add(f"/providers/{index}/keys/{len(keys)}", "")
        pointers.add(f"/providers/{index}/keys", "")
        keys.append(_key_entry(body))

    mutation, ctx = await _mutate(runtime, edit, pointers, revision=None, dry_run=dry_run)
    provider = _provider_or_404(ctx, provider_id)
    key = next((item for item in provider.keys if item.key_ref == body.key_ref), None)
    resource = key_view(provider, key, ctx) if key is not None else None
    if mutation.dry_run:
        response.status_code = 200
        return _dry_run_body(_ACTION_CREATE, resource)
    _created(
        response,
        f"{LITE_CONFIG_PREFIX}/providers/{quote(provider_id, safe='')}/keys/"
        f"{quote(body.key_ref, safe='')}",
    )
    return resource or {}


async def _key_test(
    provider_id: str,
    key_ref: str,
    body: TestRequest | None,
    request: Request,
    runtime: LiteRuntime,
    tester: ConfigTester,
) -> dict[str, Any]:
    ctx = _current(runtime)
    provider = _provider_or_404(ctx, provider_id)
    if not any(key.key_ref == key_ref for key in provider.keys):
        raise not_found("key", key_ref)
    model = _test_model(ctx, provider_id, body.model_id if body else None)
    target = provider_target(ctx.config, provider, model=model, key_ref=key_ref, key_test=True)
    return await _run_test(tester, target, request)


# Registered before the ``{key_ref:path}`` routes so ``…/test`` is not read as part of a key_ref.
@router.post("/providers/{provider_id}/keys/{key_ref:path}/test")
async def test_key(
    provider_id: str,
    key_ref: str,
    request: Request,
    body: TestRequest | None = None,
    runtime: LiteRuntime = Depends(get_lite_runtime),
    tester: ConfigTester = Depends(get_config_tester),
) -> dict[str, Any]:
    return await _key_test(provider_id, key_ref, body, request, runtime, tester)


@router.get("/providers/{provider_id}/keys/{key_ref:path}")
async def get_key(
    provider_id: str, key_ref: str, runtime: LiteRuntime = Depends(get_lite_runtime)
) -> dict[str, Any]:
    ctx = _current(runtime)
    provider = _provider_or_404(ctx, provider_id)
    key = next((item for item in provider.keys if item.key_ref == key_ref), None)
    if key is None:
        raise not_found("key", key_ref)
    return key_view(provider, key, ctx)


@router.patch("/providers/{provider_id}/keys/{key_ref:path}")
async def patch_key(
    provider_id: str,
    key_ref: str,
    body: KeyPatch,
    dry_run: bool = Query(False),
    runtime: LiteRuntime = Depends(get_lite_runtime),
) -> dict[str, Any]:
    revision = _require_revision(body.revision, "/revision")
    _check_key_fields(body.priority, "")
    fields = body.model_fields_set
    pointers = PointerMap()

    def edit(document: dict[str, Any]) -> None:
        index, entry = find_provider(document, provider_id)
        key_index, key = find_key(entry, key_ref, "/keys")
        pointers.add(f"/providers/{index}/keys/{key_index}", "")
        if "key_ref" in fields and body.key_ref != key_ref:
            raise invalid("/key_ref", "'key_ref' cannot be changed; add a new key", "readOnly")
        if "priority" in fields:
            set_optional(key, "priority", body.priority)
        if "enabled" in fields and body.enabled is not None:
            key["enabled"] = body.enabled

    mutation, ctx = await _mutate(runtime, edit, pointers, revision=revision, dry_run=dry_run)
    provider = _provider_or_404(ctx, provider_id)
    key_entry = next((item for item in provider.keys if item.key_ref == key_ref), None)
    if not mutation.dry_run:
        runtime.test_results.forget_key(provider_id, key_ref)
    resource = key_view(provider, key_entry, ctx) if key_entry is not None else None
    if mutation.dry_run:
        return _dry_run_body(_ACTION_UPDATE, resource)
    return resource or {}


@router.delete("/providers/{provider_id}/keys/{key_ref:path}")
async def delete_key(
    provider_id: str,
    key_ref: str,
    response: Response,
    revision: str | None = Query(None, max_length=_REVISION_MAX),
    dry_run: bool = Query(False),
    runtime: LiteRuntime = Depends(get_lite_runtime),
) -> Any:
    expected = _require_revision(revision, "/query/revision")
    pointers = PointerMap()

    def edit(document: dict[str, Any]) -> None:
        _, entry = find_provider(document, provider_id)
        keys = key_items(entry, "/keys")
        key_index, key = find_key(entry, key_ref, "/keys")
        if key.get("enabled", True) is not False:
            others = [
                item
                for pos, item in enumerate(keys)
                if pos != key_index
                and isinstance(item, dict)
                and item.get("enabled", True) is not False
            ]
            count = enabled_models_of(document, provider_id)
            if not others and count:
                raise in_use(
                    REASON_LAST_ENABLED_KEY,
                    f"this is the last enabled key and {count} enabled model(s) depend on it",
                    count,
                )
        del keys[key_index]
        if not keys:
            entry.pop("keys", None)

    mutation, _ = await _mutate(runtime, edit, pointers, revision=expected, dry_run=dry_run)
    if mutation.dry_run:
        response.status_code = 200
        return _dry_run_body(_ACTION_DELETE, None)
    runtime.test_results.forget_key(provider_id, key_ref)
    return Response(status_code=204)


# ----- models -----


@router.get("/models")
async def list_models(
    runtime: LiteRuntime = Depends(get_lite_runtime),
    provider: str | None = Query(None, max_length=64),
    modality: str | None = Query(None),
    enabled: bool | None = Query(None),
    q: str | None = Query(None, max_length=100),
    page: int = Query(1, ge=1),
    page_size: int = Query(_PAGE_SIZE_DEFAULT, ge=1, le=_PAGE_SIZE_MAX),
) -> dict[str, Any]:
    ctx = _current(runtime)
    needle = q.casefold() if q else None
    selected = [
        model
        for model in ctx.config.models
        if (provider is None or model.provider == provider)
        and (modality is None or model.modality == modality)
        and (enabled is None or model.enabled == enabled)
        and (
            needle is None
            or needle in model.model_id.casefold()
            or needle in (model.display_name or "").casefold()
        )
    ]
    items = [model_view(model, ctx) for model in sorted(selected, key=lambda m: m.model_id)]
    return _page(items, page, page_size)


@router.get("/models/{model_id}")
async def get_model(
    model_id: str, runtime: LiteRuntime = Depends(get_lite_runtime)
) -> dict[str, Any]:
    ctx = _current(runtime)
    model = ctx.config.model(model_id)
    if model is None:
        raise not_found("model", model_id)
    return model_view(model, ctx)


_MODEL_RENAMES = {"provider": "provider_id"}


@router.post("/models", status_code=201)
async def create_model(
    body: ModelCreate,
    response: Response,
    dry_run: bool = Query(False),
    runtime: LiteRuntime = Depends(get_lite_runtime),
) -> dict[str, Any]:
    pointers = PointerMap(renames=dict(_MODEL_RENAMES))
    provider = _current(runtime).config.provider(body.provider_id)

    def edit(document: dict[str, Any]) -> None:
        models = items_of(document, "models", create=True)
        if any(isinstance(item, dict) and item.get("model_id") == body.model_id for item in models):
            raise conflict("/model_id", f"model_id '{body.model_id}' already exists")
        try:
            find_provider(document, body.provider_id)
        except LiteHttpError as exc:
            raise invalid(
                "/provider_id", f"unknown provider '{body.provider_id}'", "reference"
            ) from exc
        entry: dict[str, Any] = {"model_id": body.model_id}
        if body.display_name is not None:
            entry["display_name"] = body.display_name
        if body.description is not None:
            entry["description"] = body.description
        if body.modality is not None:
            entry["modality"] = body.modality
        entry["provider"] = body.provider_id
        if body.enabled is not None:
            entry["enabled"] = body.enabled
        entry["config"] = {name: value for name, value in body.config.items() if value is not None}
        if provider is not None and (body.modality or MODALITY_LLM) == MODALITY_LLM:
            fill_new_entry(entry["config"], provider)
        if body.pricing is not None:
            entry["pricing"] = body.pricing
        pointers.add(f"/models/{len(models)}", "")
        models.append(entry)

    mutation, ctx = await _mutate(runtime, edit, pointers, revision=None, dry_run=dry_run)
    model = ctx.config.model(body.model_id)
    resource = model_view(model, ctx) if model is not None else None
    if mutation.dry_run:
        response.status_code = 200
        return _dry_run_body(_ACTION_CREATE, resource)
    _created(response, f"{LITE_CONFIG_PREFIX}/models/{quote(body.model_id, safe='')}")
    return resource or {}


@router.patch("/models/{model_id}")
async def patch_model(
    model_id: str,
    body: ModelPatch,
    dry_run: bool = Query(False),
    runtime: LiteRuntime = Depends(get_lite_runtime),
) -> dict[str, Any]:
    revision = _require_revision(body.revision, "/revision")
    fields = body.model_fields_set
    pointers = PointerMap(renames=dict(_MODEL_RENAMES))

    def edit(document: dict[str, Any]) -> None:
        index, entry = find_model(document, model_id)
        pointers.add(f"/models/{index}", "")
        if "model_id" in fields and body.model_id != model_id:
            raise invalid("/model_id", "'model_id' cannot be changed", "readOnly")
        if "modality" in fields and body.modality != entry.get("modality", MODALITY_LLM):
            raise invalid("/modality", "'modality' cannot be changed", "readOnly")
        if "provider_id" in fields and body.provider_id != entry.get("provider"):
            _move_model(document, entry, body.provider_id)
        if "display_name" in fields:
            set_optional(entry, "display_name", body.display_name)
        if "description" in fields:
            set_optional(entry, "description", body.description)
        if "enabled" in fields and body.enabled is not None:
            entry["enabled"] = body.enabled
        if "config" in fields and body.config is not None:
            merge_mapping(entry, "config", body.config)
        if "pricing" in fields:
            set_optional(entry, "pricing", body.pricing)

    mutation, ctx = await _mutate(runtime, edit, pointers, revision=revision, dry_run=dry_run)
    model = ctx.config.model(model_id)
    resource = model_view(model, ctx) if model is not None else None
    if mutation.dry_run:
        return _dry_run_body(_ACTION_UPDATE, resource)
    return resource or {}


_MODEL_ID_UNSAFE = re.compile(r"[^a-z0-9._-]+")
_MODEL_ID_MAX = 100
_MODEL_ID_FALLBACK = "model"


def model_id_from_name(name: str, taken: set[str]) -> str:
    """A free ``model_id`` for an upstream name: lower case, other characters to ``-``.

    ``qwen3:8b`` -> ``qwen3-8b``; a taken id gets ``-2``, ``-3`` ...
    """
    base = _MODEL_ID_UNSAFE.sub("-", name.lower()).strip("-.")[:_MODEL_ID_MAX]
    base = base or _MODEL_ID_FALLBACK
    candidate = base
    counter = 2
    while candidate in taken:
        suffix = f"-{counter}"
        candidate = base[: _MODEL_ID_MAX - len(suffix)] + suffix
        counter += 1
    return candidate


def _bulk_entry(item: BulkModelItem, model_id: str, provider_id: str) -> dict[str, Any]:
    config: dict[str, Any] = {"provider_model_name": item.provider_model_name}
    for key in _BULK_CAPABILITY_KEYS:
        value = getattr(item, key)
        if value is not None:
            config[key] = value
    entry: dict[str, Any] = {"model_id": model_id}
    if item.display_name is not None:
        entry["display_name"] = item.display_name
    entry["provider"] = provider_id
    entry["config"] = config
    return entry


@router.post("/providers/{provider_id}/models:bulk", status_code=201)
async def create_models_bulk(
    provider_id: str,
    body: ModelsBulkCreate,
    response: Response,
    dry_run: bool = Query(False),
    runtime: LiteRuntime = Depends(get_lite_runtime),
) -> dict[str, Any]:
    """Add several LLM models to one provider in one write (one revision step).

    All or nothing: any invalid item refuses the whole batch with 422, each
    issue pointing at ``/models/<i>/...`` of the request body.
    """
    pointers = PointerMap()
    created: list[dict[str, str]] = []
    provider = _current(runtime).config.provider(provider_id)

    def edit(document: dict[str, Any]) -> None:
        provider_index, _ = find_provider(document, provider_id)
        # e.g. "provider type ... is not an available LLM runtime": about the whole batch.
        pointers.add(f"/providers/{provider_index}/type", "")
        created.clear()
        models = items_of(document, "models", create=True)
        taken = {item.get("model_id") for item in models if isinstance(item, dict)}
        taken |= {item.id for item in body.models if item.id is not None}
        for position, item in enumerate(body.models):
            model_id = item.id or model_id_from_name(item.provider_model_name, taken)
            taken.add(model_id)
            file_index = len(models)
            # Most specific first: the first matching prefix wins.
            pointers.add(f"/models/{file_index}/config", f"/models/{position}")
            pointers.add(f"/models/{file_index}/model_id", f"/models/{position}/id")
            pointers.add(f"/models/{file_index}", f"/models/{position}")
            entry = _bulk_entry(item, model_id, provider_id)
            if provider is not None:
                fill_new_entry(entry["config"], provider)
            models.append(entry)
            created.append({"id": model_id, "provider_model_name": item.provider_model_name})

    mutation, _ = await _mutate(
        runtime, edit, pointers, revision=body.expected_revision, dry_run=dry_run
    )
    if mutation.dry_run:
        response.status_code = 200
        return {
            "dry_run": True,
            "action": _ACTION_CREATE,
            "revision": mutation.revision,
            "created": created,
        }
    return {"revision": mutation.revision, "created": created}


def _move_model(document: dict[str, Any], entry: dict[str, Any], provider_id: str | None) -> None:
    """``provider_id`` may only change to a provider of the same type (contract §4.2)."""
    if not provider_id:
        raise invalid("/provider_id", "'provider_id' cannot be empty", "required")
    try:
        _, target = find_provider(document, provider_id)
    except LiteHttpError as exc:
        raise invalid("/provider_id", f"unknown provider '{provider_id}'", "reference") from exc
    current_id = entry.get("provider")
    current_type = None
    for item in document.get("providers") or []:
        if isinstance(item, dict) and item.get("id") == current_id:
            current_type = item.get("type")
    target_type = effective_provider_type(target.get("type"))
    if current_type is not None and target_type != effective_provider_type(current_type):
        raise invalid(
            "/provider_id",
            f"provider '{provider_id}' has a different type; models only move within one type",
            "enum",
        )
    entry["provider"] = provider_id


@router.delete("/models/{model_id}")
async def delete_model(
    model_id: str,
    response: Response,
    revision: str | None = Query(None, max_length=_REVISION_MAX),
    dry_run: bool = Query(False),
    runtime: LiteRuntime = Depends(get_lite_runtime),
) -> Any:
    expected = _require_revision(revision, "/query/revision")
    pointers = PointerMap()

    def edit(document: dict[str, Any]) -> None:
        index, _ = find_model(document, model_id)
        del document["models"][index]

    mutation, _ = await _mutate(runtime, edit, pointers, revision=expected, dry_run=dry_run)
    if mutation.dry_run:
        response.status_code = 200
        return _dry_run_body(_ACTION_DELETE, None)
    return Response(status_code=204)


# ----- tests -----


def _test_model(
    ctx: ResourceContext, provider_id: str, model_id: str | None
) -> LiteModelEntry | None:
    if model_id is None:
        return None
    model = ctx.config.model(model_id)
    if model is None:
        raise invalid("/model_id", f"unknown model '{model_id}'", "reference")
    if model.provider != provider_id:
        raise invalid("/model_id", f"model '{model_id}' belongs to another provider", "reference")
    if model.modality != MODALITY_LLM:
        raise invalid("/model_id", "only LLM models can be tested for now", "enum")
    return model


async def _run_test(tester: ConfigTester, target: TestTarget, request: Request) -> dict[str, Any]:
    try:
        report = await tester.run(
            target,
            locale=_locale(request),
            trace_id=getattr(request.state, "trace_id", None),
            request_id=getattr(request.state, "request_id", None),
        )
    except TestInProgressError as exc:
        raise LiteHttpError(
            409,
            IDEMPOTENCY_REQUEST_IN_PROGRESS,
            "a test of this resource is already running",
            headers={HEADER_RETRY_AFTER: str(CONFIG_TEST_RETRY_AFTER_SECONDS)},
        ) from exc
    return report.to_dict()


@router.post("/providers/{provider_id}/test")
async def test_provider(
    provider_id: str,
    request: Request,
    body: TestRequest | None = None,
    runtime: LiteRuntime = Depends(get_lite_runtime),
    tester: ConfigTester = Depends(get_config_tester),
) -> dict[str, Any]:
    ctx = _current(runtime)
    provider = _provider_or_404(ctx, provider_id)
    key_ref = body.key_ref if body is not None else None
    if key_ref is not None and not any(key.key_ref == key_ref for key in provider.keys):
        raise invalid("/key_ref", f"key '{key_ref}' is not in this provider", "reference")
    model = _test_model(ctx, provider_id, body.model_id if body else None)
    # ``key_ref`` pins that key (written back to the provider and the key).
    target = provider_target(ctx.config, provider, model=model, key_ref=key_ref, key_test=False)
    return await _run_test(tester, target, request)


@router.post("/models/{model_id}/test")
async def test_model(
    model_id: str,
    request: Request,
    runtime: LiteRuntime = Depends(get_lite_runtime),
    tester: ConfigTester = Depends(get_config_tester),
) -> dict[str, Any]:
    ctx = _current(runtime)
    model = ctx.config.model(model_id)
    if model is None:
        raise not_found("model", model_id)
    target = model_target(ctx.config, model)
    if target is None:
        raise not_found("provider", model.provider)
    return await _run_test(tester, target, request)


__all__ = ["get_config_tester", "router"]
