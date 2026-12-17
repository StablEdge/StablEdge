"""外部审批决定的 Agent 上下文包（0.4.7 P11，方案 §A6.1）：出卡前 / 无确认执行前打包、脱敏、交宿主。

流程（全部 best-effort：任何失败只记日志，不挡决定）：

1. 没有本轮消息（``current_messages`` 未设置，例如单测或非 tool node 调用）→ 什么也不做；
2. 宿主 ``mode=prepare``：个人版、决定是重放、已有上下文行、能力位没开都回 ``accept=false`` → 不打包；
3. 打包 ``agent_context.v1``：从 base 的 ``last_message_id`` 之后开始（找不到就打全量、``base_context_ref``
   置空）；human → user、ai → assistant（模型发起的工具调用拆进 ``tool_calls``，结果按 ``tool_call_id`` 配上），
   出卡时末尾追加一条 ``role=card``；附件只记 name / size / sha256；
4. 每段文本先 ``redact_credentials`` 再 ``share_redaction.mask_with_counts``，命中次数汇总进
   ``redaction{rules,total}``；单条工具结果截到 64 KiB、单条消息截到 256 KiB；整包超 1 MiB 时从最早的
   seq 开始丢（最后一条 user 消息起的那一轮保留），写 ``truncated`` / ``original_bytes`` / ``truncation``；
5. 宿主 ``mode=store``：宿主核票据、覆盖 ``context_thread_key`` / ``base_context_ref`` / ``upto_segment``、
   再按 1 MiB 校验截断、gzip 落盘。

工具入参统一序列化成 ``args_json`` 字符串、内容块拍平成文本，所以包里不会出现超过 64 层的嵌套。
``upto_segment`` 取本轮会话消息条数（宿主照收，作 UB 侧展示用的进度）。历史被压缩过时，早期轮次在包里
可能只有摘要。
"""

from __future__ import annotations

import hashlib
import json
import logging
from collections.abc import Mapping, Sequence
from typing import Any

from app.agent.model_slots import SLOT_AGENT
from app.config import config
from app.logging_redaction import REDACTED, redact_credentials
from app.runtime.context import current_messages
from app.security_proxy.compat import loopback_client
from app.share_redaction import mask_with_counts
from app.tools import issue_ext_context_constants as c

logger = logging.getLogger(__name__)


class _Redactor:
    """逐段脱敏并累计命中次数。"""

    def __init__(self) -> None:
        self.rules: dict[str, int] = {}

    def __call__(self, text: str) -> str:
        cleaned = redact_credentials(text)
        hits = cleaned.count(REDACTED) - text.count(REDACTED)
        if hits > 0:
            self.rules[c.RULE_CREDENTIAL] = self.rules.get(c.RULE_CREDENTIAL, 0) + hits
        masked, counts = mask_with_counts(cleaned)
        for kind, count in counts.items():
            self.rules[kind] = self.rules.get(kind, 0) + count
        return masked

    def summary(self) -> dict[str, Any]:
        return {c.R_RULES: dict(self.rules), c.R_TOTAL: sum(self.rules.values())}


def _size(value: Any) -> int:
    return len(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode(c.TEXT_ENCODING))


def clip(text: str, max_bytes: int) -> tuple[str, bool]:
    """按 UTF-8 字节截断（不切坏字符），返回 (文本, 是否截过)。"""
    raw = text.encode(c.TEXT_ENCODING)
    if len(raw) <= max_bytes:
        return text, False
    keep = max(max_bytes - len(c.TRUNCATED_SUFFIX.encode(c.TEXT_ENCODING)), 0)
    return raw[:keep].decode(c.TEXT_ENCODING, errors="ignore") + c.TRUNCATED_SUFFIX, True


def _block_attachment(block: Mapping[str, Any]) -> dict[str, Any]:
    name = next((str(block[k]) for k in c.BLOCK_NAME_KEYS if block.get(k)), str(block.get(c.BLOCK_TYPE) or ""))
    data = next((block[k] for k in c.BLOCK_DATA_KEYS if block.get(k)), "")
    raw = json.dumps(data, ensure_ascii=False) if not isinstance(data, str) else data
    encoded = raw.encode(c.TEXT_ENCODING)
    return {c.A_NAME: name, c.A_SIZE: len(encoded), c.A_SHA256: hashlib.sha256(encoded).hexdigest()}


