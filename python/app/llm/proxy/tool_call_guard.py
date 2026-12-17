"""流式 done 边界的 tool_call 完整性校验，以及截断失败的结构化签名。

`done` 抵达但流式累加的 tool_call args 停在半截 JSON（Claude max_tokens 截断 /
model-hub·DAB 把上游提前收尾洗成正常 done）。半截 args 若放行，会被
`parse_arguments` 静默归一成 `{}`、LangChain 聚合进 `invalid_tool_calls`，
图判定"无工具可执行"直接走 END——任务静默终结（dev 实测表现为空 file_create
卡片后对话停止）。故 done 时校验并抛 `IncompleteToolCallError`，文案带
`incomplete_tool_call` 标记（登记在 `app.agent.constants.RETRYABLE_ERROR_MARKERS`），
让 `ainvoke_with_retry` 原样重发。

2026-10-26 Internal 实测：同一子代理在同一位置（args 恰好 171 字符）连续截断 27 次，
重试与纠偏全部无效、空转近 9 分钟。截断位置可复现时原样重发没有意义，所以异常带上
`(tool_name, args_len)` 签名供重试层识别；done 帧的结束原因与输出 token 数一并记日志，
便于判断是模型自己收尾还是上游截断。

同日另一现场：空字符串参数在上游丢失（``"new_text": }``），按截断重发与分块纠偏都无效。
缺值已在流式累加时补齐（`tool_args_repair`），这里只记一条修复日志；结构完整（括号
配平、以 ``}`` 收尾）却仍解析失败的不是截断，不再抛错，而是归为「参数不合法」交给
调用方作为该工具的错误结果回给模型（见 ``INVALID_TOOL_ARGS_KWARG``）。

2026-11-13 另一现场：兜底模型连续发出 ``terminal({})``，只因 terminal 没登记必需字段就一路放行。
「空参数 / 缺必需字段」改按 ``required_tool_args`` 统一判定（必需字段从本次请求的工具 schema 推导），流式 done 边界与重试守卫对重试结果的
复核（``raise_if_result_tool_calls_incomplete``）共用同一口径；异常带 ``missing_fields``，重试层据此
识别「模型在反复吐空参数」，不再把换了个工具名的空参数当成「恢复」。
"""

from __future__ import annotations

import json
import logging
from collections.abc import Mapping
from typing import Any

from .required_tool_args import TOOL_REQUIRED_ARG_FIELDS, SchemaRequirements, missing_required_args
from .tool_args_repair import is_structurally_complete
from .tool_call import STREAM_SCANNER_KEY

logger = logging.getLogger(__name__)

# 挂在收尾 chunk 的 ``additional_kwargs`` 上：结构完整但参数不合法的调用清单。
# 只在 sidecar 内部流转，序列化出站历史时不会带上。
INVALID_TOOL_ARGS_KWARG = "invalid_tool_args"
# 同样挂在收尾 chunk 上：缺失的值被补成 ``""`` 的调用 ``[{id, fields}]``，工具节点据此告诉模型哪些字段被补了。
REPAIRED_TOOL_ARGS_KWARG = "repaired_tool_args"
# 错误结果里附带的参数结尾片段长度：够模型看出哪里写坏了，又不把正文整段带回去。
INVALID_ARGS_TAIL_CHARS = 80

TOOL_CALL_INCOMPLETE_ERROR_MSG = (
    "incomplete_tool_call: tool '{name}' streamed {args_len} chars of "
    "truncated non-JSON arguments before the stream terminated"
)
TOOL_CALL_MISSING_FIELDS_ERROR_MSG = (
    "incomplete_tool_call: tool '{name}' terminated with missing required "
    "fields {missing} (streamed args {args_len} chars)"
)

# 关键工具的必需字段：这些工具 args 为空 / 缺必需字段时一定不完整（截断或模型吐空参数）。
# 真源在 ``required_tool_args``，这里保留旧名供既有调用方与测试引用。
CRITICAL_TOOL_REQUIRED_FIELDS = TOOL_REQUIRED_ARG_FIELDS

# done 帧里可能携带结束原因的字段（DAB 各版本命名不一）。
_DONE_STOP_REASON_FIELDS = ("stop_reason", "finish_reason")
_DONE_USAGE_FIELD = "usage"
_USAGE_OUTPUT_TOKENS_FIELD = "output_tokens"


