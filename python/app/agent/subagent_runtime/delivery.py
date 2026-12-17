"""``deliver=document`` 的结束处理：报告目录、摘要与回给主 Agent 的固定结构（方案 §2.1）。

子代理用 ``write_report`` 写报告、用 ``report_result`` 交一段结论摘要。结束时主 Agent 只拿到
报告位置、标题、摘要和带行号的目录，需要细节再按目录分段读；报告同时登记成产物卡片。
没写报告就结束时退回 inline 结论，并标注 ``report_missing``。
"""

from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass
from typing import Any, Protocol

from app.agent.subagent_runtime.constants import (
    ARTIFACT_SOURCE_SUBAGENT_REPORT,
    DELIVER_DOCUMENT,
    DOCUMENT_OUTLINE_HEADING_MAX_CHARS,
    DOCUMENT_OUTLINE_MAX_ITEMS,
    DOCUMENT_OUTLINE_MAX_LEVEL,
    DOCUMENT_READ_HINT,
    DOCUMENT_RESULT_MAX_CHARS,
    DOCUMENT_SUMMARY_MAX_CHARS,
    DOCUMENT_TITLE_MAX_CHARS,
    REPORT_ARTIFACT_DESCRIPTION_CHARS,
    REPORT_ARTIFACT_IDEMPOTENCY_PREFIX,
    REPORT_MISSING_FLAG,
)
from app.agent.subagent_runtime.report_tool import ReportDraft, pop_report_draft, report_draft
from app.tools.report_tool import REPORT_RESULT_TOOL_NAME

logger = logging.getLogger(__name__)

