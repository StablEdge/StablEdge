"""``issue action=decide_external``（0.4.7 P6，方案 §5.4）的常量（单一来源）。

宿主侧契约见 ``src-tauri/src/security/server/routes/issue_ext_decide.rs``（``/secure/issue/ext/decide``）：
``mode=check`` 只校验、回卡片预览；``mode=execute`` 是无确认执行，宿主按自己的真值表判（安全确认开着回
``ISSUE_EXT_DECIDE_CARD_REQUIRED``，没有在场本人回 ``ISSUE_ACTION_NEEDS_CONFIRMATION``）。确认卡由本人点了之后，
前端调 Tauri 命令 ``issue_ext_decide``（``via=agent_card``）执行；sidecar 自己只在无确认执行时发写请求。
"""

from __future__ import annotations

ACTION_DECIDE_EXTERNAL = "decide_external"

# —— 结论（与宿主 ``ExtDecision::parse`` 一致） ——
DECISION_APPROVE = "approve"
DECISION_REJECT = "reject"
DECISIONS: tuple[str, ...] = (DECISION_APPROVE, DECISION_REJECT)
#: 拒绝理由上限（字符），与宿主 ``REASON_MAX_CHARS`` 一致。
DECIDE_REASON_MAX_CHARS = 500

# —— 宿主路由 ——
ISSUE_EXT_DECIDE_ROUTE = "/secure/issue/ext/decide"
MODE_CHECK = "check"
MODE_EXECUTE = "execute"
#: 执行要等外部平台回执与回读，比只读接口宽。
EXT_DECIDE_TIMEOUT_SECONDS = 60.0
#: 回包字段（check：``DecideCheck``；execute：``IssueExtDecideResult``）。
HOST_FIELD_DECIDABLE = "decidable"
HOST_FIELD_DECIDED = "decided"
HOST_FIELD_URL = "url"
HOST_FIELD_PLATFORM = "platform"
HOST_FIELD_TITLE = "title"
HOST_FIELD_FROM = "from"
HOST_FIELD_DUE_AT = "due_at"
HOST_FIELD_STATE = "state"
HOST_FIELD_REPLAYED = "replayed"
HOST_FIELD_DECISION_ID = "decision_id"
#: 决定行状态（宿主 ``ext_decide_constants::STATE_*``）。
STATE_SUCCEEDED = "succeeded"
STATE_ALREADY_HANDLED = "already_handled"

# —— 错误码（与宿主同名码一致） ——
ISSUE_EXT_DECIDE_CARD_REQUIRED = "ISSUE_EXT_DECIDE_CARD_REQUIRED"
ISSUE_EXT_NOT_DECIDABLE = "ISSUE_EXT_NOT_DECIDABLE"
ISSUE_EXT_DECISION_CONFLICT = "ISSUE_EXT_DECISION_CONFLICT"
ISSUE_EXT_DECISION_IN_PROGRESS = "ISSUE_EXT_DECISION_IN_PROGRESS"

# —— 确认卡（``task_action_confirm``，题面 ``task_action``） ——
CARD_INTAKE_ID = "intake_id"
CARD_DECISION = "decision"
CARD_PLATFORM = "platform"
CARD_URL = "url"
CARD_PROMPTS: dict[str, str] = {
    DECISION_APPROVE: "Agent 请你确认：在外部平台同意审批「{title}」",
    DECISION_REJECT: "Agent 请你确认：在外部平台拒绝审批「{title}」",
}
MIRROR_LABEL = "处理外部审批"

# —— 回给模型 ——
STATUS_HANDLED_BY_OTHER = "handled_by_other"
MSG_EXECUTED = "已在外部平台按你的指示处理（安全确认关着或无人值守，未出确认卡）。"
MSG_REPLAYED = "这条审批之前已经按同样的结论处理过，这次没有再发。"
MSG_HANDLED_BY_OTHER = "这条审批在外部平台已被别人处理或已撤销，什么都没做。"
MSG_NOT_DECIDABLE = "平台不允许经接口处理这条审批；请把 url 给用户，让本人到平台上处理。"
MSG_NEEDS_CONFIRMATION = "同意 / 拒绝外部审批要有在场的本人确认，这里没有（远程渠道、任务画布或外部会话）。不要重试，请告诉用户去待办页处理。"
MSG_TARGET_INVALID = "decide_external 需要 intake_id（来自 list_inbox）或 issue_id，二者只给一个。"
MSG_DECISION_INVALID = "decision 只能是 approve 或 reject。"
MSG_REASON_REQUIRED = "拒绝必须写 reason（会写进外部平台），且不超过 500 个字。"

#: 工具说明里 decide_external 的部分（拼在说明里，静态文案）。
DECIDE_EXTERNAL_DESCRIPTION = (
    "decide_external approves or rejects an external approval waiting for the user (intake_id from list_inbox, "
    "or issue_id of an accepted one; decision=approve | reject; reject needs reason, up to 500 characters, it is "
    "written to the platform). Only use it when the user asked. While safety confirmation is on it shows a "
    "confirmation card and the user clicks it; with safety confirmation off, or in an unattended run whose "
    "permission level allows writes, it runs directly and is audited. One approval allows one decision: a "
    "different decision later returns ISSUE_EXT_DECISION_CONFLICT. If the platform does not allow it through the "
    "interface the result has a url for the user to open (ISSUE_EXT_NOT_DECIDABLE). Refused in remote channels, "
    "task canvas and chats working on an external task (ISSUE_ACTION_NEEDS_CONFIRMATION, do not retry). "
)