class IncompleteToolCallError(RuntimeError):
    """流在 tool_call args 不完整时收尾。``signature`` 用于识别"每次都断在同一处"。"""

    def __init__(self, message: str, *, tool_name: str, args_len: int, missing_fields: tuple[str, ...] = ()) -> None:
        super().__init__(message)
        self.tool_name = tool_name
        self.args_len = args_len
        #: 缺的必需字段；非空表示「参数为空或缺字段」，空元组表示 JSON 停在半截。
        self.missing_fields = missing_fields

    @property
    def signature(self) -> tuple[str, int]:
        return (self.tool_name, self.args_len)


def _find_incomplete(exc: BaseException) -> IncompleteToolCallError | None:
    current: BaseException | None = exc
    seen: set[int] = set()
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, IncompleteToolCallError):
            return current
        current = current.__cause__ or current.__context__
    return None


def truncation_signature(exc: BaseException) -> tuple[str, int] | None:
    """沿异常链找 `IncompleteToolCallError`，返回其签名；不是这类失败返回 None。"""
    found = _find_incomplete(exc)
    return found.signature if found is not None else None


def is_missing_args_failure(exc: BaseException) -> bool:
    """异常链上是「参数为空或缺必需字段」的不完整调用（而不是 JSON 停在半截）。"""
    found = _find_incomplete(exc)
    return found is not None and bool(found.missing_fields)


def raise_if_result_tool_calls_incomplete(result: object, schema_required: SchemaRequirements | None = None) -> None:
    """复核一次 LLM 调用的结果：``tool_calls`` 里有参数为空或缺必需字段的调用就抛 `IncompleteToolCallError`。

    与流式 done 边界同一口径（``missing_required_args``）。非流式路径与任何漏过 done 校验的结果都在这里
    兜住；重试守卫据此判断重试后是否真的恢复，而不是只看有没有抛异常。没有 ``tool_calls`` 的结果不检查。
    done 边界已判为 JSON 写坏（``INVALID_TOOL_ARGS_KWARG``）的调用不在此列：它们由工具节点带解析错误回给模型。
    """
    extra = getattr(result, "additional_kwargs", None)
    invalid = extra.get(INVALID_TOOL_ARGS_KWARG) if isinstance(extra, Mapping) else None
    invalid_ids = {str(entry.get("id") or "") for entry in invalid or [] if isinstance(entry, Mapping)}
    for call in getattr(result, "tool_calls", None) or []:
        if not isinstance(call, Mapping) or (invalid_ids and str(call.get("id") or "") in invalid_ids):
            continue
        name = str(call.get("name") or "")
        args = call.get("args")
        missing = missing_required_args(name, args, schema_required)
        if not missing:
            continue
        args_len = len(json.dumps(args if args is not None else {}, ensure_ascii=False, default=str))
        _log_incomplete(name, args_len, list(missing), None)
        raise IncompleteToolCallError(
            TOOL_CALL_MISSING_FIELDS_ERROR_MSG.format(name=name, missing=list(missing), args_len=args_len),
            tool_name=name,
            args_len=args_len,
            missing_fields=missing,
        )


def _done_diagnostics(event: dict[str, Any] | None) -> tuple[Any, Any, list[str]]:
    """从 done 帧取结束原因、输出 token 数与顶层字段名（只取元数据，不取正文）。"""
    if not isinstance(event, dict):
        return None, None, []
    stop_reason = next((event[f] for f in _DONE_STOP_REASON_FIELDS if event.get(f)), None)
    usage = event.get(_DONE_USAGE_FIELD)
    output_tokens = usage.get(_USAGE_OUTPUT_TOKENS_FIELD) if isinstance(usage, dict) else None
    return stop_reason, output_tokens, sorted(str(key) for key in event)


