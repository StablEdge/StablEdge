from __future__ import annotations

import json
import re

from app.recall.generated_memory_contract import (
    MEMORY_DEEP_MAX_CHARS,
    MEMORY_EXPERIENCE_MAX_CHARS,
    MEMORY_TITLE_MAX_CHARS,
)
from app.tools.memory_error_constants import (
    MEMORY_APPROVAL_INVALID,
    MEMORY_APPROVAL_INVALID_MESSAGE,
    MEMORY_ERROR_FIELD_CURRENT_PREVIEW,
    MEMORY_ERROR_FIELD_CURRENT_REVISION,
    MEMORY_ERROR_FIELD_EXPECTED_REVISION,
    MEMORY_ERROR_FIELD_MEMORY_ID,
    MEMORY_HOST_BUSY,
    MEMORY_HOST_BUSY_MESSAGE,
    MEMORY_HOST_TIMEOUT,
    MEMORY_HOST_TIMEOUT_MESSAGE,
    MEMORY_PROJECT_UNAVAILABLE,
    MEMORY_PROJECT_UNAVAILABLE_MESSAGE,
    MEMORY_REVISION_CONFLICT_MESSAGE,
    THREAD_BUDGET_CODE,
)

MEMORY_DOMAIN = "memory"
MEMORY_SCOPE_MISMATCH = "MEMORY_SCOPE_MISMATCH"
MEMORY_REVISION_REQUIRED = "MEMORY_REVISION_REQUIRED"
MEMORY_REVISION_CONFLICT = "MEMORY_REVISION_CONFLICT"
# 宿主冲突详情的固定写法 `MEMORY_REVISION_CONFLICT: actual revision is <n>`（routes/memory.rs、memory/thread.rs）。
_ACTUAL_REVISION_RE = re.compile(rf"{MEMORY_REVISION_CONFLICT}\b.*?actual revision is (\d+)", re.S)

_CODE_RE = re.compile(r"\b((?:RULE_PROPOSAL|MEMORY)_[A-Z0-9_]+)\b")
PUBLIC_ERROR_FALLBACK_MESSAGE = "操作未完成，请稍后重试；若持续失败请联系负责人。"
_PUBLIC_RE = re.compile(r"^Error: (?:RULE_PROPOSAL|MEMORY)_[A-Z0-9_]+: .* \(retryable=(?:true|false)\)$", re.S)

