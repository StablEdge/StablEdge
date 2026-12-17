"""Skill 安装审批被宿主拒绝时给模型的回执：按错误码 / ``decide()`` 原因码映射处置提示。

宿主（`security/approval_ticket`）只回 ``{code, message, retryable, reason}``；只给码的话，模型往往
换个参数再提交一次，结果还是被拒。这里把每种原因翻成「为什么、该怎么办、要不要重试」，
所有审批拒绝都不可重试（宿主 ``retryable=false``）。用户可见文案的 i18n 键随回执下发
（``skills`` 命名空间，zh-CN 为基准），给模型的提示文本是这里的常量。

错误码与原因码的真相源：`src-tauri/src/security/approval_ticket/{codes,decide}.rs`，
登记册见 `docs/error-codes.md` §30.1。
"""

from __future__ import annotations

import json
from typing import Any

import httpx

APPROVAL_CODE_PREFIX = "SKILL_INSTALL_APPROVAL_"

CODE_MISSING = "SKILL_INSTALL_APPROVAL_MISSING"
CODE_INVALID = "SKILL_INSTALL_APPROVAL_INVALID"
CODE_FIELD_REQUIRED = "SKILL_INSTALL_APPROVAL_FIELD_REQUIRED"
CODE_SCOPE_MISMATCH = "SKILL_INSTALL_APPROVAL_SCOPE_MISMATCH"
CODE_DUPLICATE = "SKILL_INSTALL_APPROVAL_DUPLICATE"
CODE_PENDING = "SKILL_INSTALL_APPROVAL_PENDING"
CODE_DENIED = "SKILL_INSTALL_APPROVAL_DENIED"
CODE_REPLAYED = "SKILL_INSTALL_APPROVAL_REPLAYED"
CODE_EXPIRED = "SKILL_INSTALL_APPROVAL_EXPIRED"
CODE_THREAD_MISMATCH = "SKILL_INSTALL_APPROVAL_THREAD_MISMATCH"
CODE_TOKEN_MISMATCH = "SKILL_INSTALL_APPROVAL_TOKEN_MISMATCH"
CODE_CANDIDATES_MISMATCH = "SKILL_INSTALL_APPROVAL_CANDIDATES_MISMATCH"
CODE_PREVIEW_MISSING = "SKILL_INSTALL_APPROVAL_PREVIEW_MISSING"

# `decide()` 的 ApprovalReason::as_str。
REASON_FORCED_CONFIRM_PREREQUISITES = "forced_confirm_prerequisites"
REASON_FORCED_CONFIRM_ADMIN = "forced_confirm_admin"
REASON_STATE_UNKNOWN = "state_unknown"
REASON_TURN_MISMATCH = "turn_mismatch"
REASON_SAFETY_ON = "safety_on"
REASON_PROFILE_INSUFFICIENT = "profile_insufficient"
REASON_EXTERNAL_SESSION = "external_session"

I18N_NAMESPACE = "skills"
I18N_CODE_KEY_TEMPLATE = "install.errorCode.{code}"
I18N_REASON_KEY_TEMPLATE = "install.approvalReason.{reason}"

FIELD_REASON = "reason"
FIELD_HINT = "hint"
FIELD_I18N = "i18n"

_NO_RETRY = "不要重试本次提交（原样或改参数重试都会被同样拒绝）。"

REASON_HINTS: dict[str, str] = {
    REASON_PROFILE_INSUFFICIENT: (
        "本任务是无人值守运行，且权限档不够，安装 Skill 需要用户在场确认。"
        f"{_NO_RETRY}"
        "出路只有两条：等用户在场时由用户确认安装；或者请用户把本任务的无人值守权限档调到 full，"
        "或在工具白名单里加入 skill_install 后再运行。请向用户说明原因，然后结束这次安装尝试。"
    ),
    REASON_FORCED_CONFIRM_PREREQUISITES: (
        "该 Skill 会安装前置依赖，宿主强制要求用户逐次确认，免确认设置对它不生效。"
        f"{_NO_RETRY}需要安装时重新 preview，由用户在确认卡上批准。"
    ),
    REASON_FORCED_CONFIRM_ADMIN: (
        "该 Skill 安装需要管理员权限，宿主强制要求用户逐次确认，免确认设置对它不生效。"
        f"{_NO_RETRY}需要安装时重新 preview，由用户在确认卡上批准。"
    ),
    REASON_STATE_UNKNOWN: (
        "宿主无法确认本轮的确认设置（对话轮次未登记或已结束），按需要用户确认处理。"
        f"{_NO_RETRY}请在用户在场的对话轮次里重新 preview，经用户确认后再提交。"
    ),
    REASON_TURN_MISMATCH: (
        "这次提交所属的对话轮次与宿主登记的当前轮次不一致（上一轮可能已结束）。"
        f"{_NO_RETRY}请在当前轮次重新 preview，经用户确认后再提交。"
    ),
    REASON_SAFETY_ON: (
        "安全确认已开启，安装需要用户在确认卡上批准，而这次提交没有可用的批准。"
        f"{_NO_RETRY}请重新 preview 后再提交，并等待用户确认。"
    ),
    REASON_EXTERNAL_SESSION: (
        "这次安装来自外部任务会话（或宿主无法确认会话来源），宿主要求用户逐次确认，"
        "安全确认关闭、始终允许、无人值守 full 或白名单都不生效。"
        f"{_NO_RETRY}需要安装时重新 preview，由用户在确认卡上批准。"
    ),
}