def flatten(content: Any) -> tuple[str, list[dict[str, Any]]]:
    """消息内容 → (文本, 附件元数据)；内容块里只有文本进正文，其余只记 name / size / sha256。"""
    if isinstance(content, str):
        return content, []
    texts: list[str] = []
    attachments: list[dict[str, Any]] = []
    for block in content if isinstance(content, Sequence) else [content]:
        if isinstance(block, str):
            texts.append(block)
        elif isinstance(block, Mapping) and block.get(c.BLOCK_TYPE) == c.BLOCK_TYPE_TEXT:
            texts.append(str(block.get(c.BLOCK_TEXT) or ""))
        elif isinstance(block, Mapping):
            attachments.append(_block_attachment(block))
        elif block is not None:
            texts.append(str(block))
    return "\n".join(texts), attachments


def message_id_of(message: Any, index: int) -> str:
    found = getattr(message, "id", None)
    return str(found) if found else f"{c.MESSAGE_ID_FALLBACK_PREFIX}{index}"


def start_after(messages: Sequence[Any], last_message_id: Any) -> int | None:
    """base 的最后一条在本会话里的下一个下标；找不到回 None（打全量）。"""
    if not isinstance(last_message_id, str) or not last_message_id:
        return None
    for index, message in enumerate(messages):
        if message_id_of(message, index) == last_message_id:
            return index + 1
    return None


def _tool_results(messages: Sequence[Any]) -> dict[str, str]:
    out: dict[str, str] = {}
    for message in messages:
        call_id = getattr(message, "tool_call_id", None)
        if getattr(message, "type", "") == c.LC_TYPE_TOOL and call_id:
            out[str(call_id)] = flatten(getattr(message, "content", ""))[0]
    return out


def build_bundle(
    messages: Sequence[Any],
    start: int,
    *,
    model: str | None,
    card: Mapping[str, Any] | None,
    base_context_ref: str | None,
) -> dict[str, Any]:
    """组 ``agent_context.v1`` 包（纯函数，已脱敏、已逐条截断，整包未截）。"""
    redact = _Redactor()
    results = _tool_results(messages)
    items: list[dict[str, Any]] = []
    calls: list[dict[str, Any]] = []
    per_item = 0
    seq = 0
    for index in range(start, len(messages)):
        message = messages[index]
        kind = getattr(message, "type", "")
        role = c.ROLE_OF_LC_TYPE.get(kind)
        if role is None:
            continue
        text, attachments = flatten(getattr(message, "content", ""))
        text, cut = clip(redact(text), c.MESSAGE_MAX_BYTES)
        per_item += int(cut)
        if text or attachments:
            seq += 1
            items.append(
                {
                    c.M_SEQ: seq,
                    c.M_ROLE: role,
                    c.M_MESSAGE_ID: message_id_of(message, index),
                    c.M_TEXT: text,
                    c.M_ATTACHMENTS: attachments,
                    c.M_TRUNCATED: cut,
                }
            )
        for call in (getattr(message, "tool_calls", None) or []) if kind == c.LC_TYPE_AI else []:
            args = json.dumps(call.get("args") or {}, ensure_ascii=False, default=str)
            args, args_cut = clip(redact(args), c.MESSAGE_MAX_BYTES)
            result, result_cut = clip(redact(results.get(str(call.get("id") or ""), "")), c.TOOL_RESULT_MAX_BYTES)
            per_item += int(args_cut) + int(result_cut)
            seq += 1
            calls.append(
                {
                    c.M_SEQ: seq,
                    c.TC_TOOL_NAME: str(call.get("name") or ""),
                    c.TC_ARGS_JSON: args,
                    c.TC_RESULT_TEXT: result,
                    c.M_TRUNCATED: args_cut or result_cut,
                }
            )
    if card is not None:
        summary = {key: card[key] for key in c.CARD_FIELDS if card.get(key)}
        seq += 1
        items.append(
            {
                c.M_SEQ: seq,
                c.M_ROLE: c.ROLE_CARD,
                c.M_MESSAGE_ID: None,
                c.M_TEXT: redact(json.dumps(summary, ensure_ascii=False)),
                c.M_ATTACHMENTS: [],
                c.M_TRUNCATED: False,
            }
        )
    return {
        c.B_SCHEMA: c.SCHEMA_V1,
        c.B_CONTEXT_THREAD_KEY: None,
        c.B_BASE_CONTEXT_REF: base_context_ref,
        c.B_UPTO_SEGMENT: len(messages),
        c.B_MODEL: model,
        c.B_MESSAGES: items,
        c.B_TOOL_CALLS: calls,
        c.B_REDACTION: redact.summary(),
        c.B_TRUNCATED: per_item > 0,
        c.B_TRUNCATION: {c.T_DROPPED_MESSAGES: 0, c.T_DROPPED_BYTES: 0, c.T_PER_ITEM_TRUNCATED: per_item},
    }