_MESSAGES = {
    "RULE_PROPOSAL_NOT_FOUND": "规则提案不存在或已失效，请重新生成预览。",
    "RULE_PROPOSAL_STALE": "规则文件已发生变化，请读取最新规则后重新生成提案。",
    "RULE_PROPOSAL_ALREADY_DECIDED": "该规则提案已有终态，请勿重复提交。",
    "RULE_PROPOSAL_SCOPE_INVALID": "规则提案目标或会话范围无效，请检查参数。",
    "RULE_PROPOSAL_RECEIPT_INVALID": "审批凭据无效或已失效，请重新发起审批。",
    "RULE_PROPOSAL_RECEIPT_REPLAYED": "审批凭据已使用，请重新发起提案。",
    "RULE_PROPOSAL_STORAGE_UNAVAILABLE": "规则提案存储暂不可用，请稍后重试。",
    "RULE_PROPOSAL_APPLY_FAILED": "规则写入失败且未生效，请刷新规则后重试。",
    "MEMORY_QUERY_INVALID": "检索词不符合长度或词数限制，请缩短查询后重试。",
    "MEMORY_TAGS_INVALID": "记忆标签不符合限制，请检查标签。",
    "MEMORY_PROJECT_REQUIRED": "项目记忆需要有效的项目工作区。",
    MEMORY_PROJECT_UNAVAILABLE: MEMORY_PROJECT_UNAVAILABLE_MESSAGE,
    "MEMORY_STORAGE_UNAVAILABLE": "记忆存储暂不可用，请稍后重试。",
    "MEMORY_DATA_INVALID": "记忆数据格式无效，请检查输入。",
    "MEMORY_INTERNAL_TASK_FAILED": "记忆服务内部任务失败，请稍后重试。",
    "MEMORY_KIND_INVALID": "kind 只能是 deep（深刻记忆）或 experience（经验记忆）。",
    "MEMORY_DEEP_TOO_LONG": f"深刻记忆超过 {MEMORY_DEEP_MAX_CHARS} 字：压缩成一句话，或改存为经验记忆。",
    "MEMORY_DEEP_BUDGET_EXCEEDED": "该范围的深刻记忆额度已满：先合并或删除已有深刻记忆，或改存为经验记忆。",
    "MEMORY_EXPERIENCE_TOO_LONG": f"经验记忆正文超过 {MEMORY_EXPERIENCE_MAX_CHARS} 字：精简或拆成多条。",
    "MEMORY_TITLE_REQUIRED": f"经验记忆需要标题（不超过 {MEMORY_TITLE_MAX_CHARS} 字），用于目录和检索。",
    "MEMORY_TITLE_TOO_LONG": f"标题超过 {MEMORY_TITLE_MAX_CHARS} 字，请缩短。",
    "MEMORY_SHORT_ID_AMBIGUOUS": "短编号匹配到多条记忆，请改用完整编号。",
    "MEMORY_REVISION_CONFLICT": "这条记忆已被修改：按当前修订号重新读取后再改。",
    # 以下两个由 sidecar 工具层判定（memory_preflight.py），实际回执用带参数的文案与结构化字段。
    MEMORY_SCOPE_MISMATCH: "传入的 scope 与条目实际所属范围不一致：去掉 scope 或改成条目所属范围。",
    MEMORY_REVISION_REQUIRED: "缺少 expected_revision：带上条目当前修订号后重试。",
    "MEMORY_THREAD_REQUIRED": "会话级记忆需要当前对话的上下文。",
    "MEMORY_THREAD_UNKNOWN": "当前对话还没有保存，暂时不能写会话级记忆。",
    "MEMORY_THREAD_TEXT_INVALID": "会话级记忆的内容不能为空。",
    THREAD_BUDGET_CODE: "本对话记忆已满：先合并或删除已完成任务的条目再写。",
    MEMORY_HOST_BUSY: MEMORY_HOST_BUSY_MESSAGE,
    MEMORY_HOST_TIMEOUT: MEMORY_HOST_TIMEOUT_MESSAGE,
    MEMORY_APPROVAL_INVALID: MEMORY_APPROVAL_INVALID_MESSAGE,
}

_NON_RETRYABLE = {
    "RULE_PROPOSAL_ALREADY_DECIDED",
    "RULE_PROPOSAL_SCOPE_INVALID",
    "RULE_PROPOSAL_RECEIPT_INVALID",
    "RULE_PROPOSAL_RECEIPT_REPLAYED",
    "MEMORY_QUERY_INVALID",
    "MEMORY_TAGS_INVALID",
    "MEMORY_PROJECT_REQUIRED",
    MEMORY_PROJECT_UNAVAILABLE,
    "MEMORY_DATA_INVALID",
    "MEMORY_KIND_INVALID",
    "MEMORY_DEEP_TOO_LONG",
    "MEMORY_DEEP_BUDGET_EXCEEDED",
    "MEMORY_EXPERIENCE_TOO_LONG",
    "MEMORY_TITLE_REQUIRED",
    "MEMORY_TITLE_TOO_LONG",
    "MEMORY_SHORT_ID_AMBIGUOUS",
    "MEMORY_THREAD_REQUIRED",
    "MEMORY_THREAD_UNKNOWN",
    "MEMORY_THREAD_TEXT_INVALID",
    THREAD_BUDGET_CODE,
    MEMORY_SCOPE_MISMATCH,
    MEMORY_APPROVAL_INVALID,
}

