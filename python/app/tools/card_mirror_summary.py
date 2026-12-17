"""卡片镜像的识别、摘要与结局映射（方案 §5.1、§8 隐私白名单）：纯函数，不发请求。

只读白名单字段（`card_mirror_constants.QUESTION_FIELD_*` / `MCP_FIELD_*` 等），不读作答正文、备注与参数值；
作答只取确认标记映射成结局。卡片模块（`ask_user_tool`、`secret_env_remote`）与确认门（`tool_permissions`、
`file_approval`）都 import 本包的镜像入口，这里对它们一律在函数里延迟 import，免得成环。
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass, field
from functools import cache
from pathlib import PureWindowsPath
from typing import Any

from app.agent import team_hooks
from app.install_approval.constants import APPROVAL_KIND_ABILITY_INSTALL
from app.mcp.constants import APPROVAL_KIND_MCP_TOOL
from app.tools import ack_unsupported
from app.tools.card_mirror_constants import (
    ACTION_NAME_SUMMARY_MAX_CHARS,
    CARD_KIND_CREDENTIAL,
    CARD_KIND_LOGIN_STATE,
    CARD_KIND_PLUGIN_ACTIVATION,
    CARD_KIND_SECRET_ENV,
    CARD_KIND_SHARE,
    EVENT_FIELD_KIND,
    FILE_FIELD_PATH,
    INSTALL_FIELD_ITEMS,
    INSTALL_FIELD_NAME,
    INSTALL_FIELD_SUBJECT,
    INSTALL_SUMMARY_MAX_ITEMS,
    INSTALL_SUMMARY_MORE_TEMPLATE,
    LOGIN_STATE_QUESTION_ID,
    MCP_EVENT_FIELD,
    MCP_FIELD_SERVER,
    MCP_FIELD_TOOL,
    MIRROR_SUMMARY_MAX_CHARS,
    MIRROR_TITLE_MAX_CHARS,
    OUTCOME_ANSWERED,
    OUTCOME_APPROVED,
    OUTCOME_REJECTED,
    OUTCOME_SAVED,
    PLUGIN_FIELD_METHOD,
    PLUGIN_FIELD_WORKER_ID,
    QUESTION_FIELD_DOMAIN,
    QUESTION_FIELD_HOST,
    QUESTION_FIELD_ID,
    QUESTION_FIELD_INPUT_KIND,
    QUESTION_FIELD_NAMES,
    QUESTION_FIELD_PLUGIN_NAME,
    QUESTION_FIELD_SITE,
    SUMMARY_LIST_SEPARATOR,
    SUMMARY_NAME_SEPARATOR,
    SUMMARY_PART_SEPARATOR,
    SUMMARY_TARGET_JOINER,
    VOID_REASON_CARD_TIMEOUT,
    VOID_REASON_FRONTEND_UNSUPPORTED,
)
from app.tools.issue_dispatch_constants import (
    INPUT_KIND_TASK_DISPATCH_CONFIRM,
    TASK_DISPATCH_CANCELLED,
    TASK_DISPATCHED,
)
from app.tools.issue_inbox_cards import mirror_summary as task_action_summary
from app.tools.issue_inbox_constants import (
    INPUT_KIND_TASK_ACTION_CONFIRM,
    TASK_ACTION_CANCELLED,
    TASK_ACTION_DONE,
    TASK_ACTION_FAILED,
)
from app.tools.plugin_worker_constants import INPUT_KIND_PLUGIN_ACTIVATION, PLUGIN_ACTIVATED, PLUGIN_GRANT_OPENED

#: 结算结局：`(outcome, void_reason)`，恰有一项非空。
Settlement = tuple[str | None, str | None]

#: 作答里没有认得的确认标记时的结局：缺省记 `answered`；接入卡只有「接入」「去设置授权」两种积极结局，
#: 其余（含「暂不接入」）一律记拒绝，与 `plugin_activation_card.request_plugin_activation` 的分支一致。
_UNMARKED_OUTCOME: Mapping[str, str] = {CARD_KIND_PLUGIN_ACTIVATION: OUTCOME_REJECTED}


@dataclass(frozen=True)
class CardSpec:
    """一张特殊提问卡的镜像要素；``markers`` 把卡上的确认标记映射成结局，标记外的作答记 `answered`。"""

    card_kind: str
    title: str
    summary: str
    markers: Mapping[str, str] = field(default_factory=dict)
    #: 作答里没有 ``markers`` 里的标记时记的结局。
    unmarked: str = OUTCOME_ANSWERED


def clip(value: Any, limit: int) -> str:
    """压成单行再截断；非字符串按空处理。"""
    return " ".join(value.split())[:limit] if isinstance(value, str) else ""


def _join(parts: list[str], separator: str) -> str:
    return separator.join(part for part in parts if part)


def _texts(value: Any) -> list[str]:
    return [clip(item, MIRROR_SUMMARY_MAX_CHARS) for item in value] if isinstance(value, list) else []


def _pair(first: Any, second: Any) -> str:
    parts = [clip(first, MIRROR_SUMMARY_MAX_CHARS), clip(second, MIRROR_SUMMARY_MAX_CHARS)]
    return clip(_join(parts, SUMMARY_TARGET_JOINER), MIRROR_SUMMARY_MAX_CHARS)


def _install_summary(inputs: Mapping[str, Any]) -> str:
    """安装审批卡：「subject · 名1、名2」，超过 ``INSTALL_SUMMARY_MAX_ITEMS`` 个时尾部注「等 N 项」（N 为总数）。

    条目只取 ``name``；命令、参数、环境变量、来源与风险码一律不读。名字间用顿号（``SUMMARY_NAME_SEPARATOR``）。
    """
    items = inputs.get(INSTALL_FIELD_ITEMS)
    entries = items if isinstance(items, list) else []
    names = [
        name
        for item in entries
        if isinstance(item, Mapping) and (name := clip(item.get(INSTALL_FIELD_NAME), MIRROR_SUMMARY_MAX_CHARS))
    ]
    listed = _join(names[:INSTALL_SUMMARY_MAX_ITEMS], SUMMARY_NAME_SEPARATOR)
    if len(names) > INSTALL_SUMMARY_MAX_ITEMS:
        listed = INSTALL_SUMMARY_MORE_TEMPLATE.format(names=listed, total=len(names))
    subject = clip(inputs.get(INSTALL_FIELD_SUBJECT), MIRROR_SUMMARY_MAX_CHARS)
    return clip(_join([subject, listed], SUMMARY_PART_SEPARATOR), MIRROR_SUMMARY_MAX_CHARS)


def confirm_summary(tool_name: str, tool_input: Any, event_extra: Mapping[str, Any] | None) -> str:
    """确认卡摘要：先按类别取白名单字段，取不到才用 ``action_name`` 兜底（12-01：动作名常复述卡头标题）。"""
    from app.agent.services.file_approval import ACTION_NAME_FIELD

    inputs: Mapping[str, Any] = tool_input if isinstance(tool_input, Mapping) else {}
    structured = _structured_summary(tool_name, inputs, event_extra or {})
    return structured or clip(inputs.get(ACTION_NAME_FIELD), ACTION_NAME_SUMMARY_MAX_CHARS)


def _structured_summary(tool_name: str, inputs: Mapping[str, Any], extra: Mapping[str, Any]) -> str:
    """按卡片类别取白名单字段：MCP「服务器.工具」，插件 Worker「worker.方法」，改文件卡取文件名，
    能力安装卡取「subject · 条目名」（见 ``_install_summary``），定时登记卡取任务标题。
    其余类别（记忆、知识库、云盘等）返回空串，由调用方取 ``action_name``（docx 卡即 `approval_title`）。
    """
    from app.agent.services.file_approval import FILE_EDIT_KIND
    from app.tools.plugin_worker_tool import PLUGIN_WORKER_TOOL_NAME
    from app.tools.schedule_args import ARG_TITLE
    from app.tools.schedule_constants import SCHEDULE_CREATE_TOOL_NAME

    if tool_name == SCHEDULE_CREATE_TOOL_NAME:
        return clip(inputs.get(ARG_TITLE), MIRROR_SUMMARY_MAX_CHARS)
    kind = extra.get(EVENT_FIELD_KIND)
    if kind == APPROVAL_KIND_MCP_TOOL and isinstance(mcp := extra.get(MCP_EVENT_FIELD), Mapping):
        return _pair(mcp.get(MCP_FIELD_SERVER), mcp.get(MCP_FIELD_TOOL))
    if kind == APPROVAL_KIND_ABILITY_INSTALL:
        return _install_summary(inputs)
    if tool_name == PLUGIN_WORKER_TOOL_NAME:
        return _pair(inputs.get(PLUGIN_FIELD_WORKER_ID), inputs.get(PLUGIN_FIELD_METHOD))
    if kind == FILE_EDIT_KIND and (path := clip(inputs.get(FILE_FIELD_PATH), MIRROR_SUMMARY_MAX_CHARS)):
        return clip(PureWindowsPath(path).name, MIRROR_SUMMARY_MAX_CHARS)
    return ""


def confirm_title(tool_name: str) -> str:
    return clip(tool_name, MIRROR_TITLE_MAX_CHARS)


def confirm_settlement(outcome: Any) -> Settlement:
    """确认门的结局：批准 / 拒绝照记，超时作废（`card_timeout`）。"""
    from app.agent.services.tool_permissions import ApprovalOutcome

    if outcome == ApprovalOutcome.APPROVED:
        return OUTCOME_APPROVED, None
    if outcome == ApprovalOutcome.REJECTED:
        return OUTCOME_REJECTED, None
    return None, VOID_REASON_CARD_TIMEOUT


@cache
def _input_kinds() -> dict[str, tuple[str, dict[str, str]]]:
    """``input_kind`` → （镜像类别，确认标记 → 结局）。标记取各卡片模块的常量。"""
    from app.tools import ask_user_tool as cards
    from app.tools.secret_env_remote import INPUT_KIND_SECRET_ENV_REMOTE_GRANT

    secret = {
        cards.SECRET_ENV_SAVED: OUTCOME_SAVED,
        cards.SECRET_ENV_DELETED: OUTCOME_APPROVED,
        cards.SECRET_ENV_GRANTED: OUTCOME_APPROVED,
        cards.SECRET_ENV_DECLINED: OUTCOME_REJECTED,
    }
    credential = {cards.CREDENTIAL_SAVED: OUTCOME_SAVED, cards.CREDENTIAL_DECLINED: OUTCOME_REJECTED}
    secret_kinds = (
        cards.INPUT_KIND_SECRET_ENV,
        cards.INPUT_KIND_SECRET_ENV_DELETE,
        cards.INPUT_KIND_SECRET_ENV_TOKEN_GRANT,
        INPUT_KIND_SECRET_ENV_REMOTE_GRANT,
    )
    kinds = {kind: (CARD_KIND_SECRET_ENV, secret) for kind in secret_kinds}
    kinds[cards.INPUT_KIND_CREDENTIAL] = (CARD_KIND_CREDENTIAL, credential)
    # 转发确认卡（团队版）：由登记点提供，Me 导出树里为空。
    kinds.update(team_hooks.share_card_kinds())
    # 处理同事任务（②）：本人点了确认即记批准，执行失败不改变「本人同意过」。
    kinds[INPUT_KIND_TASK_ACTION_CONFIRM] = (
        CARD_KIND_SHARE,
        {
            TASK_ACTION_DONE: OUTCOME_APPROVED,
            TASK_ACTION_FAILED: OUTCOME_APPROVED,
            TASK_ACTION_CANCELLED: OUTCOME_REJECTED,
        },
    )
    # 派待办给同事（①）：至少派出一人记批准。
    kinds[INPUT_KIND_TASK_DISPATCH_CONFIRM] = (
        CARD_KIND_SHARE,
        {TASK_DISPATCHED: OUTCOME_APPROVED, TASK_DISPATCH_CANCELLED: OUTCOME_REJECTED},
    )
    # 「接入本对话」插件卡（Q314）：接入记批准，去设置授权记已作答，其余记拒绝（`_UNMARKED_OUTCOME`）。
    kinds[INPUT_KIND_PLUGIN_ACTIVATION] = (
        CARD_KIND_PLUGIN_ACTIVATION,
        {PLUGIN_ACTIVATED: OUTCOME_APPROVED, PLUGIN_GRANT_OPENED: OUTCOME_ANSWERED},
    )
    return kinds


def _card_summary(card_kind: str, question: Mapping[str, Any]) -> str:
    # 派待办卡模块经 issue_inbox_actions → share_tool 回到 ask_user_tool，顶层 import 会成环。
    from app.tools.issue_dispatch_card import mirror_summary as task_dispatch_summary

    if card_kind == CARD_KIND_CREDENTIAL:
        return clip(question.get(QUESTION_FIELD_DOMAIN), MIRROR_SUMMARY_MAX_CHARS)
    if card_kind == CARD_KIND_SECRET_ENV:
        names = _join(_texts(question.get(QUESTION_FIELD_NAMES)), SUMMARY_LIST_SEPARATOR)
        host = clip(question.get(QUESTION_FIELD_HOST), MIRROR_SUMMARY_MAX_CHARS)
        return clip(_join([names, host], SUMMARY_PART_SEPARATOR), MIRROR_SUMMARY_MAX_CHARS)
    if card_kind == CARD_KIND_SHARE and (task := task_action_summary(question)):
        return clip(task, MIRROR_SUMMARY_MAX_CHARS)
    if card_kind == CARD_KIND_SHARE and (dispatch := task_dispatch_summary(question)):
        return clip(dispatch, MIRROR_SUMMARY_MAX_CHARS)
    if card_kind == CARD_KIND_SHARE:
        return clip(team_hooks.share_card_summary(question), MIRROR_SUMMARY_MAX_CHARS)
    if card_kind == CARD_KIND_PLUGIN_ACTIVATION:
        return clip(question.get(QUESTION_FIELD_PLUGIN_NAME), MIRROR_SUMMARY_MAX_CHARS)
    return clip(question.get(QUESTION_FIELD_SITE), MIRROR_SUMMARY_MAX_CHARS)


def card_spec(questions: list[dict[str, Any]]) -> CardSpec | None:
    """按首题识别特殊提问卡；普通 ask_user 提问卡（走 `question_mirror`）与其他卡返回 ``None``。

    登录态选择卡没有 ``input_kind``：认 ``id == "login_state"`` 且带 ``site``（ask_user 规整问题时会丢掉
    ``site``，模型自拟同名 id 的提问卡不会被认成登录态卡）。
    """
    first = questions[0] if questions else None
    if not isinstance(first, Mapping):
        return None
    input_kind = str(first.get(QUESTION_FIELD_INPUT_KIND) or "")
    if known := _input_kinds().get(input_kind):
        card_kind, markers = known
        title = clip(input_kind, MIRROR_TITLE_MAX_CHARS)
        unmarked = _UNMARKED_OUTCOME.get(card_kind, OUTCOME_ANSWERED)
        return CardSpec(card_kind, title, _card_summary(card_kind, first), markers, unmarked)
    if not input_kind and first.get(QUESTION_FIELD_ID) == LOGIN_STATE_QUESTION_ID and QUESTION_FIELD_SITE in first:
        summary = _card_summary(CARD_KIND_LOGIN_STATE, first)
        return CardSpec(CARD_KIND_LOGIN_STATE, LOGIN_STATE_QUESTION_ID, summary)
    return None


def _selected(answer: str) -> list[str]:
    try:
        answers = json.loads(answer).get("answers")
    except (TypeError, ValueError, AttributeError):
        return []
    if not isinstance(answers, list):
        return []
    return [str(v) for item in answers if isinstance(item, Mapping) for v in item.get("selected") or []]


def card_settlement(spec: CardSpec, answer: Any) -> Settlement:
    """特殊提问卡的结局：超时（``None``）作废；带确认标记的照标记映射，其余作答记 ``spec.unmarked``。

    带 ``frontend_unsupported`` 标记（终端画不出这张卡，不是用户拒绝）记作废，原因 `frontend_unsupported`。
    """
    if answer is None:
        return None, VOID_REASON_CARD_TIMEOUT
    if ack_unsupported.is_marked(str(answer)):
        return None, VOID_REASON_FRONTEND_UNSUPPORTED
    outcome = next((spec.markers[v] for v in _selected(str(answer)) if v in spec.markers), spec.unmarked)
    return outcome, None
