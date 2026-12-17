"""每次 cache boundary 决策一条结构化日志，跨仓定位 DAB 409 用。

只记 hash 与数字：会话 ID 记不可逆短摘要，指纹只留 ``sha256:`` 之后的前若干位，原因是代码里的
固定原因码；不记 system / 工具 / 历史正文，也不记账号或 token。epoch 前进一格时另有一条 debug，
会话 ID 记原值，便于和提交降级 / 追赶日志（同样记 thread_id）对上。
"""

from __future__ import annotations

import json
import logging
from typing import TYPE_CHECKING, Any

from app.logging_redaction import log_digest

from .cache_boundary_constants import (
    BOUNDARY_LOG_CONVERSATION,
    BOUNDARY_LOG_CURRENT_EPOCH,
    BOUNDARY_LOG_CURRENT_STRUCTURE,
    BOUNDARY_LOG_CURRENT_SYSTEM,
    BOUNDARY_LOG_CURRENT_TOOLS,
    BOUNDARY_LOG_EPOCH_BUMP_EVENT,
    BOUNDARY_LOG_EVENT,
    BOUNDARY_LOG_FINGERPRINT_CHARS,
    BOUNDARY_LOG_LEGACY,
    BOUNDARY_LOG_PREVIOUS_EPOCH,
    BOUNDARY_LOG_PREVIOUS_STRUCTURE,
    BOUNDARY_LOG_PREVIOUS_SYSTEM,
    BOUNDARY_LOG_PREVIOUS_TOOLS,
    BOUNDARY_LOG_REASONS,
    BOUNDARY_LOG_STATE_MISSING,
    FINGERPRINT_PREFIX,
)

if TYPE_CHECKING:
    from .cache_boundary import CacheDecision, CacheSnapshot

logger = logging.getLogger(__name__)


def short_fingerprint(value: str) -> str:
    """``sha256:<hex>`` 取前缀之后的前若干位；空值记空串（表示没有上一份）。"""
    text = str(value or "")
    if text.startswith(FINGERPRINT_PREFIX):
        text = text[len(FINGERPRINT_PREFIX) :]
    return text[:BOUNDARY_LOG_FINGERPRINT_CHARS]


def boundary_log_fields(
    decision: CacheDecision,
    previous: CacheSnapshot | None,
    previous_structure_fingerprint: str,
) -> dict[str, Any]:
    """组装日志字段。previous 为空时：带旧结构指纹走 legacy 分支，连它也没有即状态缺失。"""
    current = decision.cache_snapshot
    previous_structure = previous.structure_fingerprint if previous is not None else previous_structure_fingerprint
    return {
        BOUNDARY_LOG_CONVERSATION: log_digest(decision.namespace),
        BOUNDARY_LOG_REASONS: list(decision.boundary_reasons),
        BOUNDARY_LOG_PREVIOUS_EPOCH: decision.previous_epoch,
        BOUNDARY_LOG_CURRENT_EPOCH: decision.final_epoch,
        BOUNDARY_LOG_PREVIOUS_SYSTEM: short_fingerprint(previous.system_fingerprint if previous else ""),
        BOUNDARY_LOG_CURRENT_SYSTEM: short_fingerprint(current.system_fingerprint),
        BOUNDARY_LOG_PREVIOUS_TOOLS: short_fingerprint(previous.tools_fingerprint if previous else ""),
        BOUNDARY_LOG_CURRENT_TOOLS: short_fingerprint(current.tools_fingerprint),
        BOUNDARY_LOG_PREVIOUS_STRUCTURE: short_fingerprint(previous_structure),
        BOUNDARY_LOG_CURRENT_STRUCTURE: short_fingerprint(current.structure_fingerprint),
        BOUNDARY_LOG_LEGACY: previous is None and bool(previous_structure_fingerprint),
        BOUNDARY_LOG_STATE_MISSING: previous is None and not previous_structure_fingerprint,
    }


def log_boundary_decision(
    decision: CacheDecision,
    previous: CacheSnapshot | None,
    previous_structure_fingerprint: str,
) -> None:
    """``cache_boundary_decision {...}``：一行 JSON，键名见 ``cache_boundary_constants.BOUNDARY_LOG_*``。"""
    fields = boundary_log_fields(decision, previous, previous_structure_fingerprint)
    logger.info("%s %s", BOUNDARY_LOG_EVENT, json.dumps(fields, ensure_ascii=True, sort_keys=True))
    if decision.final_epoch > decision.previous_epoch:
        # 跨日志对 Host CAS 409 用：原因码说明是哪个结构指纹变了、历史重写还是前缀漂移；只有固定码与数字。
        logger.debug(
            "%s thread=%s reasons=%s previous_epoch=%s final_epoch=%s preflight=%s",
            BOUNDARY_LOG_EPOCH_BUMP_EVENT,
            decision.namespace,
            ",".join(decision.boundary_reasons),
            decision.previous_epoch,
            decision.final_epoch,
            not decision.epoch_incremented,
        )