# 这些代码的 Rust 详情只含用量计数、候选编号或当前修订号，模型据此才能调整写法。
_DETAIL_CODES = {
    "MEMORY_DEEP_BUDGET_EXCEEDED",
    "MEMORY_SHORT_ID_AMBIGUOUS",
    THREAD_BUDGET_CODE,
    "MEMORY_REVISION_CONFLICT",
}


def _detail(code: str, raw: str) -> str:
    match = re.search(rf"{code}:\s*([^\"\\\n]+)", raw)
    return match.group(1).strip() if match else ""


def error_code(raw: str) -> str | None:
    """取出宿主错误里的稳定代码（``RULE_PROPOSAL_*`` / ``MEMORY_*``）；没有时返回 None。"""
    match = _CODE_RE.search(raw)
    return match.group(1) if match else None


def is_expected_rejection(raw: str) -> bool:
    """宿主按业务规则做出的确定性拒绝（不可重试代码，如全局对话读项目记忆）：属正常结果，不按 ERROR 记日志。

    存储故障、内部任务失败、未知错误都是可重试或无代码，仍按错误处理。
    """
    code = error_code(raw)
    return code is not None and code in _NON_RETRYABLE


def structured_tool_error(code: str, message: str, fields: dict[str, str | int]) -> str:
    """公开错误文案加一行 JSON：首行与 ``public_tool_error`` 同形，第二行给模型可直接取用的字段。"""
    retryable = code not in _NON_RETRYABLE
    head = f"Error: {code}: {message} (retryable={str(retryable).lower()})"
    detail = json.dumps({"error": {"code": code, "retryable": retryable, **fields}}, ensure_ascii=False)
    return f"{head}\n{detail}"


def conflict_revision(error: Exception) -> int | None:
    """宿主修订号冲突里的当前修订号；不是冲突时返回 None。"""
    match = _ACTUAL_REVISION_RE.search(str(error))
    return int(match.group(1)) if match else None


def memory_write_error(error: Exception, memory_id: str, expected_revision: int, current_preview: str = "") -> str:
    """update / forget 失败的回执：修订号冲突附当前修订号（文案 + 字段），调用方读到现状时另附
    ``current_preview``（已脱敏、截短）；其余错误走公开错误收敛。"""
    match = _ACTUAL_REVISION_RE.search(str(error))
    if match is None:
        return public_tool_error(MEMORY_DOMAIN, error)
    current_revision = int(match.group(1))
    message = MEMORY_REVISION_CONFLICT_MESSAGE.format(
        expected_revision=expected_revision, current_revision=current_revision
    )
    fields: dict[str, str | int] = {
        MEMORY_ERROR_FIELD_MEMORY_ID: memory_id,
        MEMORY_ERROR_FIELD_EXPECTED_REVISION: expected_revision,
        MEMORY_ERROR_FIELD_CURRENT_REVISION: current_revision,
    }
    if current_preview:
        fields[MEMORY_ERROR_FIELD_CURRENT_PREVIEW] = current_preview
    return structured_tool_error(MEMORY_REVISION_CONFLICT, message, fields)


def public_tool_error(domain: str, error: Exception) -> str:
    """将内部异常收敛为稳定代码；原始异常只应写入调用方日志。"""
    raw = str(error)
    if _PUBLIC_RE.match(raw):
        return raw
    fallback = "RULE_PROPOSAL_INTERNAL_ERROR" if domain == "rule_proposal" else "MEMORY_INTERNAL_ERROR"
    code = error_code(raw) or fallback
    message = _MESSAGES.get(code, PUBLIC_ERROR_FALLBACK_MESSAGE)
    if code in _DETAIL_CODES and (detail := _detail(code, raw)):
        message = f"{message}（{detail}）"
    retryable = code not in _NON_RETRYABLE
    return f"Error: {code}: {message} (retryable={str(retryable).lower()})"
