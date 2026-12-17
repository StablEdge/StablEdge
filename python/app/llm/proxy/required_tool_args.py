"""工具调用「参数不完整」的统一判定（单一真源）。

流式 done 边界（``tool_call_guard``）、重试守卫对重试结果的复核（``llm_retry``）与工具执行层
（``app.agent.services.empty_args_guard``）都按这里的口径判断一次调用的参数是否完整：
参数为空 ``{}``，或缺了关键必需字段（如 terminal 的 ``action``），都算不完整，走同一条路。

必需字段从工具 schema 自动推导（``json_schema_required_args``），分两层：

- ``fields``：顶层 ``required``、判别字段（``discriminator.propertyName``），以及 ``oneOf`` / ``anyOf``
  每个分支都必填的字段。参数为空时按它判定——任何有必需字段的工具，``{}`` 都不完整。
- ``key``：判别字段（没声明 discriminator 的联合取各分支共同必填的字段）。给了参数也必须有；缺它说明调用整体没成形，同样算不完整。给了参数只是少写了
  普通字段的，是普通参数错误，由工具 schema 校验报出具体字段（``TOOL_ARGUMENTS_INVALID``），模型下一步就能改，
  不必重发整次请求。

全可选参数工具（如 browser_close）推不出任何字段，空参数就是合法形态。流式守卫按本次请求发出的
``tools`` 推导（``required_fields_by_tool``），执行层按工具的 ``tool_call_schema`` 推导。

``TOOL_REQUIRED_ARG_FIELDS`` 只是拿不到 schema 时的兜底（重试守卫复核结果、旧工具名回放），其中的字段
按 ``key`` 对待，与推导结果取并集；``test_required_tool_args`` 核对它都能从真实 schema 推出。

2026-11-13 Internal 现场：兜底模型 glm-5.3-flashx 连续 285 次发出 ``terminal({})``，
只有 text_file 登记过必需字段，terminal 的空参数没被流式守卫拦下，进了工具层也只回了一句
提示，没有止损。错误码见 ``docs/error-codes.md`` §9 ``TOOL_ARGUMENTS_EMPTY``。
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from types import MappingProxyType
from typing import Any, Final, TypeAlias

#: 判别联合工具的判别字段：所有 action 分支共有的唯一顶层必填项。
ACTION_FIELD: Final = "action"
#: 模型把整组参数包进 ``{"input": "<JSON>"}`` 时的包装键；工具节点会展开它（``wrapped_arguments``），
#: 这里判定时先看包装里面的对象，免得把可展开的调用误判为缺字段。
INPUT_WRAPPER_KEY: Final = "input"

_ACTION_ONLY: Final = (ACTION_FIELD,)

_SCHEMA_REQUIRED: Final = "required"
_SCHEMA_DISCRIMINATOR: Final = "discriminator"
_SCHEMA_PROPERTY_NAME: Final = "propertyName"
_SCHEMA_UNION_KEYS: Final = ("oneOf", "anyOf")
_SCHEMA_REF: Final = "$ref"
_LOCAL_REF_PREFIX: Final = "#/"
#: 解析 ``$ref`` 链的最大跳数（防自引用死循环）。
_MAX_REF_HOPS: Final = 8
#: OpenAI 函数工具的外层键与参数 schema 键；Anthropic 形状直接在顶层给 ``input_schema``。
_WIRE_FUNCTION_KEY: Final = "function"
_WIRE_NAME_KEY: Final = "name"
_WIRE_PARAMETER_KEYS: Final = ("parameters", "input_schema")

#: 兜底：工具名 → 顶层必需字段，拿不到 schema 时用（见模块说明）。
TOOL_REQUIRED_ARG_FIELDS: Final[Mapping[str, tuple[str, ...]]] = MappingProxyType(
    {
        # 判别联合工具（顶层 oneOf + discriminator=action）。
        "text_file": _ACTION_ONLY,
        "terminal": _ACTION_ONLY,
        "office": _ACTION_ONLY,
        "browser": _ACTION_ONLY,
        "memory": _ACTION_ONLY,
        "conversation": _ACTION_ONLY,
        "rule_proposal": _ACTION_ONLY,
        # 平铺参数工具。
        "analyze_image": ("path",),
        "analyze_images": ("paths",),
        "view_image": ("paths",),
        "pdf_read": ("path",),
        # 旧工具名：历史会话回放仍可能出现。
        "file_create": ("path", "content"),
        "file_modify": ("path", "old_text", "new_text"),
    }
)


def effective_args(args: object) -> Mapping[str, Any]:
    """判定时看到的参数：不是对象按空参数算；只有 ``input`` 一个键且里面是 JSON 对象时取里面那层。"""
    if not isinstance(args, Mapping):
        return {}
    if set(args) != {INPUT_WRAPPER_KEY}:
        return args
    inner = args[INPUT_WRAPPER_KEY]
    if isinstance(inner, str):
        try:
            inner = json.loads(inner)
        except ValueError:
            return args
    return inner if isinstance(inner, Mapping) and inner else args


def missing_fields(required: tuple[str, ...], args: object) -> tuple[str, ...]:
    """*args* 缺了 *required* 里的哪些字段；按 *required* 的顺序返回。"""
    present = effective_args(args)
    return tuple(field for field in required if field not in present)


def _merged(*groups: tuple[str, ...]) -> tuple[str, ...]:
    """按出现顺序合并去重。"""
    return tuple(dict.fromkeys(field for group in groups for field in group))


def resolve_local_ref(root: Mapping[str, Any], node: object) -> Mapping[str, Any]:
    """沿本地 ``$ref``（``#/$defs/X``）取到实际的分支 schema；解析不了的按空 schema 算。"""
    for _ in range(_MAX_REF_HOPS):
        if not isinstance(node, Mapping):
            return {}
        ref = node.get(_SCHEMA_REF)
        if not isinstance(ref, str) or not ref.startswith(_LOCAL_REF_PREFIX):
            return node
        target: object = root
        for part in ref[len(_LOCAL_REF_PREFIX) :].split("/"):
            target = target.get(part) if isinstance(target, Mapping) else None
        node = target
    return {}