# 票据本身出了问题时按错误码给提示（优先于原因码）；`MISSING` 不在此表，按原因码说明。
CODE_HINTS: dict[str, str] = {
    CODE_DENIED: f"用户已拒绝本次安装。{_NO_RETRY}如果确实需要，先向用户说明理由，由用户决定。",
    CODE_PENDING: f"用户还没有对确认卡作答。{_NO_RETRY}",
    CODE_REPLAYED: (
        f"这次批准已经用过或已作废，每次批准只对一次提交有效。{_NO_RETRY}确需安装时重新 preview，由用户再次确认。"
    ),
    CODE_EXPIRED: f"批准已过期。{_NO_RETRY}确需安装时重新 preview，由用户再次确认。",
    CODE_THREAD_MISMATCH: (f"提交的对话与用户批准时不同，批准已作废。{_NO_RETRY}请在原对话里重新 preview 并确认。"),
    CODE_TOKEN_MISMATCH: (
        f"提交的 preview_token 与用户批准时不同，批准已作废。{_NO_RETRY}请重新 preview，让用户确认实际要装的内容。"
    ),
    CODE_CANDIDATES_MISMATCH: (
        f"提交的候选与用户批准时看到的不一致，批准已作废。{_NO_RETRY}请重新 preview，让用户确认实际要装的内容。"
    ),
    CODE_PREVIEW_MISSING: (
        "宿主找不到对应的预览或候选（可能已过期，或候选 id / 哈希写错）。"
        "请重新 preview，并原样使用返回的 preview_token、candidate_id、candidate_hash 提交。"
    ),
    CODE_INVALID: (
        "审批登记参数不对：单个候选要同时给 candidate_id 和 candidate_hash，批量只给 candidate_ids。"
        "按要求修正参数后再提交。"
    ),
    CODE_DUPLICATE: f"这次调用的审批已经登记过。{_NO_RETRY}",
    CODE_FIELD_REQUIRED: "审批登记缺少 preview_token 或对话信息。请先 preview，再原样带上返回的 preview_token 提交。",
    CODE_SCOPE_MISMATCH: f"审批编号与当前对话不匹配，宿主拒绝登记。{_NO_RETRY}请向用户说明情况。",
}

FALLBACK_HINT = f"宿主拒绝了这次安装，需要用户确认。{_NO_RETRY}请向用户说明情况。"
REGISTER_UNAVAILABLE_MESSAGE = "Error: 无法向宿主登记安装审批，本次安装未执行；请稍后再试。"


def approval_hint(code: str, reason: str | None) -> str:
    """错误码优先、原因码其次的处置提示。"""
    if code in CODE_HINTS:
        return CODE_HINTS[code]
    return REASON_HINTS.get(reason or "", FALLBACK_HINT)


def gateway_rejection(error: BaseException) -> tuple[str, str | None] | None:
    """从网关错误里取 ``(code, reason)``；不是审批拒绝时返回 None。"""
    if not isinstance(error, httpx.HTTPStatusError):
        return None
    try:
        body: Any = error.response.json()
    except ValueError:
        return None
    code = body.get("code") if isinstance(body, dict) else None
    if not isinstance(code, str) or not code.startswith(APPROVAL_CODE_PREFIX):
        return None
    reason = body.get(FIELD_REASON)
    return code, reason if isinstance(reason, str) and reason else None


def approval_receipt(code: str, reason: str | None) -> str:
    """给模型的回执：首行与 `public_errors.structured_tool_error` 同形，第二行是结构化字段。"""
    hint = approval_hint(code, reason)
    i18n: dict[str, str] = {"ns": I18N_NAMESPACE, "code": I18N_CODE_KEY_TEMPLATE.format(code=code)}
    if reason:
        i18n[FIELD_REASON] = I18N_REASON_KEY_TEMPLATE.format(reason=reason)
    fields: dict[str, Any] = {"code": code, "retryable": False, FIELD_HINT: hint, FIELD_I18N: i18n}
    if reason:
        fields[FIELD_REASON] = reason
    head = f"Error: {code}: {hint} (retryable=false)"
    return f"{head}\n{json.dumps({'error': fields}, ensure_ascii=False)}"


def rejection_receipt(error: BaseException) -> str | None:
    """审批拒绝转成回执；其余错误返回 None，由调用方按原路径处理。"""
    rejection = gateway_rejection(error)
    return approval_receipt(*rejection) if rejection else None