def fit(bundle: dict[str, Any], max_bytes: int = c.BUNDLE_MAX_BYTES) -> dict[str, Any]:
    """整包超限时从最早的 seq 丢（最后一条 user 消息起保留），与宿主 ``ext_context_trim::fit`` 同口径。

    保留部分本身仍超也原样返回，由宿主判定 too_large。
    """
    original = _size(bundle)
    if original <= max_bytes:
        return bundle
    users = [m[c.M_SEQ] for m in bundle[c.B_MESSAGES] if m.get(c.M_ROLE) == c.ROLE_USER]
    every = [m[c.M_SEQ] for m in bundle[c.B_MESSAGES]] + [c[c.M_SEQ] for c in bundle[c.B_TOOL_CALLS]]
    keep_from = max(users) if users else max(every, default=0)
    target = max_bytes - c.BUNDLE_META_RESERVE_BYTES
    size = original
    dropped: set[int] = set()
    dropped_bytes = 0
    entries = sorted(
        (item[c.M_SEQ], item)
        for key in (c.B_MESSAGES, c.B_TOOL_CALLS)
        for item in bundle[key]
        if item[c.M_SEQ] < keep_from
    )
    for seq, item in entries:
        if size <= target:
            break
        item_bytes = _size(item)
        size -= item_bytes + 1
        dropped_bytes += item_bytes
        dropped.add(seq)
    for key in (c.B_MESSAGES, c.B_TOOL_CALLS):
        bundle[key] = [item for item in bundle[key] if item[c.M_SEQ] not in dropped]
    truncation = bundle[c.B_TRUNCATION]
    truncation[c.T_DROPPED_MESSAGES] += len(dropped)
    truncation[c.T_DROPPED_BYTES] += dropped_bytes
    bundle[c.B_TRUNCATED] = True
    bundle[c.B_ORIGINAL_BYTES] = original
    return bundle


async def _post(body: dict[str, Any]) -> dict[str, Any] | None:
    async with loopback_client() as client:
        resp = await client.post(
            f"{config.rust_security_url.rstrip('/')}{c.ISSUE_EXT_CONTEXT_ROUTE}",
            json=body,
            timeout=c.EXT_CONTEXT_TIMEOUT_SECONDS,
        )
    if resp.is_error:
        logger.info("issue ext context %s refused: HTTP %s", body.get("mode"), resp.status_code)
        return None
    data = resp.json()
    return dict(data) if isinstance(data, dict) else None


def _model_of(metadata: Mapping[str, Any]) -> str | None:
    slots = metadata.get("model_config")
    value = slots.get(SLOT_AGENT) if isinstance(slots, Mapping) else None
    return str(value) if value else None


async def capture(
    thread_id: str,
    decision: str,
    *,
    intake_id: str = "",
    issue_id: str = "",
    metadata: Mapping[str, Any] | None = None,
    card: Mapping[str, Any] | None = None,
) -> None:
    """打包并交宿主（见模块说明）。永不抛异常。"""
    messages = current_messages.get()
    if not messages:
        return
    try:
        action_ref: dict[str, Any] = {"kind": c.ACTION_KIND_DECIDE, "decision": decision}
        if intake_id:
            action_ref["intake_id"] = intake_id
        if issue_id:
            action_ref["issue_id"] = issue_id
        reply = await _post({"mode": c.MODE_PREPARE, "thread_id": thread_id, "action_ref": action_ref})
        if not reply or not reply.get(c.REPLY_ACCEPT) or not reply.get(c.REPLY_CLIENT_REF):
            return
        start = start_after(messages, reply.get(c.REPLY_LAST_MESSAGE_ID))
        base = reply.get(c.REPLY_BASE_CONTEXT_REF) if start is not None else None
        bundle = build_bundle(
            messages,
            start or 0,
            model=_model_of(metadata or {}),
            card=card,
            base_context_ref=base if isinstance(base, str) else None,
        )
        bundle = fit(bundle)
        last_index = len(messages) - 1
        await _post(
            {
                "mode": c.MODE_STORE,
                "thread_id": thread_id,
                "client_ref": reply[c.REPLY_CLIENT_REF],
                "upto_segment": bundle[c.B_UPTO_SEGMENT],
                "last_message_id": message_id_of(messages[last_index], last_index),
                "bundle": bundle,
            }
        )
    except Exception as error:  # noqa: BLE001 - 上下文包失败不挡决定
        logger.info("issue ext context capture skipped: %s", type(error).__name__)
