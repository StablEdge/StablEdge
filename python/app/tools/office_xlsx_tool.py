"""XLSX 写入：统一 office 工具 apply_changes(kind="xlsx") 的落地实现（经 Host/office-worker）。

不单独注册为模型工具；只由 `office_tool._dispatch_office` 调用。写前基线、版本记录、
定位失败的错误码都在宿主 `/secure/office/xlsx/save` 一侧处理，这里只做 payload 形状校验，
并按能力位（附录 A.8）拦下当前保存路径还做不了的 op。
"""

from __future__ import annotations

import json
from typing import Any

from app.config import config
from app.office_xlsx.capabilities import (
    current_xlsx_capabilities,
    ensure_xlsx_capabilities,
    schedule_xlsx_capabilities_probe,
)
from app.office_xlsx.constants import (
    OFFICE_XLSX_DOC_KIND,
    XLSX_CAPS_TIMEOUT_SECONDS,
    XLSX_ERROR_PREFIX,
    XLSX_OP_KINDS,
)
from app.runtime.context import current_thread_id
from app.security_proxy import RustSecurityProxy


def _proxy() -> RustSecurityProxy:
    return RustSecurityProxy(config.rust_security_url)


async def _fetch_caps() -> Any:
    return await _proxy().office_xlsx_capabilities()


def probe_xlsx_caps_in_background() -> bool:
    """对话热路径用：不等，没问到时在后台问一次（单飞、失败退避）。"""
    return schedule_xlsx_capabilities_probe(_fetch_caps, XLSX_CAPS_TIMEOUT_SECONDS)


async def refresh_xlsx_caps() -> None:
    """真要写 xlsx 时用：等在跑的探测，或不在退避期就当场问一次；问不到按保守值。"""
    await ensure_xlsx_capabilities(_fetch_caps, XLSX_CAPS_TIMEOUT_SECONDS)


def validate_xlsx_change_set(change_set: dict[str, Any]) -> dict[str, Any]:
    """补齐 doc_kind 并拒绝空批次、未知 op 或能力位里没有的 op，避免整批到宿主才失败。"""
    ops = change_set.get("ops")
    if not isinstance(ops, list) or not ops:
        raise ValueError("change_set.ops must be a non-empty list")
    available = current_xlsx_capabilities().ops
    for index, op in enumerate(ops):
        kind = op.get("kind") if isinstance(op, dict) else None
        if kind not in XLSX_OP_KINDS:
            raise ValueError(f"ops[{index}].kind must be one of {sorted(available)}, got {kind!r}")
        if kind not in available:
            raise ValueError(
                f"[OFFICE_OP_UNSUPPORTED] ops[{index}]: {kind} is not available in this build yet; "
                f"use one of {sorted(available)}"
            )
    doc_kind = change_set.get("doc_kind", OFFICE_XLSX_DOC_KIND)
    if doc_kind != OFFICE_XLSX_DOC_KIND:
        raise ValueError(f"change_set.doc_kind must be {OFFICE_XLSX_DOC_KIND!r}, got {doc_kind!r}")
    return {**change_set, "doc_kind": OFFICE_XLSX_DOC_KIND}


async def apply_xlsx_changes(path: str, change_set: dict[str, Any], action_name: str) -> str:
    """应用 xlsx ChangeSet；失败返回带宿主错误码的错误文本（如 `[OFFICE_SHEET_NOT_FOUND] …`），不抛出。"""
    try:
        await refresh_xlsx_caps()
        payload = validate_xlsx_change_set(change_set)
        result = await _proxy().office_xlsx_apply(
            path,
            payload,
            thread_id=current_thread_id.get(),
            action_name=action_name,
        )
        return json.dumps(result, ensure_ascii=False)
    except Exception as exc:
        return f"{XLSX_ERROR_PREFIX}: {exc}"
