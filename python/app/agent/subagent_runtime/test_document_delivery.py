"""阶段 1 文档交付：write_report、报告目录与摘要、quick / researcher 预设（方案 §2.1、§3）。"""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

from app.agent.prompts.definition_keys import FROM_MAIN, HEAD_FROM, UNTRACKED_HEAD_KEYS
from app.agent.subagent_runtime import delivery
from app.agent.subagent_runtime.constants import (
    ARTIFACT_SOURCE_SUBAGENT_REPORT,
    DELIVER_DOCUMENT,
    DELIVER_INLINE,
    DOCUMENT_RESULT_MAX_CHARS,
    DOCUMENT_SUMMARY_MAX_CHARS,
    REPORT_MISSING_FLAG,
    WRITE_REPORT_TOOL_NAME,
)
from app.agent.subagent_runtime.report_tool import (
    ReportDraft,
    normalize_chunk,
    pop_report_draft,
    report_draft,
    write_report,
)
from app.agent.subagents import SUBAGENT_OPERATOR, SUBAGENT_QUICK, SUBAGENT_RESEARCHER, create_default_registry
from app.primitives.messages import AIMessage
from app.tools.report_tool import ALL_REPORT_TOOLS, REPORT_RESULT_TOOL_NAME

REPORT = """\
# 登录流程调研

## 结论
token 在网关刷新。

## 证据
### 入口
a.py:12
```python
# 这不是标题
```
### 刷新
b.py:40

## 未决问题
无
"""


def _config(thread: str = "t-1", worker: str = "w-1") -> dict:
    return {"metadata": {"parent_thread_id": thread, "subagent_worker_id": worker}}


def _report_call(conclusion: str) -> AIMessage:
    return AIMessage(
        content="",
        tool_calls=[{"id": "c1", "name": REPORT_RESULT_TOOL_NAME, "args": {"conclusion": conclusion}}],
    )


def test_outline_has_line_ranges_and_skips_code_fences() -> None:
    outline = delivery.build_outline(REPORT)
    headings = [(item.heading, item.line_start, item.line_end) for item in outline]
    assert headings[0] == ("登录流程调研", 1, 16)
    assert ("结论", 3, 5) in headings
    assert ("证据", 6, 14) in headings
    assert ("入口", 7, 11) in headings
    assert all(item.heading != "这不是标题" for item in outline)


def test_heading_keeps_inner_hash_and_nested_fences_stay_closed() -> None:
    text = "# C# 调研 ##\n~~~\n```\n# 不是标题\n~~~\n## 尾节\n"
    assert [item.heading for item in delivery.build_outline(text)] == ["C# 调研", "尾节"]


def _run(*, deliver: str, forked: bool) -> SimpleNamespace:
    return SimpleNamespace(
        spec=SimpleNamespace(deliver=deliver),
        fork_run=object() if forked else None,
        parent_thread_id="t-1",
        worker_id="w-1",
        display_title="调研",
        background=False,
    )


def test_forked_or_inline_runs_skip_document_delivery() -> None:
    assert delivery.uses_document(_run(deliver=DELIVER_DOCUMENT, forked=False))
    # 带记忆运行沿用主对话工具列表，拿不到 write_report。
    assert not delivery.uses_document(_run(deliver=DELIVER_DOCUMENT, forked=True))
    assert not delivery.uses_document(_run(deliver=DELIVER_INLINE, forked=False))


def test_done_fields_show_summary_only_when_report_exists() -> None:
    fields = {"report_path": "/r.md", "title": "T", "bytes": 3, "summary": "摘要"}
    assert delivery.done_fields(fields, "全文", 100) == {
        "answer": "摘要",
        "report": {"path": "/r.md", "title": "T", "bytes": 3},
    }
    missing = delivery.report_missing_fields("全文")
    assert delivery.done_fields(missing, "全文", 1) == {"answer": "全", "report": None}


def test_abandoned_run_reports_partial_path_and_clears_ledger() -> None:
    from app.agent.subagent_runtime import report_tool

    report_tool._store_draft("t-x", "w-x", ReportDraft(path="/half.md", content="# 半\n"))
    assert delivery.abandon_report("t-x", "w-x") == {"report_path": "/half.md"}
    assert report_draft("t-x", "w-x") is None
    assert delivery.abandon_report("t-x", "w-x") == {}


def test_unattended_read_only_allows_write_report() -> None:
    from app.agent.services.unattended_policy import UNATTENDED_PROFILE_READ_ONLY, is_tool_allowed_unattended

    assert is_tool_allowed_unattended(WRITE_REPORT_TOOL_NAME, UNATTENDED_PROFILE_READ_ONLY, None)


def test_outline_drops_deepest_level_when_over_limit() -> None:
    text = "# 总\n" + "".join(f"## 节{i}\n### 小{i}\n正文\n" for i in range(4))
    outline = delivery.build_outline(text, max_items=5)
    assert [item.level for item in outline] == [1, 2, 2, 2, 2]


def test_document_fields_use_report_result_summary_and_stay_bounded() -> None:
    draft = ReportDraft(path="C:/conv/t-1/subagent-reports/w-1.md", content=REPORT)
    fields = delivery.document_fields(draft, [_report_call("网关刷新 token")], "兜底标题")
    assert fields["title"] == "登录流程调研"
    assert fields["summary"] == "网关刷新 token"
    assert fields["bytes"] == len(REPORT.encode("utf-8"))
    assert fields["lines"] == REPORT.count("\n")

    long_report = "# 长\n" + "".join(f"## {'标题' * 20}{i}\n正文\n" for i in range(40))
    big = delivery.document_fields(ReportDraft(path="p", content=long_report), [_report_call("结" * 5000)], "兜底")
    assert len(big["summary"]) == DOCUMENT_SUMMARY_MAX_CHARS
    assert len(json.dumps(big, ensure_ascii=False)) <= DOCUMENT_RESULT_MAX_CHARS


