"""工具参数模型：从函数签名推断参数模型、按字段子集重建模型、识别要注入 config 的参数。

复刻 langchain_core 1.7 ``tools/base.py`` 的 ``create_schema_from_function`` / ``_create_subset_model_v2`` /
``_get_runnable_config_param``：推断仍交给 pydantic 的 ``validate_arguments``，生成的 JSON schema 与 LC 逐字一致
（黄金样本 ``tool_schemas.json`` / ``tool_invoke.json`` 锁定）。
"""

from __future__ import annotations

import functools
import inspect
import logging
import textwrap
import typing
import warnings
from collections.abc import Callable, Sequence
from typing import Any, get_args, get_origin, get_type_hints

from pydantic import BaseModel, ConfigDict, PydanticDeprecationWarning, create_model, validate_arguments
from pydantic.fields import FieldInfo

from .config import RunnableConfig
from .constants import DUPLICATE_KWARGS_FIELD, FILTERED_ARGS, SELF_PARAMS, VAR_ARGS_FIELD, VAR_KWARGS_FIELD

logger = logging.getLogger(__name__)
_JSON_SCHEMA_CACHE_ATTR = "_json_schema_cache"


class _SchemaConfig:
    extra: str = "forbid"
    arbitrary_types_allowed: bool = True


def resolve_type_hints(func: Callable[..., Any], *, include_extras: bool = False) -> dict[str, Any] | None:
    if isinstance(func, functools.partial):
        func = func.func
    try:
        return get_type_hints(func, include_extras=include_extras)
    except Exception:  # noqa: BLE001 — 注解解析不了就当没有注解
        logger.debug("Failed to resolve type hints for %r.", func, exc_info=True)
        return None


def runnable_config_param(func: Callable[..., Any]) -> str | None:
    """注解**恰好是** ``RunnableConfig`` 的参数名（运行时往这个参数注入 config）。"""
    for name, type_ in (resolve_type_hints(func) or {}).items():
        if type_ is RunnableConfig:
            return name
    return None


def filter_schema_args(func: Callable[..., Any]) -> list[str]:
    filter_args = list(FILTERED_ARGS)
    if config_param := runnable_config_param(func):
        filter_args.append(config_param)
    return filter_args


def _annotation_description(arg_type: Any) -> str | None:
    if get_origin(arg_type) is not typing.Annotated:
        return None
    for annotation in get_args(arg_type)[1:]:
        if isinstance(annotation, str):
            return annotation
        if isinstance(annotation, FieldInfo) and annotation.description:
            return annotation.description
    return None


def _infer_arg_descriptions(fn: Callable[..., Any]) -> tuple[str, dict[str, str]]:
    annotations = get_type_hints(fn, include_extras=True)
    descriptions = {arg: desc for arg, arg_type in annotations.items() if (desc := _annotation_description(arg_type))}
    return inspect.getdoc(fn) or "", descriptions


def patch_json_schema_cache(model_cls: type[BaseModel]) -> None:
    """无参 ``model_json_schema()`` 结果按类缓存（工具 schema 每轮都要转一次）。"""
    original = model_cls.model_json_schema

    def _cached(cls: type, *args: Any, **kwargs: Any) -> dict[str, Any]:
        if not args and not kwargs:
            cached = cls.__dict__.get(_JSON_SCHEMA_CACHE_ATTR)
            if cached is not None:
                return cached
        result = original(*args, **kwargs)
        if not args and not kwargs:
            setattr(cls, _JSON_SCHEMA_CACHE_ATTR, result)
        return result

    model_cls.model_json_schema = classmethod(_cached)  # type: ignore[method-assign, assignment]


def create_subset_model(
    name: str,
    model: type[BaseModel],
    field_names: list[str],
    *,
    descriptions: dict[str, str] | None = None,
    fn_description: str | None = None,
) -> type[BaseModel]:
    """取 ``model`` 的部分字段重建一个名叫 ``name`` 的模型；``__doc__`` 用工具描述（JSON schema 里会被去掉）。"""
    descriptions_ = descriptions or {}
    fields: dict[str, Any] = {}
    for field_name in field_names:
        field = model.model_fields[field_name]
        field_kwargs: dict[str, Any] = {"description": descriptions_.get(field_name, field.description)}
        if field.default_factory is not None:
            field_kwargs["default_factory"] = field.default_factory
        else:
            field_kwargs["default"] = field.default
        field_info = FieldInfo(**field_kwargs)
        if field.metadata:
            field_info.metadata = field.metadata
        fields[field_name] = (field.annotation, field_info)
    config = ConfigDict(arbitrary_types_allowed=True)
    subset = create_model(name, **fields, __config__=config)  # type: ignore[call-overload]
    subset.__annotations__ = {k: v for k, v in model.__annotations__.items() if k in field_names}
    subset.__doc__ = textwrap.dedent(fn_description or model.__doc__ or "")
    return subset


def create_schema_from_function(
    model_name: str, func: Callable[..., Any], *, filter_args: Sequence[str] | None = None
) -> type[BaseModel]:
    sig = inspect.signature(func)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", category=PydanticDeprecationWarning)
        validated = validate_arguments(func, config=_SchemaConfig)  # type: ignore[operator]
    in_class = bool(func.__qualname__ and "." in func.__qualname__)
    kinds = {param.kind for param in sig.parameters.values()}
    has_args = inspect.Parameter.VAR_POSITIONAL in kinds
    has_kwargs = inspect.Parameter.VAR_KEYWORD in kinds
    inferred_model: type[BaseModel] = validated.model
    if filter_args:
        filter_args_ = list(filter_args)
    else:
        existing = list(sig.parameters)
        if existing and existing[0] in SELF_PARAMS and in_class:
            filter_args_ = [existing[0], *FILTERED_ARGS]
        else:
            filter_args_ = list(FILTERED_ARGS)
    description, arg_descriptions = _infer_arg_descriptions(func)
    valid = [
        field
        for field in inferred_model.model_fields
        if not (field == VAR_ARGS_FIELD and not has_args)
        and not (field == VAR_KWARGS_FIELD and not has_kwargs)
        and field != DUPLICATE_KWARGS_FIELD
        and field not in filter_args_
    ]
    return create_subset_model(
        model_name, inferred_model, valid, descriptions=arg_descriptions, fn_description=description
    )
