"""JSON schema 的 ``$ref`` 展开（复刻 langchain_core 1.7 ``utils/json_schema.dereference_refs``）。

工具 schema 发给模型前要把 pydantic 生成的 ``$defs`` 引用就地展开；循环引用只展开一层。
"""

from __future__ import annotations

from collections.abc import Sequence
from copy import deepcopy
from typing import Any

_REF_KEY = "$ref"
_REF_ROOT = "#"
_DEFAULT_SKIP_KEYS = ("$defs",)


def _retrieve_ref(path: str, schema: dict[str, Any]) -> Any:
    components = path.split("/")
    if components[0] != _REF_ROOT:
        msg = "ref paths are expected to be URI fragments, meaning they should start with #."
        raise ValueError(msg)
    out: Any = schema
    for component in components[1:]:
        if component in out:
            if isinstance(out, list):
                msg = f"Reference '{path}' not found."
                raise KeyError(msg)
            out = out[component]
        elif component.isdigit():
            index = int(component)
            if (isinstance(out, list) and 0 <= index < len(out)) or (isinstance(out, dict) and index in out):
                out = out[index]
            else:
                msg = f"Reference '{path}' not found."
                raise KeyError(msg)
        else:
            msg = f"Reference '{path}' not found."
            raise KeyError(msg)
    return deepcopy(out)


def _process_dict_properties(
    properties: dict[str, Any], full_schema: dict[str, Any], processed_refs: set[str], skip_keys: Sequence[str]
) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in properties.items():
        if key in skip_keys:
            result[key] = deepcopy(value)
        elif isinstance(value, dict | list):
            result[key] = _dereference(value, full_schema, processed_refs, skip_keys)
        else:
            result[key] = value
    return result


def _dereference(obj: Any, full_schema: dict[str, Any], processed_refs: set[str], skip_keys: Sequence[str]) -> Any:
    if isinstance(obj, dict) and _REF_KEY in obj:
        ref_path = obj[_REF_KEY]
        siblings = {key: value for key, value in obj.items() if key != _REF_KEY}
        if ref_path in processed_refs:
            return _process_dict_properties(siblings, full_schema, processed_refs, skip_keys)
        processed_refs.add(ref_path)
        resolved = _dereference(deepcopy(_retrieve_ref(ref_path, full_schema)), full_schema, processed_refs, skip_keys)
        processed_refs.remove(ref_path)
        if not siblings:
            return resolved
        merged: dict[str, Any] = {}
        if isinstance(resolved, dict):
            merged.update(resolved)
        merged.update(_process_dict_properties(siblings, full_schema, processed_refs, skip_keys))
        return merged
    if isinstance(obj, dict):
        return _process_dict_properties(obj, full_schema, processed_refs, skip_keys)
    if isinstance(obj, list):
        return [_dereference(item, full_schema, processed_refs, skip_keys) for item in obj]
    return obj


def dereference_refs(
    schema_obj: dict[str, Any], *, full_schema: dict[str, Any] | None = None, skip_keys: Sequence[str] | None = None
) -> dict[str, Any]:
    keys_to_skip = list(skip_keys) if skip_keys is not None else list(_DEFAULT_SKIP_KEYS)
    return _dereference(schema_obj, full_schema or schema_obj, set(), keys_to_skip)