def _branch_required(root: Mapping[str, Any], branch: object) -> set[str]:
    resolved = resolve_local_ref(root, branch)
    return {str(field) for field in resolved.get(_SCHEMA_REQUIRED) or []}


@dataclass(frozen=True, slots=True)
class RequiredArgs:
    """从一份参数 schema 推出的必需字段（两层含义见模块说明）。"""

    fields: tuple[str, ...] = ()
    key: tuple[str, ...] = ()


#: 工具名 → 从本次请求 ``tools`` 推出的必需字段。
SchemaRequirements: TypeAlias = Mapping[str, RequiredArgs]
NO_REQUIREMENT: Final = RequiredArgs()


def json_schema_required_args(schema: object) -> RequiredArgs:
    """一份参数 JSON schema 顶层一定要有的字段；推不出时两层都为空。"""
    if not isinstance(schema, Mapping):
        return NO_REQUIREMENT
    fields = [str(field) for field in schema.get(_SCHEMA_REQUIRED) or []]
    key: tuple[str, ...] = ()
    discriminator = schema.get(_SCHEMA_DISCRIMINATOR)
    if isinstance(discriminator, Mapping) and discriminator.get(_SCHEMA_PROPERTY_NAME):
        key = (str(discriminator[_SCHEMA_PROPERTY_NAME]),)
        fields.extend(key)
    union_common: list[str] = []
    for union_key in _SCHEMA_UNION_KEYS:
        branches = schema.get(union_key)
        if not isinstance(branches, list) or not branches:
            continue
        common = set.intersection(*(_branch_required(schema, branch) for branch in branches))
        first = resolve_local_ref(schema, branches[0]).get(_SCHEMA_REQUIRED) or []
        union_common.extend(str(field) for field in first if str(field) in common)
    fields.extend(union_common)
    # 没声明 discriminator 的联合：各分支共同必填的字段就是选分支用的那个，同样算关键字段。
    return RequiredArgs(fields=_merged(tuple(fields)), key=key or _merged(tuple(union_common)))


def json_schema_required_fields(schema: object) -> tuple[str, ...]:
    """``json_schema_required_args(schema).fields`` 的简写。"""
    return json_schema_required_args(schema).fields


def required_fields_by_tool(tools: object) -> dict[str, RequiredArgs]:
    """本次请求发出的 ``tools``（OpenAI 函数形状或 Anthropic ``input_schema`` 形状）→ 工具名 → 必需字段。

    推不出必需字段的工具不列入；形状不认识的条目跳过。
    """
    derived: dict[str, RequiredArgs] = {}
    for tool in tools if isinstance(tools, list) else []:
        if not isinstance(tool, Mapping):
            continue
        spec = tool.get(_WIRE_FUNCTION_KEY)
        spec = spec if isinstance(spec, Mapping) else tool
        name = spec.get(_WIRE_NAME_KEY)
        schema = next((spec[key] for key in _WIRE_PARAMETER_KEYS if key in spec), None)
        required = json_schema_required_args(schema)
        if isinstance(name, str) and name and required.fields:
            derived[name] = required
    return derived


def missing_against(args: object, registered: tuple[str, ...], derived: RequiredArgs) -> tuple[str, ...]:
    """按两层口径算缺了哪些字段：参数为空看 ``derived.fields``，给了参数只看 ``derived.key``；兜底登记始终计入。"""
    present = effective_args(args)
    required = _merged(registered, derived.key if present else derived.fields)
    return tuple(field for field in required if field not in present)


def missing_required_args(
    tool_name: str, args: object, schema_required: SchemaRequirements | None = None
) -> tuple[str, ...]:
    """这次调用缺了哪些必需字段；参数完整、或推不出必需字段时返回空元组。

    *schema_required* 是从本次请求的工具 schema 推出的必需字段（``required_fields_by_tool``），与兜底登记取
    并集。空参数 ``{}`` 对有必需字段的工具一定缺字段，所以「空」与「缺必需字段」在这里是同一个判定。
    """
    derived = (schema_required or {}).get(tool_name, NO_REQUIREMENT)
    return missing_against(args, TOOL_REQUIRED_ARG_FIELDS.get(tool_name, ()), derived)