def raise_if_tool_calls_incomplete(
    tool_call_acc: dict[int, dict],
    event: dict[str, Any] | None = None,
    schema_required: SchemaRequirements | None = None,
) -> list[dict[str, Any]]:
    """校验 done 时各 tool_call 槽位的 args 是否完整，残缺则抛 `IncompleteToolCallError`。

    两类残缺形态：
    1. args 非空、不是合法 JSON，且结构不完整——流式拼接停在半截；
    2. 缺必需字段——包括 args 整体为空。必需字段取 *schema_required*（本次请求 ``tools`` 推出的）与
       兜底登记 ``TOOL_REQUIRED_ARG_FIELDS`` 的并集。

    结构完整却解析失败的不是截断，原样重发只会得到同样的结果：不抛错，放进返回值，
    由调用方挂到 ``INVALID_TOOL_ARGS_KWARG`` 下，工具节点据此把真实解析错误作为工具结果回给模型。

    :param event: 触发收尾的 done 帧，只用于诊断日志；软终止路径没有时传 None。
    :param schema_required: 工具名 → 必需字段（``required_fields_by_tool``）；None 时只用兜底登记。
    :return: 参数不合法的调用 ``[{index, id, name, error, tail}]``；都合法时为空列表。

    历史容错语义不动：`parse_arguments()` 在非流式 / 旧历史消息路径仍把非法 JSON
    归一成 `{}`；完整性强校验只在流式 done 边界做一次。
    """
    invalid: list[dict[str, Any]] = []
    for idx in sorted(tool_call_acc.keys()):
        tc = tool_call_acc[idx]
        name = tc.get("name") or ""
        args = tc.get("args") or ""
        display_name = name or f"index_{idx}"
        _log_repaired(display_name, args, tc.get(STREAM_SCANNER_KEY))
        parsed: dict[str, Any] | None = None
        if args:
            try:
                parsed = json.loads(args)
            except json.JSONDecodeError as exc:
                if is_structurally_complete(args):
                    _log_invalid(display_name, len(args), exc)
                    invalid.append(
                        {
                            "index": idx,
                            "id": tc.get("id") or "",
                            "name": name,
                            "error": f"{exc.msg} (line {exc.lineno} column {exc.colno})",
                            "tail": args[-INVALID_ARGS_TAIL_CHARS:],
                        }
                    )
                    continue
                _log_incomplete(display_name, len(args), None, event)
                raise IncompleteToolCallError(
                    TOOL_CALL_INCOMPLETE_ERROR_MSG.format(name=display_name, args_len=len(args)),
                    tool_name=display_name,
                    args_len=len(args),
                ) from exc

        missing = missing_required_args(name, parsed, schema_required)
        if missing:
            _log_incomplete(display_name, len(args), list(missing), event)
            raise IncompleteToolCallError(
                TOOL_CALL_MISSING_FIELDS_ERROR_MSG.format(name=display_name, missing=list(missing), args_len=len(args)),
                tool_name=display_name,
                args_len=len(args),
                missing_fields=missing,
            )
    return invalid


def repaired_tool_args(tool_call_acc: dict[int, dict]) -> list[dict[str, Any]]:
    """流式累加时被补过值的调用 ``[{id, fields}]``；只带字段名，不带值。没有 id 的无法配对，跳过。"""
    repaired: list[dict[str, Any]] = []
    for idx in sorted(tool_call_acc.keys()):
        tc = tool_call_acc[idx]
        fields = list(getattr(tc.get(STREAM_SCANNER_KEY), "repaired_fields", None) or [])
        if fields and tc.get("id"):
            repaired.append({"id": tc["id"], "fields": fields})
    return repaired


def _log_repaired(name: str, args: str, scanner: Any) -> None:
    repaired = getattr(scanner, "repaired", 0)
    if repaired:
        # 只记工具名与体量，不落 args 正文。
        logger.warning(
            "tool_args_empty_value_repaired: tool_name=%s args_len=%d repaired=%d", name, len(args), repaired
        )


def _log_invalid(name: str, args_len: int, exc: json.JSONDecodeError) -> None:
    logger.warning(
        "invalid_tool_args detected at stream done: tool_name=%s args_len=%d error=%s pos=%d retryable=False",
        name,
        args_len,
        exc.msg,
        exc.pos,
    )


def _log_incomplete(name: str, args_len: int, missing: list[str] | None, event: dict[str, Any] | None) -> None:
    # 只记体量、标记与 done 元数据，不落 args 正文（可能含用户文件内容）。
    stop_reason, output_tokens, done_keys = _done_diagnostics(event)
    logger.warning(
        "incomplete_tool_call detected at stream done: tool_name=%s args_len=%d missing=%s "
        "stop_reason=%s output_tokens=%s done_keys=%s error_marker=incomplete_tool_call retryable=True",
        name,
        args_len,
        missing,
        stop_reason,
        output_tokens,
        done_keys,
    )