def test_summary_falls_back_to_first_paragraph() -> None:
    fields = delivery.document_fields(ReportDraft(path="p", content=REPORT), [], "兜底")
    assert fields["summary"] == "token 在网关刷新。"
    untitled = delivery.document_fields(ReportDraft(path="p", content="正文\n"), [], "兜底标题")
    assert untitled["title"] == "兜底标题"


@pytest.mark.asyncio
async def test_write_report_appends_replaces_and_tracks_ledger() -> None:
    proxy = SimpleNamespace(subagent_report_write=AsyncMock(return_value={"path": "/r/w-1.md", "bytes": 3}))
    with patch("app.security_proxy.RustSecurityProxy", return_value=proxy):
        first = await write_report.ainvoke({"markdown": "# A"}, config=_config())
        await write_report.ainvoke({"markdown": "B\r\n"}, config=_config())
        assert report_draft("t-1", "w-1") == ReportDraft(path="/r/w-1.md", content="# A\nB\n")
        await write_report.ainvoke({"markdown": "C", "mode": "replace"}, config=_config())
    assert "追加" in first
    assert proxy.subagent_report_write.await_args.kwargs == {
        "thread_id": "t-1",
        "worker_id": "w-1",
        "content": "C\n",
        "mode": "replace",
    }
    assert pop_report_draft("t-1", "w-1") == ReportDraft(path="/r/w-1.md", content="C\n")
    assert report_draft("t-1", "w-1") is None


@pytest.mark.asyncio
async def test_write_report_errors_do_not_touch_ledger() -> None:
    missing = await write_report.ainvoke({"markdown": "x"}, config={})
    assert missing.startswith("Error:")
    proxy = SimpleNamespace(subagent_report_write=AsyncMock(side_effect=RuntimeError("SUBAGENT_REPORT_TOO_LARGE")))
    with patch("app.security_proxy.RustSecurityProxy", return_value=proxy):
        failed = await write_report.ainvoke({"markdown": "x"}, config=_config(worker="w-err"))
    assert "SUBAGENT_REPORT_TOO_LARGE" in failed
    assert report_draft("t-1", "w-err") is None


def test_normalize_chunk_ends_with_newline() -> None:
    assert normalize_chunk("a\r\nb") == "a\nb\n"
    assert normalize_chunk("a\n") == "a\n"


@pytest.mark.asyncio
async def test_finish_document_without_report_marks_missing() -> None:
    fields = await delivery.finish_document(
        [], parent_thread_id="t-1", worker_id="none", fallback_title="t", final_answer="结论", background=False
    )
    assert fields == {REPORT_MISSING_FLAG: True, "answer": "结论"}
    assert delivery.report_card(fields) is None


@pytest.mark.asyncio
async def test_finish_document_registers_card_and_skips_queue_for_background() -> None:
    record = SimpleNamespace(model_dump=lambda mode: {"id": "a1"})
    proxy = SimpleNamespace(artifact_record=AsyncMock(return_value=record))
    with (
        patch("app.agent.subagent_runtime.report_tool._ledger", {("t-1", "w-1"): ReportDraft("/r.md", REPORT)}),
        patch("app.security_proxy.RustSecurityProxy", return_value=proxy),
        patch("app.tools.file_ops.append_agent_output") as append,
    ):
        fields = await delivery.finish_document(
            [], parent_thread_id="t-1", worker_id="w-1", fallback_title="t", final_answer="", background=True
        )
    request = proxy.artifact_record.await_args.args[0]
    assert request.source == ARTIFACT_SOURCE_SUBAGENT_REPORT
    assert request.thread_id == "t-1" and request.stream_id is None
    append.assert_not_called()
    assert delivery.report_card(fields) == {"path": "/r.md", "title": "登录流程调研", "bytes": len(REPORT.encode())}


def test_registry_presets_quick_researcher_operator() -> None:
    registry = create_default_registry(list(ALL_REPORT_TOOLS), list(ALL_REPORT_TOOLS))
    quick = registry.get(SUBAGENT_QUICK)
    researcher = registry.get(SUBAGENT_RESEARCHER)
    operator = registry.get(SUBAGENT_OPERATOR)
    assert quick is not None and researcher is not None and operator is not None
    assert quick.deliver == DELIVER_INLINE and operator.deliver == DELIVER_INLINE
    assert researcher.deliver == DELIVER_DOCUMENT
    assert WRITE_REPORT_TOOL_NAME in {t.name for t in researcher.tools or []}
    assert WRITE_REPORT_TOOL_NAME not in {t.name for t in quick.tools or []}
    assert WRITE_REPORT_TOOL_NAME not in {t.name for t in operator.tools or []}


@pytest.mark.asyncio
async def test_subagent_head_always_carries_from() -> None:
    from app.tools.delegate_definition import compose_task_message, subagent_head_values

    with patch("app.tools.delegate_definition._parent_scope", AsyncMock(return_value={})):
        values = await subagent_head_values()
    assert values[HEAD_FROM] == FROM_MAIN and HEAD_FROM in UNTRACKED_HEAD_KEYS
    first, state = compose_task_message("任务", values, {})
    again, _ = compose_task_message("追问", values, state)
    assert f"{HEAD_FROM}: {FROM_MAIN}" in first and f"{HEAD_FROM}: {FROM_MAIN}" in again
