"""write_report — 研究子代理把调研结论写成自己的 Markdown 报告（方案 §2.1）。

- 只能写自己这一份：路径由宿主按父对话 ID + worker_id 计算，模型传不进路径；
- 可多次追加（``append``）或整体覆盖（``replace``），单次调用不受 12k 回传上限约束；
- 写成功后在进程内账本里留一份与磁盘一致的全文，run 结束时据此生成摘要与目录，
  不必再从网关把整份报告读回来。账本按 (父对话, worker) 隔离，run 结束即删除；
  可续聊的实例保留到空闲实例过期，续跑的答复追加到同一份报告。
"""

from __future__ import annotations

import logging
import threading
from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel, Field

from app.agent.eventbus.constants import META_SUBAGENT_REPORT_ID, META_WORKER_ID
from app.agent.runtime.run_config import METADATA_PARENT_THREAD_ID
from app.agent.subagent_runtime.constants import (
    DOCUMENT_SUMMARY_MAX_CHARS,
    REPORT_MODE_APPEND,
    REPORT_MODE_REPLACE,
    WRITE_REPORT_TOOL_NAME,
)
from app.primitives.config import RunnableConfig
from app.primitives.tools import StructuredTool

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ReportDraft:
    """一份报告在宿主落盘后的状态。"""

    path: str
    content: str


_ledger: dict[tuple[str, str], ReportDraft] = {}
_ledger_lock = threading.Lock()


def report_draft(parent_thread_id: str, worker_id: str) -> ReportDraft | None:
    with _ledger_lock:
        return _ledger.get((parent_thread_id, worker_id))


def pop_report_draft(parent_thread_id: str, worker_id: str) -> ReportDraft | None:
    """run 结束时取走账本里的报告；之后再取为 ``None``。"""
    with _ledger_lock:
        return _ledger.pop((parent_thread_id, worker_id), None)


def _store_draft(parent_thread_id: str, worker_id: str, draft: ReportDraft) -> None:
    with _ledger_lock:
        _ledger[(parent_thread_id, worker_id)] = draft


def seed_report_draft(parent_thread_id: str, worker_id: str, draft: ReportDraft) -> None:
    """应用重启后从库里重建空闲实例时，把落库的报告全文放回账本（已有时不覆盖）。"""
    with _ledger_lock:
        _ledger.setdefault((parent_thread_id, worker_id), draft)


def _proxy():
    from app.config import config as app_config
    from app.security_proxy import RustSecurityProxy

    return RustSecurityProxy(app_config.rust_security_url)


async def restore_report(parent_thread_id: str, worker_id: str, snapshot: ReportDraft | None) -> bool:
    """续跑的一轮失败退回上一轮时，把报告（磁盘与账本）恢复成这一轮开始时的样子。

    这一轮没动过报告时不动；上一轮本来就没有报告（``snapshot is None``）时删掉这一轮写出的残留。
    恢复失败只记日志，账本保持与磁盘一致。返回是否改动了报告。
    """
    current = report_draft(parent_thread_id, worker_id)
    if current is None or (snapshot is not None and current.content == snapshot.content):
        return False
    try:
        if snapshot is None:
            await _proxy().subagent_report_delete(thread_id=parent_thread_id, worker_id=worker_id)
        else:
            await _proxy().subagent_report_write(
                thread_id=parent_thread_id, worker_id=worker_id, content=snapshot.content, mode=REPORT_MODE_REPLACE
            )
    except Exception as error:
        logger.warning("report rollback failed: %s", type(error).__name__)
        return False
    if snapshot is None:
        pop_report_draft(parent_thread_id, worker_id)
    else:
        _store_draft(parent_thread_id, worker_id, snapshot)
    return True


def normalize_chunk(markdown: str) -> str:
    """统一换行并保证以换行结尾，追加的段落不会和上一段粘在同一行。"""
    text = markdown.replace("\r\n", "\n").replace("\r", "\n")
    return text if text.endswith("\n") else f"{text}\n"


class WriteReportInput(BaseModel):
    markdown: str = Field(description="Markdown content to write into the report.")
    mode: Literal["append", "replace"] = Field(
        default=REPORT_MODE_APPEND,
        description="append = add to the end of the report (default; can write in several calls); "
        "replace = overwrite the whole report with this content.",
    )


def _run_identity(config: RunnableConfig | None) -> tuple[str, str]:
    """(父对话, 报告归属的 worker)：续跑的一轮写回实例第一轮的那份报告。"""
    meta = (config or {}).get("metadata") or {}
    owner = meta.get(META_SUBAGENT_REPORT_ID) or meta.get(META_WORKER_ID) or ""
    return str(meta.get(METADATA_PARENT_THREAD_ID) or ""), str(owner)


async def _write_report(
    markdown: str,
    mode: str = REPORT_MODE_APPEND,
    config: RunnableConfig = None,  # type: ignore[assignment]
) -> str:
    parent_thread_id, worker_id = _run_identity(config)
    if not parent_thread_id or not worker_id:
        return "Error: write_report 只能在研究子代理里使用，当前缺少父对话或子代理 ID。"
    if not markdown.strip():
        return "Error: write_report 需要非空的 markdown。"
    chunk = normalize_chunk(markdown)
    try:
        result = await _proxy().subagent_report_write(
            thread_id=parent_thread_id, worker_id=worker_id, content=chunk, mode=mode
        )
    except Exception as error:
        logger.warning("write_report failed: %s", type(error).__name__)
        return f"Error: 报告写入失败：{error}"
    previous = report_draft(parent_thread_id, worker_id)
    base = previous.content if previous is not None and mode != REPORT_MODE_REPLACE else ""
    content = base + chunk
    _store_draft(parent_thread_id, worker_id, ReportDraft(path=str(result.get("path") or ""), content=content))
    lines = content.count("\n")
    action = "覆盖" if mode == REPORT_MODE_REPLACE else "追加"
    return f"报告已{action}写入：共 {lines} 行、{result.get('bytes', len(content.encode()))} 字节。"


write_report = StructuredTool.from_function(
    coroutine=_write_report,
    name=WRITE_REPORT_TOOL_NAME,
    description=(
        "Write your research conclusion into your own Markdown report (the system picks the location; you need not and cannot set a path). "
        "The report can be long; organize it as conclusion → evidence (file path + line number + excerpt) → files involved → open questions, "
        "with # / ## headings; the main Agent reads it section by section from the heading outline. "
        "mode=append appends (can write in several calls); mode=replace overwrites the whole report. "
        f"After writing, still call report_result with a conclusion summary of at most {DOCUMENT_SUMMARY_MAX_CHARS} characters."
    ),
    args_schema=WriteReportInput,
)

#: 只挂给 ``deliver=document`` 的研究子代理。
ALL_WRITE_REPORT_TOOLS = [write_report]

__all__ = [
    "ALL_WRITE_REPORT_TOOLS",
    "REPORT_MODE_REPLACE",
    "ReportDraft",
    "normalize_chunk",
    "pop_report_draft",
    "report_draft",
    "restore_report",
    "write_report",
]