# 闭合的 `#` 序列前必须有空白（CommonMark），「# C#」的标题是「C#」。
_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)(?:\s+#+)?\s*$")
_FENCE_RE = re.compile(r"^(`{3,}|~{3,})")


@dataclass(frozen=True)
class OutlineItem:
    level: int
    heading: str
    line_start: int
    line_end: int


def _headings(lines: list[str]) -> list[tuple[int, int, str]]:
    """(行号, 级别, 标题)；代码块里的 ``#`` 不算标题。"""
    found: list[tuple[int, int, str]] = []
    fence = ""
    for index, line in enumerate(lines, start=1):
        stripped = line.strip()
        marker = _FENCE_RE.match(stripped)
        if marker:
            # 只有同种符号、不短于开头的围栏才闭合代码块。
            if not fence:
                fence = marker.group(1)
            elif marker.group(1)[0] == fence[0] and len(marker.group(1)) >= len(fence):
                fence = ""
            continue
        if fence:
            continue
        match = _HEADING_RE.match(stripped)
        if match:
            found.append((index, len(match.group(1)), match.group(2).strip()))
    return found


def build_outline(content: str, max_items: int = DOCUMENT_OUTLINE_MAX_ITEMS) -> list[OutlineItem]:
    """按标题切出带行号的目录；条数超限时先丢最深一级，仍超限再截断。"""
    lines = content.split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    total = len(lines)
    headings = _headings(lines)
    for max_level in range(DOCUMENT_OUTLINE_MAX_LEVEL, 0, -1):
        picked = [item for item in headings if item[1] <= max_level]
        if len(picked) <= max_items:
            break
    picked = picked[:max_items]
    items: list[OutlineItem] = []
    for line_no, level, heading in picked:
        # 一节到下一个同级或更高级标题为止，包含它的子节。
        following = [ln for ln, lv, _ in headings if ln > line_no and lv <= level]
        end = following[0] - 1 if following else total
        items.append(OutlineItem(level, heading[:DOCUMENT_OUTLINE_HEADING_MAX_CHARS], line_no, max(end, line_no)))
    return items


def report_title(content: str, fallback: str) -> str:
    for _line_no, level, heading in _headings(content.split("\n")):
        if level == 1:
            return heading[:DOCUMENT_TITLE_MAX_CHARS]
    return fallback[:DOCUMENT_TITLE_MAX_CHARS]


def _report_conclusion(messages: list) -> str:
    for message in reversed(messages):
        for tool_call in getattr(message, "tool_calls", None) or []:
            if tool_call.get("name") == REPORT_RESULT_TOOL_NAME:
                return str((tool_call.get("args") or {}).get("conclusion") or "").strip()
    return ""


def _first_paragraph(content: str) -> str:
    """没有 report_result 时用报告第一段正文顶替摘要。"""
    paragraph: list[str] = []
    for line in content.split("\n"):
        stripped = line.strip()
        if stripped.startswith("#") or not stripped:
            if paragraph:
                break
            continue
        paragraph.append(stripped)
    return " ".join(paragraph)


def _clip(text: str, limit: int) -> str:
    return text if len(text) <= limit else f"{text[: limit - 1]}…"


def document_fields(draft: ReportDraft, messages: list, fallback_title: str) -> dict[str, Any]:
    """回给主 Agent 的固定结构；目录过长时从尾部裁到总长不超过上限。"""
    summary = _clip(_report_conclusion(messages) or _first_paragraph(draft.content), DOCUMENT_SUMMARY_MAX_CHARS)
    outline = [
        {"heading": item.heading, "line_start": item.line_start, "line_end": item.line_end}
        for item in build_outline(draft.content)
    ]
    fields: dict[str, Any] = {
        "report_path": draft.path,
        "title": report_title(draft.content, fallback_title),
        "summary": summary,
        "outline": outline,
        "lines": draft.content.count("\n"),
        "bytes": len(draft.content.encode("utf-8")),
        "read_hint": DOCUMENT_READ_HINT,
    }
    while outline and len(json.dumps(fields, ensure_ascii=False)) > DOCUMENT_RESULT_MAX_CHARS:
        outline.pop()
    return fields


def report_missing_fields(answer: str) -> dict[str, Any]:
    return {REPORT_MISSING_FLAG: True, "answer": answer}


class DocumentRun(Protocol):
    """``delegate_run.SubagentRun`` 里文档交付用到的字段。"""

    spec: Any
    fork_run: Any
    parent_thread_id: str
    worker_id: str
    display_title: str
    background: bool
    resumable: bool

    @property
    def report_key(self) -> str: ...


def uses_document(run: DocumentRun) -> bool:
    """带记忆运行沿用主对话的工具列表（为了命中缓存，里面没有 write_report），只能 inline 交付。"""
    return run.spec.deliver == DELIVER_DOCUMENT and run.fork_run is None


async def finish_run(run: DocumentRun, messages: list, final_answer: str) -> dict[str, Any] | None:
    """run 成功结束时的文档收尾；不走文档交付时为 ``None``。"""
    if not uses_document(run):
        return None
    return await finish_document(
        messages,
        parent_thread_id=run.parent_thread_id,
        worker_id=run.worker_id,
        fallback_title=run.display_title,
        final_answer=final_answer,
        background=run.background,
        report_id=run.report_key,
        keep=run.resumable,
    )


def done_fields(document: dict[str, Any] | None, final_answer: str, answer_chars: int) -> dict[str, Any]:
    """``worker_done`` 的 ``answer`` / ``report``：有报告时界面只显示摘要。"""
    report = report_card(document) if document else None
    answer = document["summary"] if report and document else final_answer
    return {"answer": answer[:answer_chars], "report": report}


def document_result(base: dict[str, Any], document: dict[str, Any]) -> str:
    return json.dumps({**base, "deliver": DELIVER_DOCUMENT, **document}, ensure_ascii=False)


def _draft(parent_thread_id: str, report_id: str, keep: bool) -> ReportDraft | None:
    """取报告账本；可续聊的实例留着它，续跑的答复接着追加到同一份报告。"""
    return report_draft(parent_thread_id, report_id) if keep else pop_report_draft(parent_thread_id, report_id)


def abandon_report(parent_thread_id: str, worker_id: str, *, keep: bool = False) -> dict[str, Any]:
    """run 中途结束：丢掉账本；已写的半份报告留在对话目录里，把位置告诉主 Agent。"""
    draft = _draft(parent_thread_id, worker_id, keep)
    return {"report_path": draft.path} if draft is not None and draft.path else {}


async def finish_document(
    messages: list,
    *,
    parent_thread_id: str,
    worker_id: str,
    fallback_title: str,
    final_answer: str,
    background: bool,
    report_id: str = "",
    keep: bool = False,
) -> dict[str, Any]:
    """document 交付收尾：有报告就生成固定结构并登记卡片，没有就退回 inline 结论。

    ``report_id`` 是报告归属的 worker（续跑时为实例第一轮），``worker_id`` 是本轮，用作卡片幂等键。
    """
    from app.runtime.context import current_stream_id, current_turn_id

    draft = _draft(parent_thread_id, report_id or worker_id, keep)
    if draft is None or not draft.path:
        return report_missing_fields(final_answer)
    fields = document_fields(draft, messages, fallback_title)
    await register_report_artifact(
        fields,
        parent_thread_id=parent_thread_id,
        worker_id=worker_id,
        turn_id=current_turn_id.get() or "",
        stream_id=None if background else current_stream_id.get(),
    )
    return fields


def report_card(fields: dict[str, Any]) -> dict[str, Any] | None:
    """``worker_done`` 里给界面的报告信息；没有报告时为 ``None``。"""
    if "report_path" not in fields:
        return None
    return {"path": fields["report_path"], "title": fields["title"], "bytes": fields["bytes"]}


async def register_report_artifact(
    fields: dict[str, Any],
    *,
    parent_thread_id: str,
    worker_id: str,
    turn_id: str,
    stream_id: str | None,
) -> dict[str, Any] | None:
    """把报告登记成产物卡片；``stream_id`` 为空时只入库（后台 run 的父流可能已结束）。"""
    from app.config import config
    from app.security_proxy import RustSecurityProxy
    from app.tools.artifact_contracts import ArtifactRecordRequest
    from app.tools.file_ops import append_agent_output

    request = ArtifactRecordRequest(
        idempotency_key=":".join((REPORT_ARTIFACT_IDEMPOTENCY_PREFIX, parent_thread_id, worker_id)),
        thread_id=parent_thread_id,
        turn_id=turn_id,
        stream_id=stream_id,
        tool_call_id=worker_id,
        path=str(fields["report_path"]),
        title=str(fields["title"]),
        description=_clip(str(fields["summary"]), REPORT_ARTIFACT_DESCRIPTION_CHARS),
        source=ARTIFACT_SOURCE_SUBAGENT_REPORT,
        primary=True,
    )
    try:
        record = await RustSecurityProxy(config.rust_security_url).artifact_record(request)
    except Exception as error:
        logger.warning("Subagent report artifact record failed: %s", type(error).__name__)
        return None
    payload = record.model_dump(mode="json")
    if stream_id:
        append_agent_output(payload)
    return payload
