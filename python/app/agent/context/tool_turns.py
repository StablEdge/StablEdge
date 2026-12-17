"""工具回合原子化：折叠 / 按回合裁剪 / 双向配对校验的单点真源。

跨仓联调结论（`联调/客户端职责与整改要求.md`）：上游大量 HTTP 400 的直接原因
是客户端提交的历史里 ``tool_use``/``tool_calls`` 与 ``tool_result``/``role=tool``
不成对，且绝大多数孤儿结果落在第一条消息——典型的"按 message 下标切历史，把
不可拆分的工具回合从中间切开"。

本模块把"工具回合是不可拆分单元"这条协议约束收敛到一处，供四个裁剪点与最终
装配点共用，禁止各处再自己按下标切片：

- :func:`group_tool_turns`：把平铺 messages 折成回合序列
  （``assistant(tool_calls) + results[]`` 为一个整体）；
- :func:`trim_to_budget`：按**回合**而不是按 message 下标删除最旧内容；
- :func:`validate_pairing` / :func:`repair_pairing`：发送前双向校验——既补
  "调用缺结果"，也整体删除"结果缺调用"的孤儿；
- :func:`flatten_tool_turns`：把工具回合折成一条纯文本 assistant 消息，供
  planner 这类"只要语义、不要工具结构"的辅助请求使用（剥离调用却保留结果
  是确定性的协议破损，禁止再出现）；
- :func:`pairing_log_fields`：P1 可观测性要求的结构化字段（脱敏 + 截断）。

刻意**不**做的事：不给孤儿结果补造 ``tool_call_id``。伪造 ID 只会把协议错误
变成模型上下文错误（整改要求 §四）。
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field

from app.primitives.messages import AIMessage, BaseMessage, ToolMessage

logger = logging.getLogger(__name__)

# 调用有结果缺失时的占位文案（历史行为：`message_builder` 补位用同一文案）。
MISSING_TOOL_RESULT_PLACEHOLDER = "[结果缺失]"

# 折平工具回合时，单条工具结果在文本里保留的字符上限。planner 之后还会做
# 逐条截断与整体封顶，这里只防止一条巨型结果吃满整条折平消息。
FLATTENED_TOOL_RESULT_MAX_CHARS = 800
FLATTENED_TOOL_RESULT_SUFFIX = "…(截断)"

# 日志里 tool id 的脱敏保留前缀长度（够对齐上游 trace，又不落完整 ID）。
MASKED_TOOL_ID_PREFIX_CHARS = 8
# 单条日志最多列出的 ID 数量，避免长会话把日志刷爆。
MAX_LOGGED_TOOL_IDS = 5


def message_chars(msg: BaseMessage) -> int:
    """消息字符数（与既有压缩/裁剪口径一致：list content 走 ``str()``）。"""
    content = msg.content
    return len(content) if isinstance(content, str) else len(str(content))


def _message_text(msg: BaseMessage) -> str:
    content = msg.content
    return content if isinstance(content, str) else str(content)


def _call_ids(msg: BaseMessage) -> list[str]:
    """AIMessage 上要求结果的 tool call ID（空 ID 不计——它无法被配对）。"""
    calls = getattr(msg, "tool_calls", None) or []
    return [tc["id"] for tc in calls if isinstance(tc, dict) and tc.get("id")]


def _content_block_types(msg: BaseMessage) -> list[str]:
    """list-form content 的 block type 列表（可观测性：首条消息形态）。"""
    if not isinstance(msg.content, list):
        return []
    return [b.get("type", "") for b in msg.content if isinstance(b, dict)]


def mask_tool_id(tool_id: str) -> str:
    """脱敏 tool ID：保留可对齐上游 trace 的前缀 + 原始长度。"""
    if not tool_id:
        return "<empty>"
    if len(tool_id) <= MASKED_TOOL_ID_PREFIX_CHARS:
        return tool_id
    return f"{tool_id[:MASKED_TOOL_ID_PREFIX_CHARS]}…({len(tool_id)})"


def _mask_ids(ids: list[str]) -> list[str]:
    masked = [mask_tool_id(i) for i in ids[:MAX_LOGGED_TOOL_IDS]]
    if len(ids) > MAX_LOGGED_TOOL_IDS:
        masked.append(f"+{len(ids) - MAX_LOGGED_TOOL_IDS} more")
    return masked


@dataclass(frozen=True)
class MessageTurn:
    """一个不可拆分的裁剪单元。

    ``is_tool_turn`` 为真时 ``messages`` 形如
    ``[AIMessage(tool_calls=[...]), ToolMessage, ...]``；并行工具调用的全部
    结果都在同一个回合里，要么整体保留要么整体删除。

    ``orphan`` 标记"结果缺调用"的残片：它不是合法回合，只能由
    :func:`repair_pairing` 删除，不参与预算保留决策。
    """

    messages: tuple[BaseMessage, ...]
    is_tool_turn: bool = False
    orphan: bool = False

    @property
    def chars(self) -> int:
        return sum(message_chars(m) for m in self.messages)


def group_tool_turns(messages: list[BaseMessage]) -> list[MessageTurn]:
    """把平铺 messages 折成回合序列（工具调用与其全部结果同属一个回合）。

    紧随带 ``tool_calls`` 的 ``AIMessage`` 之后的连续 ``ToolMessage`` 归入同
    一回合；没有对应调用的 ``ToolMessage`` 单独成回合并标记 ``orphan``。
    """
    turns: list[MessageTurn] = []
    index = 0
    while index < len(messages):
        msg = messages[index]
        index += 1

        if isinstance(msg, AIMessage) and _call_ids(msg):
            group: list[BaseMessage] = [msg]
            while index < len(messages) and isinstance(messages[index], ToolMessage):
                group.append(messages[index])
                index += 1
            turns.append(MessageTurn(messages=tuple(group), is_tool_turn=True))
            continue

        if isinstance(msg, ToolMessage):
            turns.append(MessageTurn(messages=(msg,), is_tool_turn=True, orphan=True))
            continue

        turns.append(MessageTurn(messages=(msg,)))
    return turns


def flatten_turns(turns: list[MessageTurn]) -> list[BaseMessage]:
    """回合序列展平回 messages（``group_tool_turns`` 的逆操作）。"""
    return [msg for turn in turns for msg in turn.messages]


@dataclass
class TrimResult:
    """按回合裁剪的结果 + P1 可观测性所需的计数。"""

    messages: list[BaseMessage]
    dropped_turns: int = 0
    dropped_messages: int = 0
    dropped_tool_turns: int = 0
    kept_over_budget: bool = False


def trim_to_budget(
    messages: list[BaseMessage],
    *,
    max_chars: int,
    max_messages: int,
) -> TrimResult:
    """保留最近内容并满足预算，删除时**以完整工具回合为原子单元**。

    取代各处"从尾部按 message 下标累加字符、够了就 break"的写法——那种切法
    会把窗口起点落在任意 ``tool_result`` 前，产出孤儿结果并被上游 400 拒收。

    预算耗尽时停止纳入更旧的回合；若连最新一个回合都超预算，仍**整体**保留
    它并置 ``kept_over_budget``（残缺回合是硬性协议错误，超预算只是软风险，
    且入参通常已过 microcompaction 脱水）。
    """
    turns = [t for t in group_tool_turns(messages) if not t.orphan]
    kept: list[MessageTurn] = []
    used_chars = 0
    used_messages = 0

    for turn in reversed(turns):
        turn_chars = turn.chars
        turn_messages = len(turn.messages)
        if used_chars + turn_chars > max_chars or used_messages + turn_messages > max_messages:
            break
        kept.append(turn)
        used_chars += turn_chars
        used_messages += turn_messages

    kept.reverse()
    over_budget = False
    if not kept and turns:
        kept = [turns[-1]]
        over_budget = True

    dropped = [t for t in turns[: len(turns) - len(kept)]]
    result = TrimResult(
        messages=flatten_turns(kept),
        dropped_turns=len(dropped),
        dropped_messages=sum(len(t.messages) for t in dropped),
        dropped_tool_turns=sum(1 for t in dropped if t.is_tool_turn),
        kept_over_budget=over_budget,
    )
    if result.dropped_turns:
        logger.info(
            "Trimmed history by whole turns: %d/%d turns dropped (%d messages, %d tool turns)%s",
            result.dropped_turns,
            len(turns),
            result.dropped_messages,
            result.dropped_tool_turns,
            " | newest turn kept over budget" if over_budget else "",
        )
    return result


@dataclass
class PairingReport:
    """一次配对校验的结构化结果（整改要求 §三 P0-2 的五项判据）。"""

    message_count: int = 0
    first_role: str = ""
    first_block_types: list[str] = field(default_factory=list)
    orphan_result_ids: list[str] = field(default_factory=list)
    missing_result_ids: list[str] = field(default_factory=list)
    empty_result_count: int = 0
    duplicate_result_ids: list[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not (
            self.orphan_result_ids or self.missing_result_ids or self.empty_result_count or self.duplicate_result_ids
        )


def validate_pairing(messages: list[BaseMessage]) -> PairingReport:
    """扫描最终 messages，返回配对校验结果（不修改入参）。

    判据：孤儿结果（结果引用不到前一轮调用）、调用缺结果、空 ``tool_call_id``、
    同一 ID 跨回合重复。
    """
    report = PairingReport(message_count=len(messages))
    if messages:
        report.first_role = messages[0].__class__.__name__
        report.first_block_types = _content_block_types(messages[0])

    seen_result_ids: set[str] = set()
    for turn in group_tool_turns(messages):
        if not turn.is_tool_turn:
            continue

        if turn.orphan:
            tool_id = getattr(turn.messages[0], "tool_call_id", "") or ""
            if tool_id:
                report.orphan_result_ids.append(tool_id)
            else:
                report.empty_result_count += 1
            continue

        expected = _call_ids(turn.messages[0])
        found: list[str] = []
        for result in turn.messages[1:]:
            tool_id = getattr(result, "tool_call_id", "") or ""
            if not tool_id:
                report.empty_result_count += 1
                continue
            if tool_id in seen_result_ids or tool_id in found:
                report.duplicate_result_ids.append(tool_id)
                continue
            if tool_id not in expected:
                report.orphan_result_ids.append(tool_id)
                continue
            found.append(tool_id)
            seen_result_ids.add(tool_id)
        report.missing_result_ids.extend(i for i in expected if i not in found)
    return report


def repair_pairing(messages: list[BaseMessage]) -> tuple[list[BaseMessage], PairingReport]:
    """把 messages 修成协议合法：删除孤儿/空 ID/重复结果，补齐缺失结果。

    ``[结果缺失]`` 补位是合法方向（调用确实发生过，只是结果没回流）；反方向
    的孤儿结果一律**整条删除**而不是补造调用 ID。返回 ``(修复后的 messages,
    修复前的校验报告)``——报告用于日志与"是否发生过修复"的判定。
    """
    report = validate_pairing(messages)
    if report.ok:
        return list(messages), report

    repaired: list[BaseMessage] = []
    seen_result_ids: set[str] = set()
    for turn in group_tool_turns(messages):
        if turn.orphan:
            continue

        if not turn.is_tool_turn:
            repaired.extend(turn.messages)
            continue

        call = turn.messages[0]
        expected = _call_ids(call)
        repaired.append(call)
        found: list[str] = []
        for result in turn.messages[1:]:
            tool_id = getattr(result, "tool_call_id", "") or ""
            if not tool_id or tool_id in seen_result_ids or tool_id in found or tool_id not in expected:
                continue
            repaired.append(result)
            found.append(tool_id)
            seen_result_ids.add(tool_id)
        for missing in expected:
            if missing not in found:
                repaired.append(ToolMessage(content=MISSING_TOOL_RESULT_PLACEHOLDER, tool_call_id=missing))
    return repaired, report


def flatten_tool_turns(messages: list[BaseMessage]) -> list[BaseMessage]:
    """把工具回合折成一条纯文本 ``AIMessage``，供辅助请求（planner）使用。

    辅助请求只需要"用户当前要做什么 + 近况"，不需要工具调用结构。历史上这
    里的做法是剥离 ``AIMessage.tool_calls`` 却保留 ``ToolMessage`` 与其
    ``tool_call_id``——那是**确定性**的孤儿结果，Complex sticky 第二轮起必然
    让上游 400。改为把调用与结果一起折进文本：语义保留，协议干净。
    """
    out: list[BaseMessage] = []
    for turn in group_tool_turns(messages):
        if turn.orphan:
            continue
        if not turn.is_tool_turn:
            out.extend(turn.messages)
            continue

        call = turn.messages[0]
        lines: list[str] = []
        text = _message_text(call).strip()
        if text:
            lines.append(text)
        names = {
            tc.get("id", ""): tc.get("name", "")
            for tc in (getattr(call, "tool_calls", None) or [])
            if isinstance(tc, dict)
        }
        for result in turn.messages[1:]:
            tool_id = getattr(result, "tool_call_id", "") or ""
            body = _message_text(result)
            if len(body) > FLATTENED_TOOL_RESULT_MAX_CHARS:
                body = body[:FLATTENED_TOOL_RESULT_MAX_CHARS] + FLATTENED_TOOL_RESULT_SUFFIX
            lines.append(f"[已执行工具 {names.get(tool_id) or '?'}] {body}")
        out.append(AIMessage(content="\n".join(lines)))
    return out


def pairing_log_fields(report: PairingReport) -> dict[str, object]:
    """P1 可观测性：配对校验结果的结构化日志字段（ID 已脱敏 + 截断）。"""
    return {
        "pairing_ok": report.ok,
        "messages": report.message_count,
        "first_role": report.first_role,
        "first_block_types": report.first_block_types,
        "orphan_result_ids": _mask_ids(report.orphan_result_ids),
        "missing_result_ids": _mask_ids(report.missing_result_ids),
        "empty_result_count": report.empty_result_count,
        "duplicate_result_ids": _mask_ids(report.duplicate_result_ids),
    }
